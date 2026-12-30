"""Deterministic SQLite Analyst Engine for Atlas ICM Vault Sidecar.

Solves exhaustive, citation-backed analytical workflows across strictly isolated
workspaces (with explicit opt-in cross-scope references) without RAG ``topN``
blindspots:
  - ``icm_facts.db`` (SQLite WAL mode under ``<vault_root>/icm_facts.db``)
  - Tables: ``doc_facts`` + ``fact_items``
  - ``extract_and_index_document()`` — idempotent per ``(workspace, filename)``
  - ``query_frequency()`` — deterministic SQL counts ranked by distinct client/doc
  - ``extract_table()`` — exhaustive sweep across ALL matching docs (0 unread)
  - ``cross_reference()`` — source-to-target evidence matching + honest ``not_observed`` gaps
  - ``breakdown_source()`` — full-document domains/IOCs, ordered step chain, control failures, quotes
"""

from __future__ import annotations

from collections import Counter
import contextlib
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import socket
import sqlite3
from typing import Any
import urllib.error
from urllib.parse import urlsplit
import urllib.request

from icm_vault import ICMVault, ICMVaultError, _parse_frontmatter, validate_slug


class AnalystEngineError(Exception):
    """Metadata-only error raised by the Atlas Analyst Engine."""


FACTS_DB_FILENAME = "icm_facts.db"
VALID_FACT_KINDS: frozenset[str] = frozenset(
    {"technique", "entity", "domain", "offer", "control_gap", "step"}
)
_ALLOWED_LOOPBACK_HOSTS: frozenset[str] = frozenset({"127.0.0.1", "localhost"})

# Curated canonical technique catalog (synonym-normalized, case-insensitive)
_CANONICAL_TECHNIQUES: tuple[tuple[str, str, re.Pattern[str]], ...] = (
    (
        "SIM-Swap",
        "sim-swap",
        re.compile(r"\bsim[\s-]?swap(?:ping|s)?\b|\bsim[\s-]?jacking\b|\bport[- ]?out\s+attack\b", re.IGNORECASE),
    ),
    (
        "AiTM-Phishing",
        "aitm-phishing",
        re.compile(
            r"\baitm(?:[\s-]?phishing)?\b|\badversary[- ]in[- ]the[- ]middle\b|\bevilginx\b|\breverse[- ]proxy\s+phishing\b",
            re.IGNORECASE,
        ),
    ),
    (
        "Credential-Stuffing",
        "credential-stuffing",
        re.compile(r"\bcredential[\s-]?stuffing\b|\bpassword[\s-]?spraying\b|\bcombo[\s-]?list\s+attack\b", re.IGNORECASE),
    ),
    (
        "OTP-Bypass",
        "otp-bypass",
        re.compile(
            r"\botp[\s-]?bypass(?:es|ing)?\b|\botp[\s-]?bot\b|\botp[\s-]?stealer\b|\bmfa[\s-]?bypass\b|\b2fa[\s-]?bypass\b|\bsms[\s-]?otp[\s-]?interception\b",
            re.IGNORECASE,
        ),
    ),
    (
        "ISP-Account-Takeover",
        "isp-account-takeover",
        re.compile(
            r"\b(?:comcast|xfinity|isp|telecom|carrier)[\s-]+(?:account[\s-]+)?takeover\b|\bisp[\s-]+account[\s-]+takeover\b|\bisp[\s-]+ato\b",
            re.IGNORECASE,
        ),
    ),
    (
        "Account-Takeover",
        "account-takeover",
        re.compile(r"\baccount[\s-]?takeover\b|\b(?:bank|customer|subscriber)[\s-]+ato\b", re.IGNORECASE),
    ),
    (
        "MFA-Fatigue",
        "mfa-fatigue",
        re.compile(r"\bmfa[\s-]?fatigue\b|\bpush[\s-]?bombing\b|\bmfa[\s-]?bombing\b", re.IGNORECASE),
    ),
    (
        "Infostealer",
        "infostealer",
        re.compile(r"\binfostealers?\b|\binfo[- ]?stealers?\b|\bstealer\s+logs?\b|\blumma\b|\bredline\s+stealer\b|\braccoon\s+stealer\b", re.IGNORECASE),
    ),
    (
        "Vishing",
        "vishing",
        re.compile(r"\bvishing\b|\bvoice[\s-]?phishing\b|\bhelpdesk\s+social\s+engineering\b|\bcallback\s+phishing\b", re.IGNORECASE),
    ),
    (
        "Deepfake-Voice",
        "deepfake-voice",
        re.compile(r"\bdeepfake[\s-]?voice\b|\bvoice[\s-]?cloning\b|\bai[\s-]?voice[\s-]?spoofing\b", re.IGNORECASE),
    ),
    (
        "Session-Hijacking",
        "session-hijacking",
        re.compile(r"\bsession[\s-]?hijack(?:ing)?\b|\bcookie[\s-]?replay\b|\bsession\s+cookie\s+theft\b|\btoken[\s-]?theft\b", re.IGNORECASE),
    ),
    (
        "SS7-Interception",
        "ss7-interception",
        re.compile(r"\bss7[\s-]?(?:interception|attack|exploit|hijack)\b|\bdiameter[\s-]?exploit\b", re.IGNORECASE),
    ),
    (
        "SIM-Box-Fraud",
        "sim-box-fraud",
        re.compile(r"\bsim[\s-]?box(?:es)?\b", re.IGNORECASE),
    ),
    (
        "Residential-Proxy-Abuse",
        "residential-proxy-abuse",
        re.compile(r"\bresidential[\s-]?prox(?:y|ies)\b", re.IGNORECASE),
    ),
    (
        "BEC",
        "bec",
        re.compile(r"\bbusiness\s+email\s+compromise\b|\bbec\b", re.IGNORECASE),
    ),
    (
        "Ransomware",
        "ransomware",
        re.compile(r"\bransomware\b", re.IGNORECASE),
    ),
    # Last, and only where the word stands alone: the special kinds have their own entry above.
    (
        "Phishing",
        "phishing",
        re.compile(
            r"(?<!aitm[\s-])(?<!voice[\s-])(?<!callback[\s-])(?<!proxy[\s-])\bphishing\b(?![\s-]resistant)",
            re.IGNORECASE,
        ),
    ),
)

_KNOWN_ENTITIES: tuple[str, ...] = (
    "Comcast",
    "Xfinity",
    "Verizon",
    "T-Mobile",
    "AT&T",
    "Okta",
    "Microsoft",
    "Microsoft 365",
    "Google",
    "Cloudflare",
    "Telegram",
    "Discord",
    "Evilginx",
    "FIDO2",
    "WebAuthn",
    "NIST",
    "CISA",
    "MITRE",
    "Twilio",
    "Stripe",
    "PayPal",
)

_ORG_ENTITY_RE = re.compile(
    r"\b([A-Z][A-Za-z0-9&'-]+(?:\s+[A-Z][A-Za-z0-9&'-]+){0,3}\s+"
    r"(?:Bank|Credit|Financial|Telecom|Corp|Corporation|Security|Labs|Networks|Wireless|Systems|Group|Trust|Holdings|Capital|Exchange))\b"
)

