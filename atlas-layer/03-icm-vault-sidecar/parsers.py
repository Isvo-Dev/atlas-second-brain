"""2-Tier Cross-Platform Document Parser for Atlas ICM Vault Sidecar.

Strictly uses ONLY **Indra OCR** (`indra-ocr`, ONNX CPU, Hebrew RTL + English)
and **Docling** (`docling`, MIT, CPU/MPS), plus a pure Python 3.11 stdlib parser
for `.md` / `.txt` / `.eml` (and an honest emergency PDF fallback if neither
Indra nor Docling is installed on a minimal host).

Zero CUDA-only or Windows-only hard dependencies — safe for both Windows RTX
workstations and fanless Apple Silicon MacBook Air (M1-M4, 8GB/16GB unified RAM).
"""

from __future__ import annotations

from dataclasses import dataclass, field
import base64
import contextlib
from email import policy as email_policy
from email.parser import BytesParser
import functools
import html
import importlib
import importlib.metadata
import importlib.util
import json
import os
from pathlib import Path
import re
import socket
import threading
from typing import Any, Callable
import urllib.error
from urllib.parse import urlsplit
import urllib.request
import zlib


class ParserError(Exception):
    """Metadata-only parsing error."""


TIER1_PDF_EXTS: frozenset[str] = frozenset({".pdf"})
TIER1_IMAGE_EXTS: frozenset[str] = frozenset(
    {".png", ".jpg", ".jpeg", ".webp", ".tif", ".tiff", ".bmp"}
)
TIER2_OFFICE_EXTS: frozenset[str] = frozenset(
    {".docx", ".pptx", ".xlsx", ".html", ".htm", ".adoc", ".asciidoc"}
)
STDLIB_TEXT_EXTS: frozenset[str] = frozenset(
    {".md", ".markdown", ".txt", ".eml", ".csv", ".json", ".log"}
)

_PAGE_BREAK_TOKEN = "<<<ATLAS_PAGE_BREAK_MARKER>>>"
_ALLOWED_LOOPBACK_HOSTS: frozenset[str] = frozenset({"127.0.0.1", "localhost"})
_DEFAULT_SCREENSHOT_VISION_MODEL = "qwen3-vl:4b"
_MAX_SCREENSHOT_BYTES = 20 * 1024 * 1024
_INDRA_LOCK = threading.Lock()
_INDRA_CACHE: dict[int, Any] = {}
_DOCLING_LOCK = threading.Lock()
_DOCLING_CONVERTER: Any | None = None


# PDFium, which reads PDF pages for Atlas and for both readers below, allows one call at a time in a program.
_PDFIUM_LOCK = threading.RLock()


def _one_pdf_at_a_time(read: Callable[..., Any]) -> Callable[..., Any]:
    """For everything that can use PDFium. Pictures count too: the readers may open them as a page."""

    @functools.wraps(read)
    def locked(file_path: Path, **kwargs: Any) -> Any:
        uses_it = Path(file_path).suffix.lower() in TIER1_PDF_EXTS | TIER1_IMAGE_EXTS
        with _PDFIUM_LOCK if uses_it else contextlib.nullcontext():
            return read(file_path, **kwargs)

    return locked


@dataclass
class ParseResult:
    markdown: str
    parser_used: str
    parser_tier: int
    fallback_used: bool = False
    fallback_reason: str | None = None
    page_count: int | None = None
    locators: list[dict[str, Any]] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    metadata: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "markdown": self.markdown,
            "parser_used": self.parser_used,
            "parser_tier": self.parser_tier,
            "fallback_used": self.fallback_used,
            "fallback_reason": self.fallback_reason,
            "page_count": self.page_count,
            "locators": list(self.locators),
            "warnings": list(self.warnings),
            "metadata": dict(self.metadata),
        }


def _pkg_version(dist_name: str) -> str | None:
    try:
        return importlib.metadata.version(dist_name)
    except importlib.metadata.PackageNotFoundError:
        return None


def _module_available(module_name: str) -> bool:
    try:
        return importlib.util.find_spec(module_name) is not None
    except (ImportError, ValueError, AttributeError):
        return False


def detect_available_parsers() -> dict[str, Any]:
    """Inspect installed document parsers without loading model weights."""
    indra_avail = _module_available("indra_ocr")
    docling_avail = _module_available("docling")
    return {
        "indra_ocr": {
            "available": indra_avail,
            "version": _pkg_version("indra-ocr") if indra_avail else None,
            "tier": 1,
            "formats": sorted(TIER1_PDF_EXTS | TIER1_IMAGE_EXTS),
            "engine": "ONNX Runtime CPU (Hebrew RTL + English, zero CUDA required)",
            "license_note": "Apache-2.0 source code; Datalab model weights terms",
        },
        "docling": {
            "available": docling_avail,
            "version": _pkg_version("docling") if docling_avail else None,
            "tier": 2,
            "formats": sorted(TIER2_OFFICE_EXTS | TIER1_PDF_EXTS),
            "engine": "CPU / Apple Silicon MPS (zero CUDA required)",
            "license_note": "MIT core package",
        },
        "stdlib": {
            "available": True,
            "version": "python-stdlib",
            "tier": 3,
            "formats": sorted(STDLIB_TEXT_EXTS),
            "engine": "Pure Python 3.11 standard library (offline)",
            "license_note": "PSF License",
        },
    }


def recommended_ocr_threads() -> int:
    """Cap CPU threads to keep MacBook Air fanless thermals & RAM comfortable."""
    cpus = os.cpu_count() or 2
    return max(1, min(4, cpus))


def _resolve_indra_model_dir() -> str | None:
    env_dir = os.environ.get("INDRA_OCR_MODEL_DIR")
    if env_dir and Path(env_dir).is_dir():
        return env_dir
    # Check workspace-local cached ONNX weights (.local/indra-models) for 100% offline execution
    repo_candidate = Path(__file__).resolve().parent.parent.parent / ".local" / "indra-models"
    if repo_candidate.is_dir() and (repo_candidate / "meta.json").is_file():
        return str(repo_candidate)
    cwd_candidate = Path.cwd() / ".local" / "indra-models"
    if cwd_candidate.is_dir() and (cwd_candidate / "meta.json").is_file():
        return str(cwd_candidate)
    return None


def _get_indra_converter(threads: int | None = None) -> Any:
    num_threads = threads if (isinstance(threads, int) and threads > 0) else recommended_ocr_threads()
    with _INDRA_LOCK:
        cached = _INDRA_CACHE.get(num_threads)
        if cached is not None:
            return cached
        indra_mod = importlib.import_module("indra_ocr")
        local_model_dir = _resolve_indra_model_dir()
        try:
            conv = indra_mod.load(
                path=local_model_dir,
                threads=num_threads,
                math=False,
            )
        except TypeError:
            conv = indra_mod.load(threads=num_threads)
        _INDRA_CACHE[num_threads] = conv
        return conv


def _get_docling_converter() -> Any:
    global _DOCLING_CONVERTER
    with _DOCLING_LOCK:
        if _DOCLING_CONVERTER is not None:
            return _DOCLING_CONVERTER
        dc_mod = importlib.import_module("docling.document_converter")
        converter_cls = getattr(dc_mod, "DocumentConverter")
        _DOCLING_CONVERTER = converter_cls()
        return _DOCLING_CONVERTER


def _extract_page_text_from_indra_item(item: Any) -> str:
    if isinstance(item, str):
        return item.strip()
    md = getattr(item, "markdown", None)
    if isinstance(md, str) and md.strip():
        return md.strip()
    txt = getattr(item, "text", None)
    if isinstance(txt, str) and txt.strip():
        return txt.strip()
    if isinstance(item, dict):
        for key in ("markdown", "text"):
            val = item.get(key)
            if isinstance(val, str) and val.strip():
                return val.strip()
    return ""


@_one_pdf_at_a_time
def parse_with_indra(
    file_path: Path,
    *,
    threads: int | None = None,
) -> ParseResult:
    """Tier 1 parser using Indra OCR (datalab-to/indra ONNX CPU)."""
    conv = _get_indra_converter(threads=threads)
    raw_pages = list(conv.convert(str(file_path)))
    if not raw_pages:
        raise ParserError("indra-ocr returned zero pages")

    page_blocks: list[str] = []
    locators: list[dict[str, Any]] = []
    for seq_idx, entry in enumerate(raw_pages, start=1):
        # indra-ocr.convert() typically yields (page_index, page_obj) tuples.
        if isinstance(entry, tuple) and len(entry) == 2:
            raw_idx, page_obj = entry
            page_no = seq_idx
            if isinstance(raw_idx, int):
                # Normalize 0-indexed (0, 1, 2...) or 1-indexed (1, 2, 3...) consistently.
                if seq_idx == 1 and raw_idx == 0:
                    page_no = 1
                elif raw_idx >= 1 and seq_idx == raw_idx:
                    page_no = raw_idx
                else:
                    page_no = seq_idx
        else:
            page_obj = entry
            page_no = seq_idx

        page_md = _extract_page_text_from_indra_item(page_obj)
        page_blocks.append(f"<!-- page: {page_no} -->\n{page_md}".rstrip())
        locators.append({"page": page_no})

    full_markdown = "\n\n".join(page_blocks).strip() + "\n"
    return ParseResult(
        markdown=full_markdown,
        parser_used="indra-ocr",
        parser_tier=1,
        fallback_used=False,
        fallback_reason=None,
        page_count=len(page_blocks),
        locators=locators,
        metadata={
            "indra_version": _pkg_version("indra-ocr"),
            "threads": threads or recommended_ocr_threads(),
        },
    )