# Domain / URL / defanged domain + IPv4 regexes
_DEFANGED_OR_DOMAIN_RE = re.compile(
    r"(?:hxxps?://|https?://)?\b("
    r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\[\.\]|\.))"
    r"+(?:com|net|org|io|co|gov|edu|ai|dev|app|xyz|info|biz|ru|uk|de|il|me|gg|to|top|shop|online|site|club|cc|tv|us|ca|eu)"
    r")\b",
    re.IGNORECASE,
)
_MD_LINK_RE = re.compile(r"\[([^\[\]]+)\]\(([^()\s]+)\)")
_IPV4_RE = re.compile(r"\b(\d{1,3}(?:\.\d{1,3}){3})\b")
_NON_DOMAIN_EXTS: frozenset[str] = frozenset(
    {"md", "txt", "pdf", "png", "jpg", "jpeg", "webp", "mp4", "mp3", "wav", "m4a", "json", "csv", "log", "py", "js", "ts", "html", "docx", "xlsx"}
)
_ISO_DATE_RE = re.compile(r"\b(20\d{2}-\d{2}-\d{2})\b")
_PAGE_MARKER_RE = re.compile(r"<!--\s*page:\s*(\d+)\s*-->", re.IGNORECASE)
_HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*#*$")
_TIMESTAMP_INLINE_RE = re.compile(
    r"(\[\d{2,}:\d{2}(?::\d{2})?\]|\[(?:audio|visual)\s+\d+(?:\.\d+)?s(?:-\d+(?:\.\d+)?s)?\])",
    re.IGNORECASE,
)
_PRICE_RE = re.compile(
    r"(?:USD\s*\$?\s*\d[\d,]*(?:\.\d{1,2})?|\$\s*\d[\d,]*(?:\.\d{1,2})?|€\s*\d[\d,]*(?:\.\d{1,2})?|£\s*\d[\d,]*(?:\.\d{1,2})?|\d+(?:\.\d+)?\s*(?:BTC|ETH|USDT|XMR))"
    r"(?:\s*(?:/|per\s+)(?:mo|month|wk|week|day|yr|year|call|otp|sms|hit|license|lifetime|seat))?",
    re.IGNORECASE,
)
_HANDLE_RE = re.compile(r"(?<![A-Za-z0-9._%+-])(@[A-Za-z0-9_][A-Za-z0-9_.-]{1,40})")
_SELLER_INLINE_RE = re.compile(
    r"(?:seller|vendor|actor|posted\s+by|author|contact|by)\s*[:=]\s*(@?[A-Za-z0-9_.-]{2,48})",
    re.IGNORECASE,
)
_NUMBERED_STEP_RE = re.compile(
    r"^(?:[-*•]\s*)?(?:(?:step|phase|stage)\s*(\d+)\s*[:.)-]\s*|(\d+)\.\s+)(.+)$",
    re.IGNORECASE,
)
_CONTROL_GAP_SECTION_RE = re.compile(
    r"control\s+(?:failure|gap|weakness|finding)|root\s+cause|what\s+failed|security\s+gap|weakness|gaps?",
    re.IGNORECASE,
)
_STEP_SECTION_RE = re.compile(
    r"step[\s-]by[\s-]step|attack\s+chain|kill\s+chain|timeline|sequence|incident\s+flow|attack\s+flow|procedure",
    re.IGNORECASE,
)
_TECHNIQUE_SECTION_RE = re.compile(
    r"key\s+techniques|techniques|attack\s+types|tactics|trends",
    re.IGNORECASE,
)
_ENTITY_SECTION_RE = re.compile(
    r"entities|references|targets|involved\s+parties|actors",
    re.IGNORECASE,
)
_CONTROL_GAP_CUE_RE = re.compile(
    r"\b(?:control\s+(?:failure|gap)|failed\s+to|missing\s+|lacked\s+|no\s+(?:port[- ]?out\s+pin|fido2|hardware\s+key|phishing[- ]?resistant|device\s+binding|mfa|2fa|verification|rate\s+limit|step[- ]?up|callback\s+check)|"
    r"sms[- ]?only\s+(?:mfa|2fa|otp)|relied\s+on\s+(?:static\s+)?kba|static\s+kba|weak\s+verification|did\s+not\s+(?:verify|require|enforce|block|detect)|"
    r"not\s+enforced|bypassed\s+because|allowed\s+password\s+reset|no\s+account\s+lock|unverified\s+helpdesk)\b",
    re.IGNORECASE,
)


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def normalize_label(text: str) -> str:
    """Normalize a label into a stable lowercase hyphenated key for exact grouping."""
    clean = re.sub(r"[^a-z0-9]+", "-", str(text or "").strip().lower()).strip("-")
    return clean or "unknown"


def _strip_md_emphasis(text: str) -> str:
    """Strip Markdown bold/italic/code wrappers while preserving underscores inside handles/identifiers."""
    s = str(text or "")
    s = s.replace("**", "").replace("__", "").replace("`", "")
    s = re.sub(r"(?<!\w)[*_]+|[*_]+(?!\w)", "", s)
    return s.strip()


def _canonicalize_technique(text: str) -> tuple[str, str]:
    for canonical, norm, rx in _CANONICAL_TECHNIQUES:
        if rx.search(text):
            return canonical, norm
    cleaned = _strip_md_emphasis(text).strip(" :-—–•")
    return cleaned, normalize_label(cleaned)


def get_facts_db_path(vault: ICMVault) -> Path:
    return vault.vault_root / FACTS_DB_FILENAME


def _open_facts_db(vault: ICMVault) -> sqlite3.Connection:
    db_path = get_facts_db_path(vault)
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path), timeout=15.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA foreign_keys=ON")
    _init_schema(conn)
    return conn


def _close_facts_db(conn: sqlite3.Connection) -> None:
    try:
        conn.execute("PRAGMA wal_checkpoint(PASSIVE)")
    except sqlite3.Error:
        pass
    finally:
        conn.close()