# Reading a page as a picture takes seconds. A page that holds its own good text is read from that text instead.
_PAGE_HAS_TEXT_CHARS = 80


def _is_good_text(text: str) -> bool:
    """Whether the text of a page is there and is words, not the signs that a broken font or a bad scan leaves."""
    # The dots of a list of contents are no signs of a broken font.
    text = re.sub(r"(?:\.\s?){4,}", " ", text)
    signs = [c for c in text if not c.isspace()]
    if len(signs) < _PAGE_HAS_TEXT_CHARS:
        return False
    if sum(c.isalnum() for c in signs) < 0.6 * len(signs) or "\ufffd" in text and text.count("\ufffd") > 0.02 * len(signs):
        return False
    words = text.split()
    return sum(len(word) == 1 for word in words) < 0.5 * len(words)


def _own_text(document) -> tuple[list[str], list[int]]:
    """The text of every page, and which pages have to be read as a picture."""
    pages: list[str] = []
    pictures: list[int] = []
    for index in range(len(document)):
        page = document[index]
        text_page = page.get_textpage()
        text = text_page.get_text_bounded()
        text_page.close()
        # U+FFFE and U+0002 stand for a hyphen at the end of a line.
        text = re.sub(r"[\ufffe\u0002]\s*", "", text.replace("\r\n", "\n"))
        text = "".join(c for c in text if c in "\n\t" or ord(c) >= 32).strip()
        if not _is_good_text(text):
            # 1 is text. A page with a few words and nothing drawn has been read already.
            drawn = any(item.type != 1 for item in page.get_objects(max_depth=3))
            if drawn or len(text) >= _PAGE_HAS_TEXT_CHARS:
                pictures.append(index)
        page.close()
        pages.append(text)
    return pages, pictures


def _read_as_pictures(document, indexes: list[int], threads: int | None) -> dict[int, str]:
    """Only these pages, through the picture reader."""
    import tempfile

    import pypdfium2 as pdfium

    part = pdfium.PdfDocument.new()
    try:
        part.import_pages(document, indexes)
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "pages.pdf"
            part.save(str(path))
            markdown = parse_with_indra(path, threads=threads).markdown
    finally:
        part.close()
    found = re.split(r"<!-- page: (\d+) -->\n?", markdown)
    return {indexes[int(n) - 1]: text.strip() for n, text in zip(found[1::2], found[2::2]) if int(n) <= len(indexes)}


@_one_pdf_at_a_time
def parse_pdf_text(file_path: Path, *, threads: int | None = None) -> ParseResult | None:
    """A PDF page by page: its own text, and the picture reader for the pages without. None when no page has text."""
    try:
        import pypdfium2 as pdfium
    except ImportError:
        return None
    document = pdfium.PdfDocument(str(file_path))
    try:
        pages, pictures = _own_text(document)
        if len(pictures) == len(pages) or not any(pages):
            return None
        reason = None
        if pictures:
            try:
                for index, text in _read_as_pictures(document, pictures, threads).items():
                    pages[index] = text or pages[index]
            except Exception as exc:  # the other pages are still worth having
                reason = f"{len(pictures)} pages could not be read as pictures: {type(exc).__name__}"
    finally:
        document.close()
    return ParseResult(
        markdown="\n\n".join(f"<!-- page: {n} -->\n{text}".rstrip() for n, text in enumerate(pages, 1)).strip() + "\n",
        parser_used="pdf-text",
        parser_tier=1,
        fallback_used=reason is not None,
        fallback_reason=reason,
        page_count=len(pages),
        locators=[{"page": n} for n in range(1, len(pages) + 1)],
        metadata={"pypdfium2_version": _pkg_version("pypdfium2"), "pages_read_as_pictures": len(pictures)},
    )


@_one_pdf_at_a_time
def parse_with_docling(
    file_path: Path,
    *,
    is_paginated: bool = False,
    fallback_used: bool = False,
    fallback_reason: str | None = None,
) -> ParseResult:
    """Tier 2 parser using Docling (MIT, CPU/MPS)."""
    converter = _get_docling_converter()
    conv_result = converter.convert(str(file_path))
    doc = getattr(conv_result, "document", None)
    if doc is None:
        raise ParserError("docling returned no document object")

    try:
        raw_md = doc.export_to_markdown(page_break_placeholder=_PAGE_BREAK_TOKEN)
    except TypeError:
        raw_md = doc.export_to_markdown()

    raw_md = str(raw_md or "").strip()

    declared_pages: int | None = None
    if hasattr(doc, "num_pages") and callable(doc.num_pages):
        try:
            n = int(doc.num_pages())
            if n >= 1:
                declared_pages = n
        except Exception:
            declared_pages = None
    elif hasattr(doc, "pages") and isinstance(doc.pages, dict) and doc.pages:
        declared_pages = len(doc.pages)

    locators: list[dict[str, Any]] = []
    if _PAGE_BREAK_TOKEN in raw_md or is_paginated or (declared_pages and declared_pages >= 1):
        chunks = [c.strip() for c in raw_md.split(_PAGE_BREAK_TOKEN)]
        if not chunks:
            chunks = [""]
        # If docling reports more pages than split chunks (e.g. blank pages), still preserve chunks cleanly.
        page_blocks: list[str] = []
        for idx, chunk in enumerate(chunks, start=1):
            page_blocks.append(f"<!-- page: {idx} -->\n{chunk}".rstrip())
            locators.append({"page": idx})
        page_count = max(len(chunks), declared_pages or 0) or len(chunks)
        if page_count > len(chunks):
            for extra_p in range(len(chunks) + 1, page_count + 1):
                page_blocks.append(f"<!-- page: {extra_p} -->\n*(empty page)*")
                locators.append({"page": extra_p})
        full_markdown = "\n\n".join(page_blocks).strip() + "\n"
    else:
        page_count = None
        full_markdown = (raw_md + "\n") if raw_md else ""
        locators = _extract_markdown_locators(full_markdown)

    return ParseResult(
        markdown=full_markdown,
        parser_used="docling",
        parser_tier=2,
        fallback_used=fallback_used,
        fallback_reason=fallback_reason,
        page_count=page_count,
        locators=locators,
        metadata={"docling_version": _pkg_version("docling")},
    )


# ----------------------------------------------------------------------
# Pure-Python stdlib parsers (always offline-safe)
# ----------------------------------------------------------------------


def _extract_markdown_locators(text: str) -> list[dict[str, Any]]:
    headings: list[str] = []
    in_fence = False
    for line in text.splitlines():
        stripped = line.strip()
        if stripped.startswith("```") or stripped.startswith("~~~"):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        m = re.match(r"^(#{1,6})\s+(.+?)\s*#*$", stripped)
        if m:
            heading = m.group(2).strip()
            if heading:
                headings.append(heading)
    if len(headings) >= 2:
        seen: dict[str, int] = {}
        out: list[dict[str, Any]] = []
        for h in headings:
            count = seen.get(h, 0) + 1
            seen[h] = count
            label = f"sec: {h}" if count == 1 else f"sec: {h} ({count})"
            out.append({"locator": label})
        return out
    return [{"locator": "full text"}]


def _strip_html_tags(raw_html: str) -> str:
    no_script = re.sub(r"(?is)<(script|style).*?>.*?</\1>", " ", raw_html)
    no_tags = re.sub(r"(?s)<[^>]+>", "\n", no_script)
    unescaped = html.unescape(no_tags)
    lines = [re.sub(r"[ \t]+", " ", ln).strip() for ln in unescaped.splitlines()]
    return "\n".join(ln for ln in lines if ln)


def _parse_eml_stdlib(file_path: Path) -> ParseResult:
    raw = file_path.read_bytes()
    msg = BytesParser(policy=email_policy.default).parsebytes(raw)
    subject = str(msg.get("Subject") or "(No Subject)").strip()
    sender = str(msg.get("From") or "").strip()
    recipient = str(msg.get("To") or "").strip()
    date_hdr = str(msg.get("Date") or "").strip()

    body_parts: list[str] = []
    if msg.is_multipart():
        for part in msg.walk():
            ctype = part.get_content_type()
            disp = str(part.get_content_disposition() or "")
            if disp == "attachment":
                continue
            if ctype == "text/plain":
                content = part.get_content()
                if isinstance(content, str) and content.strip():
                    body_parts.append(content.strip())
            elif ctype == "text/html" and not body_parts:
                content = part.get_content()
                if isinstance(content, str) and content.strip():
                    body_parts.append(_strip_html_tags(content))
    else:
        content = msg.get_content()
        if isinstance(content, str):
            body_parts.append(
                _strip_html_tags(content) if msg.get_content_type() == "text/html" else content.strip()
            )

    lines = [f"# {subject}", ""]
    if sender:
        lines.append(f"- **From**: {sender}")
    if recipient:
        lines.append(f"- **To**: {recipient}")
    if date_hdr:
        lines.append(f"- **Date**: {date_hdr}")
    lines.extend(["", "## Message", "", "\n\n".join(body_parts).strip() or "*(empty email body)*", ""])
    md = "\n".join(lines)
    return ParseResult(
        markdown=md,
        parser_used="stdlib-eml",
        parser_tier=3,
        fallback_used=False,
        page_count=None,
        locators=_extract_markdown_locators(md),
        metadata={"subject": subject},
    )