def _init_schema(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS doc_facts (
            source_id TEXT NOT NULL,
            workspace TEXT NOT NULL,
            filename TEXT NOT NULL,
            source_type TEXT NOT NULL DEFAULT 'document',
            doc_date TEXT,
            client_or_entity TEXT,
            summary TEXT,
            raw_json TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (workspace, filename)
        );
        CREATE INDEX IF NOT EXISTS idx_doc_facts_ws_type_date
            ON doc_facts (workspace, source_type, doc_date);

        CREATE TABLE IF NOT EXISTS fact_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            source_id TEXT NOT NULL,
            workspace TEXT NOT NULL,
            filename TEXT NOT NULL,
            kind TEXT NOT NULL CHECK(kind IN ('technique', 'entity', 'domain', 'offer', 'control_gap', 'step')),
            label TEXT NOT NULL,
            normalized_label TEXT NOT NULL,
            price TEXT,
            seller TEXT,
            locator TEXT NOT NULL,
            quote TEXT NOT NULL,
            mentions INTEGER NOT NULL DEFAULT 1
        );
        CREATE INDEX IF NOT EXISTS idx_fact_items_ws_kind_norm
            ON fact_items (workspace, kind, normalized_label);
        CREATE INDEX IF NOT EXISTS idx_fact_items_ws_file
            ON fact_items (workspace, filename);
        """
    )
    # A database from before the count. Its facts count once each until the sources are read again.
    if "mentions" not in {row[1] for row in conn.execute("PRAGMA table_info(fact_items)")}:
        try:
            conn.execute("ALTER TABLE fact_items ADD COLUMN mentions INTEGER NOT NULL DEFAULT 1")
        except sqlite3.OperationalError as error:
            # Another request added it in the meantime.
            if "duplicate column" not in str(error):
                raise


def _is_valid_ipv4(ip_str: str) -> bool:
    parts = ip_str.split(".")
    if len(parts) != 4:
        return False
    for p in parts:
        if not p.isdigit():
            return False
        n = int(p)
        if n < 0 or n > 255:
            return False
    # Ignore version-like 0.x.x.x
    if int(parts[0]) == 0:
        return False
    return True


def _extract_domains_from_line(line: str) -> Counter[str]:
    """Every web address and IP address in a line, and how often it stands there."""
    found: Counter[str] = Counter()
    for m in _DEFANGED_OR_DOMAIN_RE.finditer(line):
        raw_dom = m.group(1).replace("[.]", ".").lower().strip(".")
        if "." in raw_dom and raw_dom.rsplit(".", 1)[-1] not in _NON_DOMAIN_EXTS:
            found[raw_dom] += 1
    for m in _IPV4_RE.finditer(line):
        if _is_valid_ipv4(m.group(1)):
            found[m.group(1)] += 1
    # A link that shows its own address, [example.com](https://example.com), says it once.
    for shown, target in _MD_LINK_RE.findall(line):
        for dom in _extract_domains_from_line(shown).keys() & _extract_domains_from_line(target).keys():
            found[dom] -= 1
    return found


def _infer_source_type(meta: dict[str, Any], filename: str, body: str) -> str:
    for key in ("source_type", "doc_type"):
        val = meta.get(key)
        if isinstance(val, str) and val.strip():
            low = val.strip().lower()
            if low == "screenshot":
                return "forum_screenshot"
            return low
    fname_low = filename.lower()
    if any(tok in fname_low for tok in ("podcast", "audio", ".mp3", ".m4a", ".wav")):
        return "podcast"
    if any(tok in fname_low for tok in ("forum", "screenshot", ".png", ".jpg", ".jpeg", ".webp")):
        return "forum_screenshot"
    if any(tok in fname_low for tok in ("call", "transcript", "interview", "client")):
        return "client_call"
    if any(tok in fname_low for tok in ("research", "report", "advisory", "brief")):
        return "research"
    if "# Podcast / Audio:" in body:
        return "podcast"
    return "document"


def _infer_doc_date(meta: dict[str, Any], filename: str, body: str) -> str | None:
    for key in ("doc_date", "date", "call_date", "recorded_at", "published_at"):
        val = meta.get(key)
        if isinstance(val, str):
            m = _ISO_DATE_RE.search(val)
            if m:
                return m.group(1)
    for line in body.splitlines()[:25]:
        if re.search(r"\bdate\b", line, re.IGNORECASE):
            m = _ISO_DATE_RE.search(line)
            if m:
                return m.group(1)
    m_fn = _ISO_DATE_RE.search(filename)
    if m_fn:
        return m_fn.group(1)
    return None


def _infer_client_or_entity(meta: dict[str, Any], filename: str, body: str) -> str | None:
    for key in ("client_or_entity", "client", "organization", "entity", "account"):
        val = meta.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip()
    for line in body.splitlines()[:30]:
        m = re.match(
            r"^(?:[-*•]\s*)?(?:\*\*)?(?:client|customer|organization|account|company|victim)(?:\*\*)?\s*[:=]\s*(.+)$",
            line.strip(),
            re.IGNORECASE,
        )
        if m:
            val = _strip_md_emphasis(m.group(1))
            if val:
                return val
    return None


def _extract_summary(body: str) -> str:
    lines = body.splitlines()
    in_tldr = False
    tldr_lines: list[str] = []
    for line in lines:
        s = line.strip()
        hm = _HEADING_RE.match(s)
        if hm:
            if in_tldr:
                break
            if re.search(r"tl;?dr|summary|overview", hm.group(2), re.IGNORECASE):
                in_tldr = True
            continue
        if in_tldr and s and not _PAGE_MARKER_RE.fullmatch(s):
            tldr_lines.append(s)
            if len(" ".join(tldr_lines)) >= 280:
                break
    if tldr_lines:
        return " ".join(tldr_lines)[:320].strip()

    paras: list[str] = []
    for line in lines:
        s = line.strip()
        if not s or s.startswith("#") or _PAGE_MARKER_RE.fullmatch(s) or s.startswith("|") or s.startswith("---"):
            continue
        paras.append(s)
        if len(" ".join(paras)) >= 280:
            break
    return " ".join(paras)[:320].strip()


def _parse_markdown_table_offers(
    lines: list[str],
    *,
    page_by_line: list[int | None],
    section_by_line: list[str | None],
    default_seller_by_line: list[str | None],
) -> tuple[list[dict[str, Any]], set[int]]:
    """Extract offers from Markdown pipe tables (preserving exact price, seller, locator, quote)."""
    offers: list[dict[str, Any]] = []
    consumed_lines: set[int] = set()
    n = len(lines)
    i = 0
    while i < n:
        line = lines[i].strip()
        if "|" in line and line.count("|") >= 2 and (i + 1) < n:
            sep = lines[i + 1].strip()
            if re.fullmatch(r"\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?", sep):
                headers = [c.strip().lower() for c in line.strip("|").split("|")]
                svc_idx = next(
                    (idx for idx, h in enumerate(headers) if any(k in h for k in ("service", "offer", "listing", "item", "tool", "product", "bot", "name"))),
                    None,
                )
                price_idx = next(
                    (idx for idx, h in enumerate(headers) if any(k in h for k in ("price", "cost", "rate", "fee", "usd", "amount"))),
                    None,
                )
                seller_idx = next(
                    (idx for idx, h in enumerate(headers) if any(k in h for k in ("seller", "vendor", "actor", "handle", "author", "user", "contact"))),
                    None,
                )
                if price_idx is not None or svc_idx is not None:
                    consumed_lines.add(i)
                    consumed_lines.add(i + 1)
                    j = i + 2
                    row_num = 0
                    while j < n:
                        row_raw = lines[j].strip()
                        if not row_raw or "|" not in row_raw:
                            break
                        cells = [_strip_md_emphasis(c) for c in row_raw.strip("|").split("|")]
                        if not any(cells):
                            break
                        row_num += 1
                        consumed_lines.add(j)

                        service = cells[svc_idx] if (svc_idx is not None and svc_idx < len(cells)) else (cells[0] if cells else "")
                        price = cells[price_idx] if (price_idx is not None and price_idx < len(cells)) else None
                        seller = cells[seller_idx] if (seller_idx is not None and seller_idx < len(cells)) else None

                        if not price:
                            pm = _PRICE_RE.search(row_raw)
                            price = pm.group(0).strip() if pm else None
                        if not seller:
                            hm = _HANDLE_RE.search(row_raw)
                            seller = hm.group(1) if hm else default_seller_by_line[j]

                        if service and (price or seller):
                            pg = page_by_line[j]
                            sec = section_by_line[j]
                            if pg is not None:
                                loc = f"p. {pg}, row {row_num}"
                            elif sec:
                                loc = f"sec: {sec}, row {row_num}"
                            else:
                                loc = f"row {row_num}"
                            offers.append(
                                {
                                    "kind": "offer",
                                    "label": service,
                                    "normalized_label": normalize_label(service),
                                    "price": price,
                                    "seller": seller,
                                    "locator": loc,
                                    "quote": row_raw[:300],
                                }
                            )
                        j += 1
                    i = j
                    continue
        i += 1
    return offers, consumed_lines


def _extract_deterministic_facts(
    *,
    filename: str,
    parsed_md: str,
    metadata: dict[str, Any] | None = None,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Deterministically parse frontmatter + body into doc metadata and typed fact_items."""
    fm, body = _parse_frontmatter(parsed_md or "")
    merged_meta: dict[str, Any] = {**fm, **(metadata or {})}

    source_id = str(merged_meta.get("source_id") or Path(filename).stem).strip()
    source_type = _infer_source_type(merged_meta, filename, body)
    doc_date = _infer_doc_date(merged_meta, filename, body)
    client_or_entity = _infer_client_or_entity(merged_meta, filename, body)
    summary = _extract_summary(body)

    lines = body.splitlines()
    current_page: int | None = None
    current_section: str | None = None
    current_seller: str | None = None

    page_by_line: list[int | None] = []
    section_by_line: list[str | None] = []
    seller_by_line: list[str | None] = []
    locator_by_line: list[str] = []

    for line in lines:
        stripped = line.strip()
        pm = _PAGE_MARKER_RE.search(stripped)
        if pm:
            current_page = int(pm.group(1))
        hm = _HEADING_RE.match(stripped)
        if hm:
            current_section = hm.group(2).strip()
            # Reset post-level seller when entering a brand new post/section heading
            if re.search(r"post|listing|thread|ad\b", current_section, re.IGNORECASE):
                current_seller = None

        sm = _SELLER_INLINE_RE.search(stripped)
        if sm and not _PRICE_RE.search(stripped):
            current_seller = sm.group(1).strip().rstrip(",;.)]")

        tsm = _TIMESTAMP_INLINE_RE.search(stripped)
        if tsm:
            loc = tsm.group(1)
        elif current_page is not None:
            loc = f"p. {current_page}"
        elif current_section:
            loc = f"sec: {current_section}"
        else:
            loc = "full text"

        page_by_line.append(current_page)
        section_by_line.append(current_section)
        seller_by_line.append(current_seller)
        locator_by_line.append(loc)

    items: list[dict[str, Any]] = []
    by_key: dict[tuple[str, str, str], dict[str, Any]] = {}
    counted: set[tuple[str, str, str, int | None]] = set()
    line_at: int | None = None

    def add_item(
        kind: str,
        label: str,
        *,
        normalized: str | None = None,
        price: str | None = None,
        seller: str | None = None,
        locator: str = "full text",
        quote: str = "",
        mentions: int = 1,
    ) -> None:
        clean_label = str(label or "").strip()
        if not clean_label or kind not in VALID_FACT_KINDS:
            return
        norm = normalized or normalize_label(clean_label)
        dedup_key = (kind, norm, f"{locator}|{price or ''}|{seller or ''}")
        # Two rules can find the same fact in one line. That line counts once.
        first_time_here = (*dedup_key, line_at) not in counted
        counted.add((*dedup_key, line_at))
        known = by_key.get(dedup_key)
        if known is not None:
            if first_time_here:
                known["mentions"] += mentions
            return
        by_key[dedup_key] = {
            "kind": kind,
            "label": clean_label[:240],
            "normalized_label": norm[:120],
            "price": str(price).strip() if price else None,
            "seller": str(seller).strip() if seller else None,
            "locator": str(locator or "full text").strip(),
            "quote": str(quote or clean_label).strip()[:320],
            "mentions": mentions,
        }
        items.append(by_key[dedup_key])

    # 1. Frontmatter explicit arrays (techniques / attack_types / entities)
    for fm_key in ("techniques", "attack_types"):
        raw_list = merged_meta.get(fm_key)
        if isinstance(raw_list, list):
            for entry in raw_list:
                if isinstance(entry, str) and entry.strip():
                    canon, norm = _canonicalize_technique(entry)
                    add_item("technique", canon, normalized=norm, locator="frontmatter", quote=f"{fm_key}: {entry}")

    if client_or_entity:
        add_item("entity", client_or_entity, locator="metadata", quote=f"client_or_entity: {client_or_entity}")

    for fm_key in ("entities",):
        raw_list = merged_meta.get(fm_key)
        if isinstance(raw_list, list):
            for entry in raw_list:
                if isinstance(entry, str) and entry.strip():
                    add_item("entity", entry.strip(), locator="frontmatter", quote=f"{fm_key}: {entry}")

    # 2. Markdown table offers first (so we don't double-parse table lines as free-text offers)
    table_offers, consumed_table_lines = _parse_markdown_table_offers(
        lines,
        page_by_line=page_by_line,
        section_by_line=section_by_line,
        default_seller_by_line=seller_by_line,
    )
    for off in table_offers:
        add_item(
            "offer",
            off["label"],
            normalized=off["normalized_label"],
            price=off["price"],
            seller=off["seller"],
            locator=off["locator"],
            quote=off["quote"],
        )

    # 3. Line-by-line structured extraction
    in_code_fence = False
    for idx, raw_line in enumerate(lines):
        line_at = idx
        stripped = raw_line.strip()
        if stripped.startswith("```") or stripped.startswith("~~~"):
            in_code_fence = not in_code_fence
            continue
        if not stripped or _PAGE_MARKER_RE.fullmatch(stripped) or _HEADING_RE.match(stripped):
            continue
        if re.fullmatch(r"[-*_]{3,}", stripped):
            continue

        loc = locator_by_line[idx]
        sec = section_by_line[idx] or ""
        ctx_seller = seller_by_line[idx]

        # 3a. Techniques (canonical catalog matches)
        for canon_label, canon_norm, rx in _CANONICAL_TECHNIQUES:
            found = len(rx.findall(stripped))
            if found:
                add_item(
                    "technique", canon_label, normalized=canon_norm, locator=loc, quote=stripped, mentions=found
                )

        # Explicit inline "Technique: X" or "Attack Type: X"
        tm = re.match(
            r"^(?:[-*•]\s*)?(?:\*\*)?(?:technique|attack\s+type|tactic|threat)(?:\*\*)?\s*[:=]\s*(.+)$",
            stripped,
            re.IGNORECASE,
        )
        if tm:
            for part in re.split(r"[,;]", tm.group(1)):
                clean_p = _strip_md_emphasis(part)
                if clean_p and len(clean_p) <= 80:
                    canon, norm = _canonicalize_technique(clean_p)
                    add_item("technique", canon, normalized=norm, locator=loc, quote=stripped)
        elif _TECHNIQUE_SECTION_RE.search(sec) and stripped.startswith(("-", "*", "•")):
            # Capture bolded technique title in section bullets like "- [01:10] **SIM-Swap**: ..."
            bm = re.search(r"\*\*([^*]{2,60})\*\*", stripped)
            if bm:
                canon, norm = _canonicalize_technique(bm.group(1))
                add_item("technique", canon, normalized=norm, locator=loc, quote=stripped)

        # 3b. Domains & IPv4 indicators
        for dom, found in _extract_domains_from_line(stripped).items():
            add_item("domain", dom, normalized=dom.lower(), locator=loc, quote=stripped, mentions=found)

        # 3c. Entities
        for ent in _KNOWN_ENTITIES:
            found = len(re.findall(rf"\b{re.escape(ent)}\b", stripped, re.IGNORECASE))
            if found:
                add_item("entity", ent, locator=loc, quote=stripped, mentions=found)
        for org_name, found in Counter(om.group(1).strip() for om in _ORG_ENTITY_RE.finditer(stripped)).items():
            if len(org_name) >= 4:
                add_item("entity", org_name, locator=loc, quote=stripped, mentions=found)
        if _ENTITY_SECTION_RE.search(sec) and stripped.startswith(("-", "*", "•")):
            ent_text = re.sub(r"^[-*•]\s*", "", stripped)
            ent_text = _strip_md_emphasis(ent_text).split(":", 1)[0].strip()
            if ent_text and len(ent_text) <= 80 and not ent_text.startswith("("):
                add_item("entity", ent_text, locator=loc, quote=stripped)

        # 3d. Free-text / structured-post Offers (non-table lines with a currency price)
        if idx not in consumed_table_lines and not in_code_fence:
            pm = _PRICE_RE.search(stripped)
            if pm:
                price_str = pm.group(0).strip()
                # Check explicit seller on the line, or @handle, or post-level seller
                seller_match = _SELLER_INLINE_RE.search(stripped)
                handle_match = _HANDLE_RE.search(stripped)
                seller_str = (
                    seller_match.group(1).strip().rstrip(",;.)]")
                    if seller_match
                    else (handle_match.group(1) if handle_match else ctx_seller)
                )
                # Extract clean service label
                svc_match = re.search(
                    r"(?:service|offering|offer|listing|product|tool)\s*[:=]\s*([^|\-—–\n]+)",
                    stripped,
                    re.IGNORECASE,
                )
                if svc_match:
                    svc_label = _strip_md_emphasis(svc_match.group(1))
                else:
                    # Take portion before price or clean line minus price & seller clauses
                    before_price = stripped[: pm.start()].strip()
                    before_price = re.sub(r"^[-*•\d.)\s]+", "", before_price)
                    before_price = _strip_md_emphasis(before_price)
                    before_price = re.sub(r"\s*(?:price|cost|rate|fee)\s*[:=]?\s*$", "", before_price, flags=re.IGNORECASE)
                    before_price = before_price.strip(" :-—–|(")
                    if len(before_price) >= 3:
                        svc_label = before_price
                    else:
                        remainder = stripped.replace(price_str, "")
                        if seller_str:
                            remainder = remainder.replace(seller_str, "")
                        svc_label = _strip_md_emphasis(re.sub(r"^[-*•\s]+", "", remainder)).strip(" :-—–|()")
                if svc_label and len(svc_label) >= 3:
                    add_item(
                        "offer",
                        svc_label,
                        normalized=normalize_label(svc_label),
                        price=price_str,
                        seller=seller_str,
                        locator=loc,
                        quote=stripped,
                    )

        # 3e. Ordered Steps
        sm_step = _NUMBERED_STEP_RE.match(stripped)
        if sm_step:
            step_body = _strip_md_emphasis(sm_step.group(3))
            if step_body:
                add_item("step", step_body, locator=loc, quote=stripped)
        elif _STEP_SECTION_RE.search(sec) and stripped.startswith(("-", "*", "•")):
            step_body = _strip_md_emphasis(re.sub(r"^[-*•]\s*", "", stripped))
            if step_body:
                add_item("step", step_body, locator=loc, quote=stripped)

        # 3f. Control Gaps / Control Failures
        if _CONTROL_GAP_SECTION_RE.search(sec) and (
            stripped.startswith(("-", "*", "•")) or _NUMBERED_STEP_RE.match(stripped)
        ):
            gap_body = _strip_md_emphasis(re.sub(r"^(?:[-*•]|\d+\.)\s*", "", stripped))
            if gap_body:
                add_item("control_gap", gap_body, locator=loc, quote=stripped)
        elif _CONTROL_GAP_CUE_RE.search(stripped):
            gap_body = re.sub(r"^(?:[-*•]|\d+\.)\s*", "", stripped)
            gap_body = re.sub(r"^(?:\*\*)?(?:control\s+(?:failure|gap)|gap|root\s+cause)(?:\*\*)?\s*[:=]\s*", "", gap_body, flags=re.IGNORECASE)
            gap_body = _strip_md_emphasis(gap_body)
            if gap_body:
                add_item("control_gap", gap_body, locator=loc, quote=stripped)

    doc_record = {
        "source_id": source_id,
        "filename": filename,
        "original_filename": str(merged_meta.get("original_filename") or filename),
        "parsed_filename": str(merged_meta.get("parsed_filename") or f"{source_id}.md"),
        "source_type": source_type,
        "doc_date": doc_date,
        "client_or_entity": client_or_entity,
        "summary": summary,
        "metadata": {k: v for k, v in merged_meta.items() if isinstance(v, (str, int, float, bool, list, type(None)))},
    }
    return doc_record, items