def _parse_text_stdlib(file_path: Path) -> ParseResult:
    raw = file_path.read_bytes()
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        text = raw.decode("latin-1", errors="replace")
    ext = file_path.suffix.lower()
    if ext in (".html", ".htm"):
        md = _strip_html_tags(text).strip() + "\n"
        parser_name = "stdlib-html-fallback"
    else:
        md = text.strip() + "\n" if text.strip() else ""
        parser_name = "stdlib-markdown" if ext in (".md", ".markdown") else "stdlib-text"
    return ParseResult(
        markdown=md,
        parser_used=parser_name,
        parser_tier=3,
        fallback_used=(ext in (".html", ".htm")),
        fallback_reason=("docling unavailable for HTML" if ext in (".html", ".htm") else None),
        page_count=None,
        locators=_extract_markdown_locators(md),
    )


def _decode_pdf_literal(raw: bytes) -> str:
    out = bytearray()
    i = 0
    n = len(raw)
    while i < n:
        ch = raw[i]
        if ch == 92 and i + 1 < n:  # backslash
            nxt = raw[i + 1]
            mapping = {ord("n"): 10, ord("r"): 13, ord("t"): 9, ord("b"): 8, ord("f"): 12}
            if nxt in mapping:
                out.append(mapping[nxt])
                i += 2
            elif 48 <= nxt <= 55:  # octal
                oct_digits = bytes([nxt])
                j = i + 2
                while j < min(n, i + 4) and 48 <= raw[j] <= 55:
                    oct_digits += bytes([raw[j]])
                    j += 1
                out.append(int(oct_digits, 8) & 0xFF)
                i = j
            else:
                out.append(nxt)
                i += 2
        else:
            out.append(ch)
            i += 1
    if out.startswith(b"\xfe\xff"):
        return bytes(out[2:]).decode("utf-16-be", errors="replace")
    try:
        return bytes(out).decode("utf-8")
    except UnicodeDecodeError:
        return bytes(out).decode("latin-1", errors="replace")


def _extract_pdf_text_from_stream(stream_bytes: bytes) -> str:
    pieces: list[str] = []
    # Match parenthesized PDF strings inside BT...ET or Tj/TJ operators
    i = 0
    n = len(stream_bytes)
    while i < n:
        if stream_bytes[i] == 40:  # '('
            depth = 1
            j = i + 1
            buf = bytearray()
            while j < n and depth > 0:
                b = stream_bytes[j]
                if b == 92 and j + 1 < n:
                    buf.append(b)
                    buf.append(stream_bytes[j + 1])
                    j += 2
                    continue
                if b == 40:
                    depth += 1
                elif b == 41:
                    depth -= 1
                    if depth == 0:
                        j += 1
                        break
                buf.append(b)
                j += 1
            decoded = _decode_pdf_literal(bytes(buf)).strip()
            if decoded:
                pieces.append(decoded)
            i = j
        else:
            i += 1
    return " ".join(pieces)