def _enrich_facts_with_ollama(
    *,
    parsed_md: str,
    ollama_url: str,
    model: str = "qwen3:4b-instruct",
    keep_alive: str = "2m",
    timeout_s: float = 45.0,
) -> list[dict[str, Any]]:
    """Optional loopback-only Ollama JSON fact enrichment (validated against source text)."""
    parsed_u = urlsplit(ollama_url.strip())
    if parsed_u.scheme.lower() not in ("http", "https") or (parsed_u.hostname or "").lower() not in _ALLOWED_LOOPBACK_HOSTS:
        raise AnalystEngineError("ollama_url must target loopback (127.0.0.1 or localhost) only")
    base_url = ollama_url.strip().rstrip("/")
    prompt = (
        "Extract strictly factual items directly stated in the document below. "
        "Do NOT invent any item not supported verbatim by the text.\n"
        "Return JSON with key `items`: array of objects with keys "
        "`kind` ('technique'|'entity'|'domain'|'offer'|'control_gap'|'step'), "
        "`label`, `price` (or null), `seller` (or null), `locator`, `quote`.\n\n"
        f"{parsed_md[:6000]}"
    )
    payload = {
        "model": model.strip(),
        "stream": False,
        "think": False,
        "format": "json",
        "keep_alive": keep_alive,
        "options": {"num_predict": 1024, "temperature": 0.1},
        "messages": [{"role": "user", "content": prompt}],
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
                return []
            raw = resp.read(2 * 1024 * 1024)
        data = json.loads(raw.decode("utf-8", errors="replace"))
        content = (data.get("message") or {}).get("content") if isinstance(data, dict) else None
        if not isinstance(content, str) or not content.strip():
            return []
        obj = json.loads(content.strip())
    except (urllib.error.URLError, TimeoutError, socket.timeout, OSError, json.JSONDecodeError, ValueError):
        return []

    raw_items = obj.get("items") if isinstance(obj, dict) else None
    if not isinstance(raw_items, list):
        return []

    low_src = parsed_md.lower()
    verified: list[dict[str, Any]] = []
    for entry in raw_items:
        if not isinstance(entry, dict):
            continue
        kind = str(entry.get("kind") or "").strip().lower()
        label = str(entry.get("label") or "").strip()
        quote = str(entry.get("quote") or "").strip()
        if kind not in VALID_FACT_KINDS or not label:
            continue
        # Grounding check: label or core quote token must appear in source markdown
        if label.lower() not in low_src and (not quote or quote[:30].lower() not in low_src):
            continue
        if kind == "technique":
            label, norm = _canonicalize_technique(label)
        else:
            norm = normalize_label(label)
        verified.append(
            {
                "kind": kind,
                "label": label[:240],
                "normalized_label": norm[:120],
                "price": str(entry["price"]).strip() if entry.get("price") else None,
                "seller": str(entry["seller"]).strip() if entry.get("seller") else None,
                "locator": str(entry.get("locator") or "full text").strip(),
                "quote": (quote or label)[:320],
            }
        )
    return verified


def extract_and_index_document(
    vault: ICMVault,
    workspace: str,
    filename: str,
    parsed_md: str,
    metadata: dict[str, Any] | None = None,
    *,
    use_ollama: bool = False,
    ollama_url: str | None = None,
    summary_model: str = "qwen3:4b-instruct",
) -> dict[str, Any]:
    """Extract structured facts from ``parsed_md`` and index idempotently into ``icm_facts.db``."""
    clean_ws = validate_slug(workspace)
    clean_fn = str(filename or "").strip()
    if not clean_fn:
        raise AnalystEngineError("filename must be a non-empty string")

    doc_rec, items = _extract_deterministic_facts(
        filename=clean_fn,
        parsed_md=parsed_md,
        metadata=metadata,
    )

    if use_ollama and ollama_url:
        extra = _enrich_facts_with_ollama(
            parsed_md=parsed_md,
            ollama_url=ollama_url,
            model=summary_model,
        )
        seen = {(it["kind"], it["normalized_label"], it["locator"]) for it in items}
        for it in extra:
            k = (it["kind"], it["normalized_label"], it["locator"])
            if k not in seen:
                seen.add(k)
                items.append(it)

    now = _utc_now()
    raw_json = json.dumps(doc_rec, ensure_ascii=False, sort_keys=True)

    conn = _open_facts_db(vault)
    try:
        with conn:
            conn.execute(
                "DELETE FROM fact_items WHERE workspace = ? AND filename = ?",
                (clean_ws, clean_fn),
            )
            conn.execute(
                """
                INSERT OR REPLACE INTO doc_facts
                    (source_id, workspace, filename, source_type, doc_date, client_or_entity, summary, raw_json, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    doc_rec["source_id"],
                    clean_ws,
                    clean_fn,
                    doc_rec["source_type"],
                    doc_rec["doc_date"],
                    doc_rec["client_or_entity"],
                    doc_rec["summary"],
                    raw_json,
                    now,
                ),
            )
            conn.executemany(
                """
                INSERT INTO fact_items
                    (source_id, workspace, filename, kind, label, normalized_label, price, seller, locator, quote, mentions)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                [
                    (
                        doc_rec["source_id"],
                        clean_ws,
                        clean_fn,
                        it["kind"],
                        it["label"],
                        it["normalized_label"],
                        it["price"],
                        it["seller"],
                        it["locator"],
                        it["quote"],
                        it.get("mentions", 1),
                    )
                    for it in items
                ],
            )
    finally:
        _close_facts_db(conn)

    return {
        "workspace": clean_ws,
        "filename": clean_fn,
        "source_id": doc_rec["source_id"],
        "source_type": doc_rec["source_type"],
        "doc_date": doc_rec["doc_date"],
        "client_or_entity": doc_rec["client_or_entity"],
        "facts_indexed": len(items),
        "updated_at": now,
    }


def forget_document(vault: ICMVault, workspace: str, source_id: str) -> None:
    """Removes what was indexed about one source of one workspace."""
    conn = _open_facts_db(vault)
    try:
        with conn:
            for table in ("fact_items", "doc_facts"):
                conn.execute(f"DELETE FROM {table} WHERE workspace = ? AND source_id = ?", (validate_slug(workspace), source_id))
    finally:
        _close_facts_db(conn)


def reindex_workspace(
    vault: ICMVault,
    workspace: str | None = None,
    *,
    use_ollama: bool = False,
    ollama_url: str | None = None,
) -> dict[str, Any]:
    """Re-index all ``02-parsed/*.md`` files for one workspace (or all workspaces if None)."""
    target_slugs = (
        [validate_slug(workspace)]
        if workspace is not None
        else [ws["workspace"] for ws in vault.list_workspaces()]
    )
    docs_indexed = 0
    facts_indexed = 0
    for slug in target_slugs:
        ws_dir = vault.workspaces_dir / slug
        parsed_dir = ws_dir / "02-parsed"
        if not parsed_dir.is_dir():
            continue
        # Map source_id -> original manifest metadata
        originals_by_id: dict[str, dict[str, Any]] = {}
        try:
            for orig in vault.list_originals(slug):
                originals_by_id[orig["source_id"]] = orig
        except ICMVaultError:
            pass

        for md_path in sorted(parsed_dir.glob("*.md")):
            if not md_path.is_file() or md_path.is_symlink():
                continue
            raw_md = md_path.read_text(encoding="utf-8", errors="replace")
            fm, _body = _parse_frontmatter(raw_md)
            sid = str(fm.get("source_id") or md_path.stem)
            orig_meta = originals_by_id.get(sid, {})
            canonical_filename = str(
                fm.get("original_filename") or orig_meta.get("original_filename") or md_path.name
            )
            meta = {
                **orig_meta,
                **fm,
                "source_id": sid,
                "parsed_filename": md_path.name,
                "original_filename": canonical_filename,
            }
            res = extract_and_index_document(
                vault,
                slug,
                canonical_filename,
                raw_md,
                metadata=meta,
                use_ollama=use_ollama,
                ollama_url=ollama_url,
            )
            docs_indexed += 1
            facts_indexed += int(res["facts_indexed"])

    return {
        "workspaces_indexed": target_slugs,
        "docs_indexed": docs_indexed,
        "facts_indexed": facts_indexed,
    }


def _normalize_source_types(source_types: list[str] | tuple[str, ...] | str | None) -> list[str] | None:
    if source_types is None:
        return None
    if isinstance(source_types, str):
        clean = source_types.strip().lower()
        return [clean] if clean else None
    out = [str(st).strip().lower() for st in source_types if str(st).strip()]
    return out or None


def _build_doc_filter_clause(
    workspaces: list[str],
    source_types: list[str] | None,
    date_from: str | None,
    date_to: str | None,
    *,
    alias: str = "d",
) -> tuple[str, list[Any]]:
    clauses: list[str] = []
    params: list[Any] = []
    if len(workspaces) == 1:
        clauses.append(f"{alias}.workspace = ?")
        params.append(workspaces[0])
    else:
        placeholders = ", ".join("?" for _ in workspaces)
        clauses.append(f"{alias}.workspace IN ({placeholders})")
        params.extend(workspaces)
    if source_types:
        placeholders = ", ".join("?" for _ in source_types)
        clauses.append(f"LOWER({alias}.source_type) IN ({placeholders})")
        params.extend(source_types)
    if date_from:
        clauses.append(f"{alias}.doc_date IS NOT NULL AND {alias}.doc_date >= ?")
        params.append(str(date_from).strip())
    if date_to:
        clauses.append(f"{alias}.doc_date IS NOT NULL AND {alias}.doc_date <= ?")
        params.append(str(date_to).strip())
    return " AND ".join(clauses), params


def query_frequency(
    vault: ICMVault,
    workspace: str,
    *,
    source_types: list[str] | str | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
    kind: str = "technique",
    rank_by: str = "client",
    extra_workspaces: list[str] | None = None,
) -> dict[str, Any]:
    """Deterministic SQL frequency ranking by distinct client or document (solves Q1 & Q5)."""
    clean_ws = validate_slug(workspace)
    if kind not in VALID_FACT_KINDS:
        raise AnalystEngineError(f"kind must be one of {sorted(VALID_FACT_KINDS)}")
    if rank_by not in ("client", "doc", "mention"):
        raise AnalystEngineError("rank_by must be 'client', 'doc', or 'mention'")

    target_workspaces = [clean_ws]
    explicit_cross_scope = False
    if extra_workspaces:
        for ew in extra_workspaces:
            slug = validate_slug(ew)
            if slug not in target_workspaces:
                target_workspaces.append(slug)
                explicit_cross_scope = True

    st_list = _normalize_source_types(source_types)
    where_sql, params = _build_doc_filter_clause(target_workspaces, st_list, date_from, date_to, alias="d")

    conn = _open_facts_db(vault)
    try:
        docs_row = conn.execute(
            f"SELECT COUNT(*) AS cnt FROM doc_facts d WHERE {where_sql}",
            params,
        ).fetchone()
        docs_checked = int(docs_row["cnt"]) if docs_row else 0

        rows = conn.execute(
            f"""
            SELECT
                f.normalized_label,
                f.label,
                f.workspace,
                f.filename,
                f.source_id,
                f.locator,
                f.quote,
                f.mentions,
                d.source_type,
                d.doc_date,
                d.client_or_entity
            FROM fact_items f
            INNER JOIN doc_facts d
                ON d.workspace = f.workspace AND d.filename = f.filename
            WHERE {where_sql} AND f.kind = ?
            ORDER BY f.id ASC
            """,
            [*params, kind],
        ).fetchall()
    finally:
        _close_facts_db(conn)

    grouped: dict[str, dict[str, Any]] = {}
    for r in rows:
        norm = str(r["normalized_label"])
        client_key = str(r["client_or_entity"] or "").strip() or str(r["filename"])
        doc_key = f"{r['workspace']}/{r['filename']}"
        bucket = grouped.get(norm)
        if bucket is None:
            bucket = {
                "label": str(r["label"]),
                "normalized_label": norm,
                "clients_set": set(),
                "docs_set": set(),
                "source_types_set": set(),
                "by_source_type": {},
                "mention_count": 0,
                "evidence": [],
            }
            grouped[norm] = bucket
        bucket["clients_set"].add(client_key)
        bucket["docs_set"].add(doc_key)
        st = str(r["source_type"] or "document")
        bucket["source_types_set"].add(st)
        bucket["by_source_type"].setdefault(st, set()).add(doc_key)
        bucket["mention_count"] += int(r["mentions"])
        bucket["evidence"].append(
            {
                "workspace": str(r["workspace"]),
                "filename": str(r["filename"]),
                "source_id": str(r["source_id"]),
                "client_or_entity": r["client_or_entity"],
                "source_type": st,
                "doc_date": r["doc_date"],
                "locator": str(r["locator"]),
                "quote": str(r["quote"]),
            }
        )

    items_out: list[dict[str, Any]] = []
    for bucket in grouped.values():
        items_out.append(
            {
                "label": bucket["label"],
                "normalized_label": bucket["normalized_label"],
                "client_count": len(bucket["clients_set"]),
                "doc_count": len(bucket["docs_set"]),
                "mention_count": bucket["mention_count"],
                "clients": sorted(bucket["clients_set"]),
                "source_types": sorted(bucket["source_types_set"]),
                "doc_counts_by_source_type": {
                    st: len(dset) for st, dset in sorted(bucket["by_source_type"].items())
                },
                "evidence": bucket["evidence"],
            }
        )

    if rank_by == "client":
        items_out.sort(key=lambda x: (-x["client_count"], -x["doc_count"], -x["mention_count"], x["label"].lower()))
    elif rank_by == "doc":
        items_out.sort(key=lambda x: (-x["doc_count"], -x["client_count"], -x["mention_count"], x["label"].lower()))
    else:
        items_out.sort(key=lambda x: (-x["mention_count"], -x["client_count"], -x["doc_count"], x["label"].lower()))

    return {
        "workspace": clean_ws,
        "workspaces_checked": target_workspaces,
        "explicit_cross_scope": explicit_cross_scope,
        "scope_isolated": not explicit_cross_scope,
        "kind": kind,
        "rank_by": rank_by,
        "filters": {
            "source_types": st_list,
            "date_from": date_from,
            "date_to": date_to,
        },
        "docs_checked": docs_checked,
        "items": items_out,
    }


def extract_table(
    vault: ICMVault,
    workspace: str,
    *,
    source_types: list[str] | str | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
    kind: str = "offer",
    keyword: str | None = None,
) -> dict[str, Any]:
    """Exhaustively sweep ALL matching docs in ``workspace`` (0 unread, zero topN blindspot; solves Q2)."""
    clean_ws = validate_slug(workspace)
    if kind not in VALID_FACT_KINDS:
        raise AnalystEngineError(f"kind must be one of {sorted(VALID_FACT_KINDS)}")

    st_list = _normalize_source_types(source_types)
    where_sql, params = _build_doc_filter_clause([clean_ws], st_list, date_from, date_to, alias="d")
    kw = str(keyword or "").strip().lower() or None

    conn = _open_facts_db(vault)
    try:
        docs_row = conn.execute(
            f"SELECT COUNT(*) AS cnt FROM doc_facts d WHERE {where_sql}",
            params,
        ).fetchone()
        docs_checked = int(docs_row["cnt"]) if docs_row else 0

        rows = conn.execute(
            f"""
            SELECT
                f.label,
                f.normalized_label,
                f.price,
                f.seller,
                f.filename,
                f.source_id,
                f.locator,
                f.quote,
                d.source_type,
                d.doc_date,
                d.client_or_entity
            FROM fact_items f
            INNER JOIN doc_facts d
                ON d.workspace = f.workspace AND d.filename = f.filename
            WHERE {where_sql} AND f.kind = ?
            ORDER BY d.filename ASC, f.id ASC
            """,
            [*params, kind],
        ).fetchall()
    finally:
        _close_facts_db(conn)

    table_rows: list[dict[str, Any]] = []
    for r in rows:
        if kw:
            haystack = " ".join(
                str(v or "")
                for v in (r["label"], r["normalized_label"], r["price"], r["seller"], r["quote"])
            ).lower()
            if kw not in haystack:
                continue
        table_rows.append(
            {
                "service": str(r["label"]),
                "label": str(r["label"]),
                "price": r["price"],
                "seller": r["seller"],
                "filename": str(r["filename"]),
                "source_id": str(r["source_id"]),
                "source_type": str(r["source_type"]),
                "doc_date": r["doc_date"],
                "locator": str(r["locator"]),
                "quote": str(r["quote"]),
            }
        )

    return {
        "workspace": clean_ws,
        "kind": kind,
        "keyword": keyword,
        "filters": {
            "source_types": st_list,
            "date_from": date_from,
            "date_to": date_to,
        },
        "docs_checked": docs_checked,
        "unread_docs": 0,
        "scope_isolated": True,
        "rows": table_rows,
    }


def _resolve_doc_row(
    conn: sqlite3.Connection,
    workspace: str,
    filename: str,
) -> sqlite3.Row | None:
    """Resolve a document within a single workspace by filename, source_id, or parsed_filename."""
    row = conn.execute(
        "SELECT * FROM doc_facts WHERE workspace = ? AND filename = ?",
        (workspace, filename),
    ).fetchone()
    if row is not None:
        return row
    row = conn.execute(
        "SELECT * FROM doc_facts WHERE workspace = ? AND source_id = ?",
        (workspace, filename),
    ).fetchone()
    if row is not None:
        return row
    # Also match parsed_filename or original_filename stored inside raw_json
    all_rows = conn.execute(
        "SELECT * FROM doc_facts WHERE workspace = ?",
        (workspace,),
    ).fetchall()
    stem = Path(filename).stem
    for cand in all_rows:
        try:
            raw = json.loads(cand["raw_json"])
        except json.JSONDecodeError:
            raw = {}
        if filename in (raw.get("parsed_filename"), raw.get("original_filename")) or cand["source_id"] == stem:
            return cand
    return None


def _load_parsed_md_for_doc(vault: ICMVault, workspace: str, doc_row: sqlite3.Row) -> str | None:
    """Load the full 02-parsed markdown from disk for a workspace document (confined to workspace)."""
    try:
        raw_meta = json.loads(doc_row["raw_json"])
    except json.JSONDecodeError:
        raw_meta = {}
    parsed_dir = vault.workspaces_dir / workspace / "02-parsed"
    candidates = [
        raw_meta.get("parsed_filename"),
        f"{doc_row['source_id']}.md",
        doc_row["filename"],
    ]
    for name in candidates:
        if not name or not isinstance(name, str):
            continue
        p = parsed_dir / Path(name).name
        if p.is_file() and not p.is_symlink():
            return p.read_text(encoding="utf-8", errors="replace")
    return None


def _find_line_matches_in_markdown(markdown: str, term: str) -> list[tuple[str, str]]:
    """Search parsed markdown lines for ``term`` (case-insensitive) returning ``(locator, quote)``."""
    _fm, body = _parse_frontmatter(markdown)
    # Build tolerant regex matching hyphen/space variants (e.g. "SIM-Swap" matches "SIM swap")
    norm_tokens = [re.escape(tok) for tok in re.split(r"[\s_-]+", term.strip()) if tok]
    if not norm_tokens:
        return []
    rx = re.compile(r"\b" + r"[\s_-]+".join(norm_tokens) + r"\b", re.IGNORECASE)

    current_page: int | None = None
    current_section: str | None = None
    hits: list[tuple[str, str]] = []
    for raw_line in body.splitlines():
        s = raw_line.strip()
        pm = _PAGE_MARKER_RE.search(s)
        if pm:
            current_page = int(pm.group(1))
            continue
        hm = _HEADING_RE.match(s)
        if hm:
            current_section = hm.group(2).strip()
            continue
        if not s:
            continue
        if rx.search(s):
            tsm = _TIMESTAMP_INLINE_RE.search(s)
            if tsm:
                loc = tsm.group(1)
            elif current_page is not None:
                loc = f"p. {current_page}"
            elif current_section:
                loc = f"sec: {current_section}"
            else:
                loc = "full text"
            hits.append((loc, s[:300]))
            if len(hits) >= 5:
                break
    return hits


def cross_reference(
    vault: ICMVault,
    source_workspace: str,
    source_filename: str,
    target_workspace: str,
    *,
    target_source_types: list[str] | str | None = None,
    query_terms: list[str] | None = None,
) -> dict[str, Any]:
    """Cross-reference techniques/entities/domains from Source A across explicit Target Scope B (solves Q3 & Q5)."""
    src_ws = validate_slug(source_workspace)
    tgt_ws = validate_slug(target_workspace)
    explicit_cross_scope = src_ws != tgt_ws
    st_list = _normalize_source_types(target_source_types)

    conn = _open_facts_db(vault)
    try:
        src_doc = _resolve_doc_row(conn, src_ws, source_filename)
        if src_doc is None:
            raise AnalystEngineError(
                f"source document '{source_filename}' not found in workspace '{src_ws}'"
            )
        resolved_src_fn = str(src_doc["filename"])

        # Build terms to check
        terms_to_check: list[tuple[str, str, str]] = []  # (label, normalized, kind)
        not_in_source: set[str] = set()  # words the caller asked for that the source itself does not hold
        seen_norms: set[str] = set()
        if query_terms is not None:
            src_norms = {
                str(row["normalized_label"])
                for row in conn.execute(
                    "SELECT normalized_label FROM fact_items WHERE workspace = ? AND filename = ?",
                    (src_ws, resolved_src_fn),
                )
            }
            src_md = _load_parsed_md_for_doc(vault, src_ws, src_doc) or ""
            for qt in query_terms:
                clean_q = str(qt or "").strip()
                if not clean_q:
                    continue
                canon, norm = _canonicalize_technique(clean_q)
                # Keep caller's exact display term if not in canonical catalog
                display = canon if norm in {t[1] for t in _CANONICAL_TECHNIQUES} else clean_q
                if norm not in seen_norms:
                    seen_norms.add(norm)
                    terms_to_check.append((display, norm, "query_term"))
                    if norm not in src_norms and not any(
                        _find_line_matches_in_markdown(src_md, word) for word in {display, clean_q}
                    ):
                        not_in_source.add(norm)
        else:
            src_items = conn.execute(
                """
                SELECT kind, label, normalized_label
                FROM fact_items
                WHERE workspace = ? AND filename = ? AND kind IN ('technique', 'entity', 'domain')
                ORDER BY id ASC
                """,
                (src_ws, resolved_src_fn),
            ).fetchall()
            for it in src_items:
                norm = str(it["normalized_label"])
                if norm not in seen_norms:
                    seen_norms.add(norm)
                    terms_to_check.append((str(it["label"]), norm, str(it["kind"])))

        # Fetch ALL target documents in target_workspace (filtered by target_source_types)
        where_sql, params = _build_doc_filter_clause([tgt_ws], st_list, None, None, alias="d")
        target_docs = conn.execute(
            f"SELECT * FROM doc_facts d WHERE {where_sql} ORDER BY d.filename ASC",
            params,
        ).fetchall()

        # Exclude Source A itself if searching within the same workspace
        if not explicit_cross_scope:
            target_docs = [d for d in target_docs if str(d["filename"]) != resolved_src_fn]

        target_doc_map = {str(d["filename"]): d for d in target_docs}
        target_filenames = list(target_doc_map.keys())
        target_docs_checked = len(target_filenames)

        target_items_by_file: dict[str, list[sqlite3.Row]] = {fn: [] for fn in target_filenames}
        if target_filenames:
            placeholders = ", ".join("?" for _ in target_filenames)
            t_items = conn.execute(
                f"""
                SELECT * FROM fact_items
                WHERE workspace = ? AND filename IN ({placeholders})
                ORDER BY id ASC
                """,
                [tgt_ws, *target_filenames],
            ).fetchall()
            for ti in t_items:
                target_items_by_file[str(ti["filename"])].append(ti)

        # Load parsed markdown for full-text fallback sweep on each target doc
        target_md_by_file: dict[str, str] = {}
        for fn, drow in target_doc_map.items():
            md = _load_parsed_md_for_doc(vault, tgt_ws, drow)
            if md:
                target_md_by_file[fn] = md
    finally:
        _close_facts_db(conn)

    matches: list[dict[str, Any]] = []
    gaps: list[dict[str, Any]] = []

    for term_label, term_norm, term_kind in terms_to_check:
        term_low = term_label.lower()
        term_spaced = term_norm.replace("-", " ")
        evidence: list[dict[str, Any]] = []
        matching_docs: set[str] = set()
        seen_ev: set[tuple[str, str, str]] = set()

        for fn in target_filenames:
            drow = target_doc_map[fn]
            # 1. Structured fact_items match
            for ti in target_items_by_file[fn]:
                ti_norm = str(ti["normalized_label"])
                ti_label_low = str(ti["label"]).lower()
                ti_quote_low = str(ti["quote"]).lower()
                if (
                    ti_norm == term_norm
                    or term_low in ti_label_low
                    or (len(term_spaced) >= 4 and term_spaced in ti_quote_low)
                    or (len(term_low) >= 4 and term_low in ti_quote_low)
                ):
                    ev_key = (fn, str(ti["locator"]), str(ti["quote"])[:80])
                    if ev_key not in seen_ev:
                        seen_ev.add(ev_key)
                        matching_docs.add(fn)
                        evidence.append(
                            {
                                "workspace": tgt_ws,
                                "filename": fn,
                                "source_id": str(drow["source_id"]),
                                "source_type": str(drow["source_type"]),
                                "doc_date": drow["doc_date"],
                                "locator": str(ti["locator"]),
                                "quote": str(ti["quote"]),
                            }
                        )

            # 2. Full parsed markdown sweep if not yet matched in this target doc
            if fn not in matching_docs and fn in target_md_by_file:
                for loc, quote in _find_line_matches_in_markdown(target_md_by_file[fn], term_label):
                    ev_key = (fn, loc, quote[:80])
                    if ev_key not in seen_ev:
                        seen_ev.add(ev_key)
                        matching_docs.add(fn)
                        evidence.append(
                            {
                                "workspace": tgt_ws,
                                "filename": fn,
                                "source_id": str(drow["source_id"]),
                                "source_type": str(drow["source_type"]),
                                "doc_date": drow["doc_date"],
                                "locator": loc,
                                "quote": quote,
                            }
                        )

        if evidence:
            matches.append(
                {
                    "term": term_label,
                    "normalized_term": term_norm,
                    "kind": term_kind,
                    "in_source": term_norm not in not_in_source,
                    "status": "observed",
                    "doc_count": len(matching_docs),
                    "match_count": len(evidence),
                    "matching_docs": sorted(matching_docs),
                    "evidence": evidence,
                }
            )
        else:
            gaps.append(
                {
                    "term": term_label,
                    "normalized_term": term_norm,
                    "kind": term_kind,
                    "in_source": term_norm not in not_in_source,
                    "status": "not_observed",
                    "reason": (
                        f"No mention of '{term_label}' observed across {target_docs_checked} "
                        f"checked document(s) in workspace '{tgt_ws}'."
                    ),
                }
            )

    return {
        "source_workspace": src_ws,
        "source_filename": resolved_src_fn,
        "target_workspace": tgt_ws,
        "target_source_types": st_list,
        "explicit_cross_scope": explicit_cross_scope,
        "scope_isolated": True,
        "target_docs_checked": target_docs_checked,
        "unread_target_docs": 0,
        "matches": matches,
        "gaps": gaps,
    }


def breakdown_source(
    vault: ICMVault,
    workspace: str,
    filename: str,
) -> dict[str, Any]:
    """Load full 02-parsed/ document and return domains/IOCs, ordered steps, control failures, quotes (solves Q4)."""
    clean_ws = validate_slug(workspace)
    conn = _open_facts_db(vault)
    try:
        doc_row = _resolve_doc_row(conn, clean_ws, filename)
        if doc_row is None:
            # Try loading directly from 02-parsed/ if present on disk and auto-index
            parsed_dir = vault.workspaces_dir / clean_ws / "02-parsed"
            cand = parsed_dir / Path(filename).name
            if not cand.is_file():
                cand = parsed_dir / f"{Path(filename).stem}.md"
            if cand.is_file() and not cand.is_symlink():
                md_text = cand.read_text(encoding="utf-8", errors="replace")
                _close_facts_db(conn)
                extract_and_index_document(vault, clean_ws, filename, md_text)
                conn = _open_facts_db(vault)
                doc_row = _resolve_doc_row(conn, clean_ws, filename)
        if doc_row is None:
            raise AnalystEngineError(f"document '{filename}' not found in workspace '{clean_ws}'")

        resolved_fn = str(doc_row["filename"])
        full_md = _load_parsed_md_for_doc(vault, clean_ws, doc_row)
        rows = conn.execute(
            """
            SELECT kind, label, normalized_label, price, seller, locator, quote
            FROM fact_items
            WHERE workspace = ? AND filename = ?
            ORDER BY id ASC
            """,
            (clean_ws, resolved_fn),
        ).fetchall()
    finally:
        _close_facts_db(conn)

    # If full parsed markdown exists on disk, ensure we have full deterministic extraction even if DB was partial
    if full_md and not rows:
        _rec, det_items = _extract_deterministic_facts(filename=resolved_fn, parsed_md=full_md)
        fact_list = det_items
    else:
        fact_list = [dict(r) for r in rows]

    domains_and_indicators: list[dict[str, Any]] = []
    step_by_step_chain: list[dict[str, Any]] = []
    control_failures: list[dict[str, Any]] = []
    techniques: list[dict[str, Any]] = []
    entities: list[dict[str, Any]] = []
    offers: list[dict[str, Any]] = []
    quotes_with_locators: list[dict[str, Any]] = []
    seen_quotes: set[tuple[str, str]] = set()

    for it in fact_list:
        kind = str(it["kind"])
        loc = str(it["locator"])
        quote = str(it["quote"])
        label = str(it["label"])

        if kind == "domain":
            ind_kind = "ipv4" if _is_valid_ipv4(label) else "domain"
            domains_and_indicators.append(
                {"indicator": label, "kind": ind_kind, "locator": loc, "quote": quote}
            )
        elif kind == "step":
            step_by_step_chain.append(
                {
                    "step_number": len(step_by_step_chain) + 1,
                    "description": label,
                    "locator": loc,
                    "quote": quote,
                }
            )
        elif kind == "control_gap":
            control_failures.append(
                {"failure": label, "locator": loc, "quote": quote}
            )
        elif kind == "technique":
            techniques.append(
                {
                    "label": label,
                    "normalized_label": str(it["normalized_label"]),
                    "locator": loc,
                    "quote": quote,
                }
            )
        elif kind == "entity":
            entities.append({"label": label, "locator": loc, "quote": quote})
        elif kind == "offer":
            offers.append(
                {
                    "service": label,
                    "price": it.get("price"),
                    "seller": it.get("seller"),
                    "locator": loc,
                    "quote": quote,
                }
            )

        qkey = (loc, quote)
        if qkey not in seen_quotes and loc not in ("frontmatter", "metadata"):
            seen_quotes.add(qkey)
            quotes_with_locators.append(
                {"category": kind, "locator": loc, "quote": quote}
            )

    return {
        "workspace": clean_ws,
        "filename": resolved_fn,
        "source_id": str(doc_row["source_id"]),
        "source_type": str(doc_row["source_type"]),
        "doc_date": doc_row["doc_date"],
        "client_or_entity": doc_row["client_or_entity"],
        "summary": str(doc_row["summary"] or ""),
        "full_document_loaded": full_md is not None,
        "domains_and_indicators": domains_and_indicators,
        "step_by_step_chain": step_by_step_chain,
        "control_failures": control_failures,
        "techniques": techniques,
        "entities": entities,
        "offers": offers,
        "quotes_with_locators": quotes_with_locators,
        "scope_isolated": True,
    }