def _parse_pdf_stdlib_fallback(file_path: Path, reason: str) -> ParseResult:
    """Honest offline pure-stdlib PDF fallback when Indra OCR and Docling are unavailable."""
    raw = file_path.read_bytes()
    if not raw.startswith(b"%PDF-"):
        raise ParserError("file does not have a valid %PDF- header")

    # Parse objects to locate /Type /Page objects and their /Contents streams
    obj_pattern = re.compile(rb"(\d+)\s+(\d+)\s+obj\b(.*?)endobj", re.DOTALL)
    objects: dict[int, bytes] = {}
    for m in obj_pattern.finditer(raw):
        objects[int(m.group(1))] = m.group(3)

    def _stream_content(obj_body: bytes) -> bytes:
        sm = re.search(rb"stream\r?\n(.*?)\r?\nendstream", obj_body, re.DOTALL)
        if not sm:
            return b""
        data = sm.group(1)
        if b"/FlateDecode" in obj_body:
            try:
                return zlib.decompress(data)
            except zlib.error:
                return b""
        return data

    page_objs: list[tuple[int, bytes]] = []
    for obj_num in sorted(objects.keys()):
        body = objects[obj_num]
        if re.search(rb"/Type\s*/Page\b(?!s)", body):
            page_objs.append((obj_num, body))

    page_texts: list[str] = []
    for _num, body in page_objs:
        chunks: list[str] = []
        ref_single = re.search(rb"/Contents\s+(\d+)\s+0\s+R", body)
        ref_array = re.search(rb"/Contents\s*\[(.*?)\]", body, re.DOTALL)
        ref_ids: list[int] = []
        if ref_single:
            ref_ids.append(int(ref_single.group(1)))
        elif ref_array:
            ref_ids.extend(int(x) for x in re.findall(rb"(\d+)\s+0\s+R", ref_array.group(1)))
        for rid in ref_ids:
            stream_obj = objects.get(rid, b"")
            extracted = _extract_pdf_text_from_stream(_stream_content(stream_obj))
            if extracted:
                chunks.append(extracted)
        page_texts.append("\n".join(chunks).strip())

    if not page_texts:
        # Fallback: count /Type /Page occurrences or extract any text streams
        all_text = []
        for body in objects.values():
            if b"stream" in body:
                t = _extract_pdf_text_from_stream(_stream_content(body))
                if t:
                    all_text.append(t)
        page_texts = ["\n".join(all_text).strip()]

    blocks: list[str] = []
    locators: list[dict[str, Any]] = []
    for idx, ptxt in enumerate(page_texts, start=1):
        blocks.append(f"<!-- page: {idx} -->\n{ptxt or '*(no extractable text layer; OCR required)*'}")
        locators.append({"page": idx})

    return ParseResult(
        markdown="\n\n".join(blocks).strip() + "\n",
        parser_used="stdlib-pdf-fallback",
        parser_tier=3,
        fallback_used=True,
        fallback_reason=reason,
        page_count=len(page_texts),
        locators=locators,
        warnings=[f"Fell back to stdlib PDF parser: {reason}"],
    )


def _validate_loopback_ollama_url(ollama_url: str | None) -> str | None:
    if ollama_url is None:
        return None
    if not isinstance(ollama_url, str) or not ollama_url.strip():
        raise ParserError("ollama_url must be None or a non-empty loopback URL")
    parsed = urlsplit(ollama_url.strip())
    if parsed.scheme.lower() not in ("http", "https"):
        raise ParserError("ollama_url must use http or https scheme")
    hostname = (parsed.hostname or "").lower()
    if hostname not in _ALLOWED_LOOPBACK_HOSTS:
        raise ParserError("ollama_url must target loopback (127.0.0.1 or localhost) only")
    return ollama_url.strip().rstrip("/")


def analyze_screenshot_with_ollama(
    image_path: Path,
    *,
    ollama_url: str,
    model: str = _DEFAULT_SCREENSHOT_VISION_MODEL,
    keep_alive: str = "2m",
    timeout_s: float = 60.0,
) -> str | None:
    """Optional loopback-only Ollama ``qwen3-vl:4b`` visual/table extractor for dark-mode UI/forum screenshots.

    Uses MacBook Air safe settings: ``think: False``, ``num_predict: 1024``, ``keep_alive: "2m"``.
    Returns None cleanly if Ollama is offline or unreachable.
    """
    base_url = _validate_loopback_ollama_url(ollama_url)
    if base_url is None:
        return None
    if image_path.is_symlink() or not image_path.is_file():
        raise ParserError("screenshot image must be an existing regular non-symlink file")
    size = image_path.stat().st_size
    if size <= 0 or size > _MAX_SCREENSHOT_BYTES:
        raise ParserError("screenshot image size is outside permitted bounds")

    b64_image = base64.b64encode(image_path.read_bytes()).decode("ascii")
    payload = {
        "model": model.strip(),
        "stream": False,
        "think": False,
        "keep_alive": keep_alive,
        "options": {"num_predict": 1024, "temperature": 0.1},
        "messages": [
            {
                "role": "user",
                "content": (
                    "Extract all visible text, tables, usernames/sellers, prices, domains, and structured "
                    "listings from this screenshot (including dark-mode UI or forum posts). "
                    "Preserve tabular data as Markdown tables (`| Service | Price | Seller | Notes |` when applicable). "
                    "Transcribe strictly what is visible; do not invent or extrapolate unseen text."
                ),
                "images": [b64_image],
            }
        ],
    }
    req = urllib.request.Request(
        f"{base_url}/api/chat",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(req, timeout=float(timeout_s)) as resp:
            if getattr(resp, "status", 200) != 200:
                return None
            raw = resp.read(2 * 1024 * 1024)
    except (urllib.error.URLError, TimeoutError, socket.timeout, OSError):
        return None

    try:
        parsed = json.loads(raw.decode("utf-8", errors="replace"))
    except json.JSONDecodeError:
        return None
    if not isinstance(parsed, dict):
        return None
    msg = parsed.get("message")
    text = msg.get("content") if isinstance(msg, dict) else parsed.get("response")
    if isinstance(text, str) and text.strip():
        return text.strip()
    return None


def _finalize_screenshot_result(
    res: ParseResult,
    path: Path,
    *,
    use_vision: bool = False,
    ollama_url: str | None = None,
    vision_model: str = _DEFAULT_SCREENSHOT_VISION_MODEL,
    source_type: str | None = None,
    vision_analyzer: Callable[..., str | None] | None = None,
) -> ParseResult:
    """Ensure screenshot results always have ``<!-- page: 1 -->``, doc_type/source_type metadata, and optional vision extraction."""
    md = res.markdown.strip()
    if "<!-- page: 1 -->" not in md:
        md = f"<!-- page: 1 -->\n{md}" if md else "<!-- page: 1 -->"

    vision_status = "skipped"
    vision_used = False
    vision_text: str | None = None
    if use_vision:
        if vision_analyzer is not None:
            vision_text = vision_analyzer(path, model=vision_model)
        elif ollama_url:
            vision_text = analyze_screenshot_with_ollama(
                path,
                ollama_url=ollama_url,
                model=vision_model,
            )
        if isinstance(vision_text, str) and vision_text.strip():
            vision_used = True
            vision_status = "extracted"
            md = f"{md}\n\n## Visual & Table Extraction ({vision_model})\n\n{vision_text.strip()}"
        else:
            vision_status = "unavailable"

    resolved_source_type = str(source_type or "forum_screenshot").strip() or "forum_screenshot"
    res.markdown = md.strip() + "\n"
    res.page_count = res.page_count or 1
    if not res.locators:
        res.locators = [{"page": 1}]
    res.metadata = {
        **res.metadata,
        "doc_type": "screenshot",
        "source_type": resolved_source_type,
        "vision_used": vision_used,
        "vision_status": vision_status,
        "vision_model": vision_model if vision_used else None,
    }
    return res


def parse_document(
    file_path: Path | str,
    *,
    prefer_parser: str = "auto",
    indra_threads: int | None = None,
    use_vision: bool = False,
    ollama_url: str | None = None,
    vision_model: str = _DEFAULT_SCREENSHOT_VISION_MODEL,
    source_type: str | None = None,
    vision_analyzer: Callable[..., str | None] | None = None,
) -> ParseResult:
    """Parse any supported document with honest 2-tier routing + fallback disclosure.

    Routing rules (when ``prefer_parser == "auto"``):
      - PDF pages with their own text: that text. Only the other pages go to the reader for pictures.
      - PDF & scanned images/screenshots: Tier 1 **Indra OCR** -> fallback Tier 2 **Docling** -> fallback stdlib (PDF only).
        For image screenshots (`.png`, `.jpg`, `.jpeg`, `.webp`, etc.), optionally augments with loopback
        Ollama ``qwen3-vl:4b`` visual/table extraction when ``use_vision=True`` and Ollama is online.
      - Office / HTML (`.docx`, `.pptx`, `.xlsx`, `.html`): Tier 2 **Docling** -> fallback stdlib (HTML only).
      - Plain text / Markdown / Email (`.md`, `.txt`, `.eml`): Pure Python **stdlib**.
    """
    path = Path(file_path)
    if path.is_symlink() or not path.is_file():
        raise ParserError("target file must be an existing regular non-symlink file")
    if prefer_parser not in ("auto", "indra", "docling", "stdlib"):
        raise ParserError("prefer_parser must be 'auto', 'indra', 'docling', or 'stdlib'")
    if use_vision and ollama_url:
        _validate_loopback_ollama_url(ollama_url)

    ext = path.suffix.lower()
    is_image = ext in TIER1_IMAGE_EXTS

    # Plain text / Markdown / Email -> stdlib directly (unless explicitly forced)
    if ext == ".eml" and prefer_parser in ("auto", "stdlib"):
        return _parse_eml_stdlib(path)
    if ext in STDLIB_TEXT_EXTS and prefer_parser in ("auto", "stdlib"):
        return _parse_text_stdlib(path)

    avail = detect_available_parsers()
    indra_ok = avail["indra_ocr"]["available"]
    docling_ok = avail["docling"]["available"]

    # Explicit overrides
    if prefer_parser == "indra":
        if not indra_ok:
            raise ParserError("indra-ocr requested explicitly but is not installed")
        res = parse_with_indra(path, threads=indra_threads)
        return (
            _finalize_screenshot_result(
                res,
                path,
                use_vision=use_vision,
                ollama_url=ollama_url,
                vision_model=vision_model,
                source_type=source_type,
                vision_analyzer=vision_analyzer,
            )
            if is_image
            else res
        )

    if prefer_parser == "docling":
        if not docling_ok:
            raise ParserError("docling requested explicitly but is not installed")
        res = parse_with_docling(path, is_paginated=(ext in TIER1_PDF_EXTS | TIER1_IMAGE_EXTS))
        return (
            _finalize_screenshot_result(
                res,
                path,
                use_vision=use_vision,
                ollama_url=ollama_url,
                vision_model=vision_model,
                source_type=source_type,
                vision_analyzer=vision_analyzer,
            )
            if is_image
            else res
        )

    if prefer_parser == "stdlib":
        if ext == ".pdf":
            return _parse_pdf_stdlib_fallback(path, reason="stdlib parser explicitly requested")
        if ext == ".eml":
            return _parse_eml_stdlib(path)
        return _parse_text_stdlib(path)

    if ext in TIER1_PDF_EXTS:
        try:
            own_text = parse_pdf_text(path, threads=indra_threads)
        except Exception:  # a damaged file: the readers below say what is wrong
            own_text = None
        if own_text:
            return own_text

    # Auto Tier 1: PDFs & scanned images/screenshots -> Indra OCR first, clean fallback to Docling
    if ext in TIER1_PDF_EXTS or is_image:
        indra_err: str | None = None
        if indra_ok:
            try:
                res = parse_with_indra(path, threads=indra_threads)
                return (
                    _finalize_screenshot_result(
                        res,
                        path,
                        use_vision=use_vision,
                        ollama_url=ollama_url,
                        vision_model=vision_model,
                        source_type=source_type,
                        vision_analyzer=vision_analyzer,
                    )
                    if is_image
                    else res
                )
            except Exception as exc:
                indra_err = f"indra-ocr failed ({type(exc).__name__}: {exc})"
        else:
            indra_err = "indra-ocr not installed on this host"

        docling_err: str | None = None
        if docling_ok:
            try:
                res = parse_with_docling(
                    path,
                    is_paginated=True,
                    fallback_used=True,
                    fallback_reason=indra_err,
                )
                res.warnings.append(f"Tier 1 Indra OCR unavailable/failed ({indra_err}); used Tier 2 Docling.")
                return (
                    _finalize_screenshot_result(
                        res,
                        path,
                        use_vision=use_vision,
                        ollama_url=ollama_url,
                        vision_model=vision_model,
                        source_type=source_type,
                        vision_analyzer=vision_analyzer,
                    )
                    if is_image
                    else res
                )
            except Exception as exc:
                docling_err = f"docling failed ({type(exc).__name__}: {exc})"
        else:
            docling_err = "docling not installed on this host"

        if ext in TIER1_PDF_EXTS:
            return _parse_pdf_stdlib_fallback(
                path, reason=f"{indra_err}; {docling_err}"
            )

        # If image OCR engines are unavailable but explicit vision extraction was requested & succeeds:
        if is_image and use_vision and (vision_analyzer is not None or ollama_url):
            vision_text = (
                vision_analyzer(path, model=vision_model)
                if vision_analyzer is not None
                else analyze_screenshot_with_ollama(path, ollama_url=ollama_url or "", model=vision_model)
            )
            if isinstance(vision_text, str) and vision_text.strip():
                resolved_st = str(source_type or "forum_screenshot").strip() or "forum_screenshot"
                return ParseResult(
                    markdown=f"<!-- page: 1 -->\n{vision_text.strip()}\n",
                    parser_used=f"ollama-vision:{vision_model}",
                    parser_tier=2,
                    fallback_used=True,
                    fallback_reason=f"{indra_err}; {docling_err}",
                    page_count=1,
                    locators=[{"page": 1}],
                    warnings=[f"OCR engines unavailable ({indra_err}; {docling_err}); used local vision extraction."],
                    metadata={
                        "doc_type": "screenshot",
                        "source_type": resolved_st,
                        "vision_used": True,
                        "vision_status": "extracted",
                        "vision_model": vision_model,
                    },
                )

        raise ParserError(
            f"unable to OCR image '{path.name}': {indra_err}; {docling_err}"
        )

    # Auto Tier 2: DOCX / PPTX / XLSX / HTML -> Docling
    if ext in TIER2_OFFICE_EXTS:
        if docling_ok:
            return parse_with_docling(path, is_paginated=(ext in (".pptx",)))
        if ext in (".html", ".htm"):
            return _parse_text_stdlib(path)
        raise ParserError(
            f"docling is required to parse '{ext}' documents and is not installed on this host"
        )

    # Unknown extension -> try safe UTF-8 text if small/readable
    return _parse_text_stdlib(path)
