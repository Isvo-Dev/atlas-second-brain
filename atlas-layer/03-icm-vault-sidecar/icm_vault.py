"""RinDig ICM 5-Layer On-Disk Vault for Atlas Sidecar.

Pure Python 3.11+ standard library, cross-platform (Windows, macOS Apple Silicon,
Linux), strict path confinement, symlink rejection, atomic writes, and SHA-256
deduplication per isolated workspace.

Vault directory layout (under configurable ``vault_root``, default ``.local/atlas-vault``):
  - ``INDEX.md``                               (Layer 0: Vault entrypoint & global privacy/citation rules)
  - ``_map.md``                                (Layer 1: Auto-maintained workspace routing map)
  - ``00-inbox/``                              (Layer 4 intake staging)
  - ``workspaces/<slug>/``
      - ``CONTEXT.md``                         (Layer 2: Workspace contract, isolated_scope, cloud_mcp_allowed)
      - ``references/``                        (Layer 3: Static reference rules & pinned guides)
      - ``01-originals/``                      (Layer 4a: Byte-exact originals + ``_manifest.json`` SHA-256 dedup)
      - ``02-parsed/``                         (Layer 4b: Parsed Markdown with ``<!-- page: N -->`` / ``[visual 6.0s]``)
      - ``03-notes/``                          (Layer 4c: Cited notes with ``ai_draft`` / ``user_edited`` / ``user`` provenance)
"""

from __future__ import annotations

import contextlib
from datetime import datetime, timezone
import errno
import functools
import hashlib
import json
import mimetypes
import os
from pathlib import Path
import re
import secrets
import shutil
import tempfile
import threading
import time
from typing import Any, Callable, Iterator


class ICMVaultError(Exception):
    """Metadata-only vault error safe to surface in logs and API responses."""


DEFAULT_VAULT_REL = Path(".local") / "atlas-vault"
_SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,62}$")
_SAFE_FILENAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._ -]{0,180}$")
_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$")
_RESERVED_NAMES: frozenset[str] = frozenset(
    {"CON", "PRN", "AUX", "NUL"}
    | {f"{prefix}{n}" for prefix in ("COM", "LPT") for n in range(1, 10)}
)
VALID_PROVENANCES: frozenset[str] = frozenset({"ai_draft", "user_edited", "user"})
MANIFEST_FILENAME = "_manifest.json"
# The note that is being saved. It is only there during a save, or after a stop in the middle of one.
_SAVING_FILENAME = ".saving.json"
_DISK_FULL = "the disk is full, so nothing was saved. Make room and try again"

# The service answers several requests at once, and a list is read, changed and written
# again. One change at a time, or the last one to write would drop the others' entries.
_VAULT_LOCK = threading.RLock()


def _one_at_a_time(method: Callable[..., Any]) -> Callable[..., Any]:
    @functools.wraps(method)
    def locked(*args: Any, **kwargs: Any) -> Any:
        with _VAULT_LOCK:
            return method(*args, **kwargs)

    return locked


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _sha256_file(path: Path) -> tuple[str, int]:
    h = hashlib.sha256()
    total = 0
    with path.open("rb") as fh:
        while chunk := fh.read(1024 * 1024):
            h.update(chunk)
            total += len(chunk)
    return h.hexdigest(), total


def validate_slug(slug: object) -> str:
    """Validate an ICM workspace slug (lowercase alphanumeric, hyphen, underscore)."""
    if not isinstance(slug, str) or not slug.strip():
        raise ICMVaultError("workspace slug must be a non-empty string")
    clean = slug.strip().lower()
    if not _SLUG_RE.fullmatch(clean):
        raise ICMVaultError(
            "workspace slug must match ^[a-z0-9][a-z0-9_-]{0,62}$"
        )
    if clean.upper() in _RESERVED_NAMES:
        raise ICMVaultError("workspace slug uses a reserved OS filename")
    return clean


def sanitize_filename(filename: object) -> str:
    """Normalize and validate a single filename component (no path traversal)."""
    if not isinstance(filename, str) or not filename.strip():
        raise ICMVaultError("filename must be a non-empty string")
    if "\x00" in filename:
        raise ICMVaultError("filename contains null byte")
    # Extract basename only to prevent traversal via client-supplied paths.
    base = filename.replace("\\", "/").split("/")[-1].strip()
    if not base or base in (".", ".."):
        raise ICMVaultError("filename is invalid")
    # Replace unsafe characters while keeping readable extensions.
    stem, ext = os.path.splitext(base)
    clean_stem = re.sub(r"[^A-Za-z0-9._-]+", "_", stem).strip("._-")
    clean_ext = re.sub(r"[^A-Za-z0-9.]+", "", ext).lower()
    if not clean_stem:
        clean_stem = "file"
    if len(clean_stem) > 120:
        clean_stem = clean_stem[:120].rstrip("._-") or "file"
    result = f"{clean_stem}{clean_ext}"
    if result.split(".", 1)[0].upper() in _RESERVED_NAMES:
        result = f"f_{result}"
    if result.endswith(".") or not result:
        raise ICMVaultError("filename is invalid after sanitization")
    return result


def validate_safe_component(value: object, label: str = "component") -> str:
    """Strictly validate an existing filename or identifier component."""
    if not isinstance(value, str) or not value.strip():
        raise ICMVaultError(f"{label} must be a non-empty string")
    text = value.strip()
    if (
        "\x00" in text
        or "/" in text
        or "\\" in text
        or ":" in text
        or text in (".", "..")
        or text.endswith(".")
        or not _SAFE_FILENAME_RE.fullmatch(text)
        or text.split(".", 1)[0].upper() in _RESERVED_NAMES
    ):
        raise ICMVaultError(f"{label} contains an unsafe path component")
    return text


def validate_source_id(source_id: object) -> str:
    if not isinstance(source_id, str) or not source_id.strip():
        raise ICMVaultError("source_id must be a non-empty string")
    text = source_id.strip()
    if not _SAFE_ID_RE.fullmatch(text) or text.split(".", 1)[0].upper() in _RESERVED_NAMES:
        raise ICMVaultError("source_id contains invalid characters")
    return text


def _reject_symlink_chain(candidate: Path, stop_at: Path) -> None:
    current = candidate
    while True:
        try:
            is_link = current.is_symlink()
        except OSError:
            raise ICMVaultError("path could not be inspected safely") from None
        if is_link:
            raise ICMVaultError("symlinked path is not permitted inside ICM vault")
        if current == stop_at:
            break
        try:
            if current.exists() and current.resolve(strict=True) == stop_at:
                break
        except (OSError, RuntimeError):
            pass
        parent = current.parent
        if parent == current:
            break
        current = parent


def _confine_path(candidate: Path, root: Path) -> Path:
    _reject_symlink_chain(candidate, root)
    resolved = candidate.resolve(strict=False)
    try:
        resolved.relative_to(root)
    except ValueError:
        raise ICMVaultError("path escapes vault root confinement") from None
    return resolved


def _when_free(action: Callable[[], Any], name: str) -> Any:
    """Windows refuses a file for a moment while another program, such as a virus scanner, holds it."""
    for attempt in range(20):
        try:
            return action()
        except PermissionError:
            if attempt < 19:
                time.sleep(min(0.03 * (attempt + 1), 0.25))
    raise ICMVaultError(f"'{name}' is in use by another program, so nothing was changed. Try again in a moment")


def _atomic_write_bytes(target: Path, data: bytes) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".tmp_", dir=str(target.parent))
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        _when_free(lambda: os.replace(tmp_path, target), target.name)
    except Exception as exc:
        tmp_path.unlink(missing_ok=True)
        if isinstance(exc, OSError) and exc.errno == errno.ENOSPC:
            raise ICMVaultError(_DISK_FULL) from None
        raise


@contextlib.contextmanager
def _undone_if_it_fails(target: Path) -> Iterator[None]:
    """Puts ``target`` back as it was, or takes it away, when a later step fails."""
    before: Path | None = None
    was = None
    try:
        if target.exists():
            fd, name = tempfile.mkstemp(prefix=".tmp_", dir=str(target.parent))
            os.close(fd)
            before = Path(name)
            _when_free(lambda: shutil.copyfile(target, before), target.name)
            was = target.stat().st_mtime_ns
        try:
            yield
        except Exception:
            if before is None:
                _when_free(lambda: target.unlink(missing_ok=True), target.name)
            elif target.stat().st_mtime_ns != was:
                # Only a new name, so this also works on a full disk.
                _when_free(lambda: os.replace(before, target), target.name)
            raise
    finally:
        if before is not None:
            with contextlib.suppress(OSError):
                before.unlink(missing_ok=True)


def _atomic_write_text(target: Path, text: str) -> None:
    _atomic_write_bytes(target, text.encode("utf-8"))


def _yaml_quote(value: str) -> str:
    return json.dumps(value, ensure_ascii=False)


def _parse_frontmatter(markdown: str) -> tuple[dict[str, Any], str]:
    """Minimal pure-stdlib YAML frontmatter parser for ICM Markdown files."""
    if not markdown.startswith("---\n") and not markdown.startswith("---\r\n"):
        return {}, markdown
    lines = markdown.splitlines()
    end_idx = None
    for idx in range(1, len(lines)):
        if lines[idx].strip() == "---":
            end_idx = idx
            break
    if end_idx is None:
        return {}, markdown

    meta: dict[str, Any] = {}
    fm_lines = lines[1:end_idx]
    i = 0
    while i < len(fm_lines):
        raw = fm_lines[i]
        stripped = raw.strip()
        if not stripped or stripped.startswith("#"):
            i += 1
            continue
        if ":" not in raw:
            i += 1
            continue
        key, rest = raw.split(":", 1)
        key = key.strip()
        val_str = rest.strip()
        if val_str == "":
            # Possibly a YAML list on subsequent lines.
            items: list[Any] = []
            j = i + 1
            while j < len(fm_lines):
                sub = fm_lines[j]
                if sub.startswith("  - ") or sub.startswith("- "):
                    item_text = sub.split("- ", 1)[1].strip()
                    items.append(_parse_scalar(item_text))
                    j += 1
                elif sub.strip() == "":
                    j += 1
                else:
                    break
            meta[key] = items
            i = j
            continue
        meta[key] = _parse_scalar(val_str)
        i += 1

    body = "\n".join(lines[end_idx + 1 :]).lstrip("\n")
    return meta, body


def _parse_scalar(val_str: str) -> Any:
    low = val_str.lower()
    if low == "true":
        return True
    if low == "false":
        return False
    if low in ("null", "none", "~"):
        return None
    if val_str.startswith("[") or val_str.startswith("{") or val_str.startswith('"'):
        try:
            return json.loads(val_str)
        except json.JSONDecodeError:
            pass
    if val_str.startswith("'") and val_str.endswith("'") and len(val_str) >= 2:
        return val_str[1:-1]
    if re.fullmatch(r"-?\d+", val_str):
        return int(val_str)
    if re.fullmatch(r"-?\d+\.\d+", val_str):
        return float(val_str)
    return val_str


def _render_index_md() -> str:
    return (
        "---\n"
        'layer: "Layer 0 (Vault Entrypoint)"\n'
        'architecture: "RinDig ICM 5-Layer Vault"\n'
        "local_first: true\n"
        "default_isolated_scope: true\n"
        "default_cloud_mcp_allowed: false\n"
        "---\n\n"
        "# Atlas ICM Vault (`INDEX.md`)\n\n"
        "## Global Privacy & Scope Rules\n"
        "1. **Local-first by default**: Private originals, parsed Markdown, and cited notes stay on disk inside this vault.\n"
        "2. **Strict workspace isolation**: Retrieval and context packing MUST filter to a single workspace (`workspaces/<slug>/`) **before** excerpts reach any model.\n"
        "3. **Cloud MCP opt-in gate**: Every workspace starts with `cloud_mcp_allowed: false`. External/cloud MCP tools may only read a workspace when explicitly toggled to `true` in that workspace's `CONTEXT.md`.\n"
        "4. **Verifiable citations**: Every claim must trace to a stable `source_id`, byte-exact SHA-256 original in `01-originals/`, and explicit physical page (`<!-- page: N -->`) or media timestamp (`[visual 6.0s]`).\n"
        "5. **Silent-clip honesty (MEDIA-04)**: Never fabricate transcripts for audio-less videos.\n\n"
        "## Vault Layers\n"
        "- **Layer 0** (`INDEX.md`): Global entrypoint & privacy/citation contract (this file).\n"
        "- **Layer 1** (`_map.md`): Auto-maintained workspace routing map with scope and `cloud_mcp_allowed` flags.\n"
        "- **Layer 2** (`workspaces/<slug>/CONTEXT.md`): Per-workspace contract, scope flags, description, and pinned references.\n"
        "- **Layer 3** (`workspaces/<slug>/references/`): Static domain reference rules.\n"
        "- **Layer 4** (`00-inbox/`, `01-originals/`, `02-parsed/`, `03-notes/`): Intake staging, SHA-256-deduped byte-exact originals, parsed Markdown with locators, and editable cited notes.\n"
    )


def _render_workspace_context_md(ctx: dict[str, Any]) -> str:
    pinned = ctx.get("pinned_references") or []
    lines = [
        "---",
        f'workspace: {_yaml_quote(ctx["workspace"])}',
        f'isolated_scope: {"true" if ctx.get("isolated_scope", True) else "false"}',
        f'cloud_mcp_allowed: {"true" if ctx.get("cloud_mcp_allowed", False) else "false"}',
        f'description: {_yaml_quote(str(ctx.get("description", "")))}',
        f'pinned_references: {json.dumps(list(pinned), ensure_ascii=False)}',
        f'created_at: {_yaml_quote(str(ctx.get("created_at", _utc_now())))}',
        f'updated_at: {_yaml_quote(str(ctx.get("updated_at", _utc_now())))}',
        "---",
        "",
        f'# Workspace Context: `{ctx["workspace"]}`',
        "",
        "## Scope & Privacy Contract",
        f'- **Isolated Scope**: `{"true" if ctx.get("isolated_scope", True) else "false"}`',
        f'- **Cloud MCP Allowed**: `{"true" if ctx.get("cloud_mcp_allowed", False) else "false"}`',
        "",
        "## Description",
        str(ctx.get("description") or "(No workspace description provided yet.)"),
        "",
        "## Pinned References (Layer 3)",
    ]
    if pinned:
        for ref in pinned:
            lines.append(f"- `{ref}`")
    else:
        lines.append("- *(none)*")
    extra_notes = str(ctx.get("extra_notes") or "").strip()
    if extra_notes:
        lines.extend(["", "## Workspace Notes", extra_notes])
    lines.append("")
    return "\n".join(lines)


class ICMVault:
    """Manages a RinDig 5-layer ICM on-disk vault under ``vault_root``."""

    def __init__(self, vault_root: Path | str | None = None) -> None:
        if vault_root is None:
            raw = Path.cwd() / DEFAULT_VAULT_REL
        else:
            raw = Path(vault_root)
        if "\x00" in str(raw):
            raise ICMVaultError("vault_root contains null byte")
        raw.mkdir(parents=True, exist_ok=True)
        if raw.is_symlink():
            raise ICMVaultError("vault_root must not be a symlink")
        self.vault_root: Path = raw.resolve(strict=True)
        self.inbox_dir: Path = self.vault_root / "00-inbox"
        self.workspaces_dir: Path = self.vault_root / "workspaces"
        self.index_path: Path = self.vault_root / "INDEX.md"
        self.map_path: Path = self.vault_root / "_map.md"
        self.init_vault()

    def init_vault(self) -> None:
        self.inbox_dir.mkdir(parents=True, exist_ok=True)
        self.workspaces_dir.mkdir(parents=True, exist_ok=True)
        if not self.index_path.exists():
            _atomic_write_text(self.index_path, _render_index_md())
        for saving in self.workspaces_dir.glob(f"*/03-notes/{_SAVING_FILENAME}"):
            try:
                self._finish_note(saving.parent.parent.name)
            except (ICMVaultError, OSError):
                continue  # it stays for the next start, or for the next note there
        for saving in self.workspaces_dir.glob(f"*/01-originals/{_SAVING_FILENAME}"):
            with contextlib.suppress(ICMVaultError, OSError):
                self._finish_source(saving.parent.parent.name)
        # What a stop left half written. Nothing reads it. A younger one can belong to a save that runs now.
        for place in ("", "*/", "*/*/"):
            for unfinished in self.workspaces_dir.glob(f"{place}.tmp_*"):
                with contextlib.suppress(OSError):
                    if time.time() - unfinished.stat().st_mtime > 60:
                        unfinished.unlink()
        if not self.map_path.exists():
            self.refresh_map()

    def _workspace_dir(self, slug: str, *, must_exist: bool = False) -> Path:
        clean = validate_slug(slug)
        ws_dir = _confine_path(self.workspaces_dir / clean, self.vault_root)
        if must_exist and not ws_dir.is_dir():
            raise ICMVaultError(f"workspace '{clean}' does not exist")
        return ws_dir

    def _originals_manifest_path(self, slug: str) -> Path:
        ws_dir = self._workspace_dir(slug, must_exist=True)
        return _confine_path(ws_dir / "01-originals" / MANIFEST_FILENAME, self.vault_root)

    def _notes_manifest_path(self, slug: str) -> Path:
        ws_dir = self._workspace_dir(slug, must_exist=True)
        return _confine_path(ws_dir / "03-notes" / MANIFEST_FILENAME, self.vault_root)

    @_one_at_a_time
    def _load_manifest(self, path: Path, default_key: str) -> dict[str, Any]:
        if not path.exists():
            return {"schema_version": 1, "updated_at": _utc_now(), default_key: []}
        try:
            text = _when_free(lambda: path.read_text(encoding="utf-8"), f"the list of {default_key}")
            data = json.loads(text)
        except OSError:
            raise ICMVaultError(f"the list of {default_key} of this workspace could not be read") from None
        except ValueError:
            data = None
        if not isinstance(data, dict) or not isinstance(data.get(default_key), list):
            raise ICMVaultError(f"the list of {default_key} of this workspace is damaged. Nothing was changed")
        return data

    def _overview(self) -> None:
        """Writes the map again after a change. The change is saved already, so this cannot make it fail."""
        with contextlib.suppress(ICMVaultError, OSError):
            self.refresh_map()

    def _save_manifest(self, path: Path, data: dict[str, Any]) -> None:
        data["updated_at"] = _utc_now()
        _atomic_write_text(path, json.dumps(data, indent=2, ensure_ascii=False, sort_keys=True) + "\n")

    # ------------------------------------------------------------------
    # Layer 1 & 2: Workspaces, CONTEXT.md, _map.md
    # ------------------------------------------------------------------

    @_one_at_a_time
    def create_workspace(
        self,
        slug: str,
        *,
        description: str = "",
        cloud_mcp_allowed: bool = False,
        pinned_references: list[str] | None = None,
        isolated_scope: bool = True,
    ) -> dict[str, Any]:
        clean = validate_slug(slug)
        if not isinstance(cloud_mcp_allowed, bool):
            raise ICMVaultError("cloud_mcp_allowed must be a boolean")
        if not isinstance(isolated_scope, bool):
            raise ICMVaultError("isolated_scope must be a boolean")

        ws_dir = self._workspace_dir(clean, must_exist=False)
        for sub in ("references", "01-originals", "02-parsed", "03-notes"):
            (ws_dir / sub).mkdir(parents=True, exist_ok=True)

        orig_manifest = ws_dir / "01-originals" / MANIFEST_FILENAME
        if not orig_manifest.exists():
            self._save_manifest(orig_manifest, {"schema_version": 1, "workspace": clean, "sources": []})

        notes_manifest = ws_dir / "03-notes" / MANIFEST_FILENAME
        if not notes_manifest.exists():
            self._save_manifest(notes_manifest, {"schema_version": 1, "workspace": clean, "notes": []})

        context_path = ws_dir / "CONTEXT.md"
        if context_path.exists():
            ctx = self.get_workspace_context(clean)
            self.refresh_map()
            return ctx

        now = _utc_now()
        clean_refs = [str(r).strip() for r in (pinned_references or []) if str(r).strip()]
        ctx = {
            "workspace": clean,
            "isolated_scope": isolated_scope,
            "cloud_mcp_allowed": cloud_mcp_allowed,
            "description": str(description or "").strip(),
            "pinned_references": clean_refs,
            "created_at": now,
            "updated_at": now,
        }
        _atomic_write_text(context_path, _render_workspace_context_md(ctx))
        self._overview()
        return self.get_workspace_context(clean)

    @_one_at_a_time
    def get_workspace_context(self, slug: str) -> dict[str, Any]:
        clean = validate_slug(slug)
        ws_dir = self._workspace_dir(clean, must_exist=True)
        context_path = _confine_path(ws_dir / "CONTEXT.md", self.vault_root)
        if not context_path.is_file():
            raise ICMVaultError(f"workspace '{clean}' is missing CONTEXT.md")

        raw_md = context_path.read_text(encoding="utf-8")
        meta, _body = _parse_frontmatter(raw_md)
        orig_data = self._load_manifest(ws_dir / "01-originals" / MANIFEST_FILENAME, "sources")
        notes_data = self._load_manifest(ws_dir / "03-notes" / MANIFEST_FILENAME, "notes")
        parsed_dir = ws_dir / "02-parsed"
        parsed_files = (
            [p for p in parsed_dir.glob("*.md") if p.is_file() and not p.is_symlink()]
            if parsed_dir.is_dir()
            else []
        )
        refs_dir = ws_dir / "references"
        ref_files = (
            [
                p.name
                for p in sorted(refs_dir.iterdir())
                if p.is_file() and not p.is_symlink() and not p.name.startswith(".")
            ]
            if refs_dir.is_dir()
            else []
        )

        pinned = meta.get("pinned_references")
        if not isinstance(pinned, list):
            pinned = []

        return {
            "workspace": clean,
            "isolated_scope": bool(meta.get("isolated_scope", True)),
            "cloud_mcp_allowed": bool(meta.get("cloud_mcp_allowed", False)),
            "description": str(meta.get("description") or ""),
            "pinned_references": [str(x) for x in pinned],
            "created_at": str(meta.get("created_at") or ""),
            "updated_at": str(meta.get("updated_at") or ""),
            "originals_count": len(orig_data["sources"]),
            "parsed_count": len(parsed_files),
            "notes_count": len(notes_data["notes"]),
            "references": ref_files,
            "context_path": str(context_path.relative_to(self.vault_root)).replace("\\", "/"),
            "raw_markdown": raw_md,
        }

    @_one_at_a_time
    def update_workspace_context(
        self,
        slug: str,
        *,
        description: str | None = None,
        cloud_mcp_allowed: bool | None = None,
        pinned_references: list[str] | None = None,
        isolated_scope: bool | None = None,
        extra_notes: str | None = None,
    ) -> dict[str, Any]:
        clean = validate_slug(slug)
        current = self.get_workspace_context(clean)
        if cloud_mcp_allowed is not None and not isinstance(cloud_mcp_allowed, bool):
            raise ICMVaultError("cloud_mcp_allowed must be a boolean")
        if isolated_scope is not None and not isinstance(isolated_scope, bool):
            raise ICMVaultError("isolated_scope must be a boolean")

        updated = {
            "workspace": clean,
            "isolated_scope": current["isolated_scope"] if isolated_scope is None else isolated_scope,
            "cloud_mcp_allowed": (
                current["cloud_mcp_allowed"] if cloud_mcp_allowed is None else cloud_mcp_allowed
            ),
            "description": current["description"] if description is None else str(description).strip(),
            "pinned_references": (
                current["pinned_references"]
                if pinned_references is None
                else [str(x).strip() for x in pinned_references if str(x).strip()]
            ),
            "created_at": current["created_at"] or _utc_now(),
            "updated_at": _utc_now(),
            "extra_notes": extra_notes,
        }
        ws_dir = self._workspace_dir(clean, must_exist=True)
        context_path = _confine_path(ws_dir / "CONTEXT.md", self.vault_root)
        _atomic_write_text(context_path, _render_workspace_context_md(updated))
        self._overview()
        return self.get_workspace_context(clean)

    def list_workspaces(self) -> list[dict[str, Any]]:
        if not self.workspaces_dir.is_dir():
            return []
        result: list[dict[str, Any]] = []
        for child in sorted(self.workspaces_dir.iterdir()):
            if not child.is_dir() or child.is_symlink():
                continue
            if (child / "CONTEXT.md").is_file():
                try:
                    ctx = self.get_workspace_context(child.name)
                    # Keep list lightweight by omitting full raw_markdown
                    summary = {k: v for k, v in ctx.items() if k != "raw_markdown"}
                    result.append(summary)
                except ICMVaultError:
                    continue
        return result

    @_one_at_a_time
    def refresh_map(self) -> str:
        """Auto-maintain Layer 1 ``_map.md`` routing table from all workspace CONTEXT.md files."""
        workspaces = self.list_workspaces()
        lines = [
            "---",
            'layer: "Layer 1 (Workspace Routing Map)"',
            "auto_maintained: true",
            f'updated_at: {_yaml_quote(_utc_now())}',
            f"workspace_count: {len(workspaces)}",
            "---",
            "",
            "# Atlas ICM Workspace Routing Map (`_map.md`)",
            "",
            "| Workspace | Isolated Scope | Cloud MCP Allowed | Originals | Parsed | Notes | Description |",
            "| :--- | :---: | :---: | ---: | ---: | ---: | :--- |",
        ]
        if not workspaces:
            lines.append("| *(no workspaces yet)* | — | — | 0 | 0 | 0 | Create a workspace via `POST /icm/workspaces` |")
        else:
            for ws in workspaces:
                iso = "true" if ws["isolated_scope"] else "false"
                cloud = "true" if ws["cloud_mcp_allowed"] else "false"
                desc = (ws.get("description") or "").replace("|", "\\|").replace("\n", " ")
                lines.append(
                    f"| `{ws['workspace']}` | `{iso}` | `{cloud}` | "
                    f"{ws['originals_count']} | {ws['parsed_count']} | {ws['notes_count']} | {desc} |"
                )
        lines.append("")
        md = "\n".join(lines)
        _atomic_write_text(self.map_path, md)
        return md

    def get_map(self) -> dict[str, Any]:
        md = self.refresh_map()
        return {
            "vault_root": str(self.vault_root),
            "map_path": "_map.md",
            "markdown": md,
            "workspaces": self.list_workspaces(),
        }

    # ------------------------------------------------------------------
    # Layer 3: Static Reference Rules
    # ------------------------------------------------------------------

    @_one_at_a_time
    def add_reference(
        self,
        slug: str,
        *,
        filename: str,
        content: str,
        pin: bool = True,
    ) -> dict[str, Any]:
        clean = validate_slug(slug)
        ws_dir = self._workspace_dir(clean, must_exist=True)
        safe_name = sanitize_filename(filename)
        if not safe_name.lower().endswith((".md", ".txt", ".json")):
            safe_name = f"{safe_name}.md"
        target = _confine_path(ws_dir / "references" / safe_name, self.vault_root)
        with _undone_if_it_fails(target):
            _atomic_write_text(target, content)
            if pin:
                ctx = self.get_workspace_context(clean)
                pinned = list(ctx["pinned_references"])
                rel = f"references/{safe_name}"
                if rel not in pinned:
                    pinned.append(rel)
                    self.update_workspace_context(clean, pinned_references=pinned)
        return {
            "workspace": clean,
            "filename": safe_name,
            "relative_path": f"workspaces/{clean}/references/{safe_name}",
            "pinned": pin,
        }

    # ------------------------------------------------------------------
    # Layer 4a: Originals with SHA-256 Deduplication
    # ------------------------------------------------------------------

    @_one_at_a_time
    def _finish_source(self, slug: str) -> None:
        """After a stop while a source was added: its file gets its entry in the list."""
        folder = _confine_path(self._workspace_dir(slug, must_exist=True) / "01-originals", self.vault_root)
        saving = _confine_path(folder / _SAVING_FILENAME, self.vault_root)
        if not saving.is_file():
            return
        manifest_path = self._originals_manifest_path(slug)
        manifest = self._load_manifest(manifest_path, "sources")
        try:
            entry = json.loads(_when_free(lambda: saving.read_text(encoding="utf-8"), "a source"))
            stored = _confine_path(folder / validate_safe_component(entry["stored_filename"], "filename"), self.vault_root)
            new = validate_source_id(entry["source_id"]) not in {s.get("source_id") for s in manifest["sources"]}
            whole = stored.is_file() and _sha256_file(stored)[0] == entry["sha256"]
        except (ICMVaultError, ValueError, KeyError, TypeError):
            os.replace(saving, folder / f".saving-unreadable-{secrets.token_hex(4)}.json")
            return
        if new and whole:
            manifest["sources"].append(entry)
            self._save_manifest(manifest_path, manifest)
        saving.unlink(missing_ok=True)

    @_one_at_a_time
    def store_original(
        self,
        slug: str,
        *,
        filename: str,
        content_bytes: bytes | None = None,
        source_path: Path | str | None = None,
        source_id: str | None = None,
        media_type: str | None = None,
        physical_pages: int | None = None,
        canonical_url: str | None = None,
    ) -> dict[str, Any]:
        clean = validate_slug(slug)
        if not self._workspace_dir(clean, must_exist=False).is_dir():
            self.create_workspace(clean)
        ws_dir = self._workspace_dir(clean, must_exist=True)
        originals_dir = _confine_path(ws_dir / "01-originals", self.vault_root)
        originals_dir.mkdir(parents=True, exist_ok=True)

        if content_bytes is None and source_path is None:
            raise ICMVaultError("either content_bytes or source_path must be provided")
        if content_bytes is not None and source_path is not None:
            raise ICMVaultError("provide either content_bytes or source_path, not both")

        safe_name = sanitize_filename(filename)
        if source_path is not None:
            src_p = Path(source_path)
            if src_p.is_symlink() or not src_p.is_file():
                raise ICMVaultError("source_path must be an existing regular non-symlink file")
            raw_bytes = src_p.read_bytes()
        else:
            if not isinstance(content_bytes, (bytes, bytearray)):
                raise ICMVaultError("content_bytes must be bytes")
            raw_bytes = bytes(content_bytes)

        digest = _sha256_bytes(raw_bytes)
        byte_size = len(raw_bytes)
        guessed_type, _ = mimetypes.guess_type(safe_name)
        resolved_media_type = media_type or guessed_type or "application/octet-stream"

        self._finish_source(clean)
        manifest_path = self._originals_manifest_path(clean)
        manifest = self._load_manifest(manifest_path, "sources")

        # SHA-256 deduplication check (and optional canonical_url match)
        for existing in manifest["sources"]:
            if existing.get("sha256") == digest:
                aliases = list(existing.get("aliases") or [])
                if safe_name != existing.get("original_filename") and safe_name not in aliases:
                    aliases.append(safe_name)
                    existing["aliases"] = aliases
                    self._save_manifest(manifest_path, manifest)
                stored_path = _confine_path(
                    originals_dir / existing["stored_filename"], self.vault_root
                )
                return {
                    "deduplicated": True,
                    "source": dict(existing),
                    "original_path": stored_path,
                    "original_url": f"/originals/{clean}/{existing['stored_filename']}",
                }

        # Pick unique stored_filename while keeping readable name
        stored_name = safe_name
        candidate = _confine_path(originals_dir / stored_name, self.vault_root)
        if candidate.exists():
            stem, ext = os.path.splitext(safe_name)
            stored_name = f"{stem}_{digest[:8]}{ext}"
            candidate = _confine_path(originals_dir / stored_name, self.vault_root)

        if source_id is not None:
            resolved_source_id = validate_source_id(source_id)
        else:
            prefix = re.sub(r"[^A-Z0-9]", "", clean.upper())[:8] or "WS"
            resolved_source_id = f"ATLAS-{prefix}-{digest[:12]}"

        # Ensure source_id uniqueness inside workspace
        existing_ids = {s.get("source_id") for s in manifest["sources"]}
        if resolved_source_id in existing_ids:
            resolved_source_id = f"{resolved_source_id}-{digest[:6]}"

        entry: dict[str, Any] = {
            "source_id": resolved_source_id,
            "workspace": clean,
            "sha256": digest,
            "byte_size": byte_size,
            "original_filename": safe_name,
            "stored_filename": stored_name,
            "relative_original_path": f"workspaces/{clean}/01-originals/{stored_name}",
            "media_type": resolved_media_type,
            "physical_pages": physical_pages,
            "canonical_url": canonical_url,
            "aliases": [],
            "parsed_filename": None,
            "parser_used": None,
            "locators": [],
            "state": "saved",
            "created_at": _utc_now(),
        }
        manifest["sources"].append(entry)
        saving = _confine_path(originals_dir / _SAVING_FILENAME, self.vault_root)
        try:
            with _undone_if_it_fails(candidate):
                _atomic_write_text(saving, json.dumps(entry, ensure_ascii=False))
                _atomic_write_bytes(candidate, raw_bytes)
                self._save_manifest(manifest_path, manifest)
        finally:
            with contextlib.suppress(OSError):
                saving.unlink(missing_ok=True)
        self._overview()
        return {
            "deduplicated": False,
            "source": dict(entry),
            "original_path": candidate.resolve(strict=True),
            "original_url": f"/originals/{clean}/{stored_name}",
        }

    @_one_at_a_time
    def discard_original(self, slug: str, source_id: str) -> bool:
        """Takes back a source that was just stored, when the steps after it failed. False when it is not there."""
        clean = validate_slug(slug)
        clean_id = validate_source_id(source_id)
        ws_dir = self._workspace_dir(clean, must_exist=True)
        manifest_path = self._originals_manifest_path(clean)
        manifest = self._load_manifest(manifest_path, "sources")
        entry = next((s for s in manifest["sources"] if s.get("source_id") == clean_id), None)
        if entry is None:
            return False
        manifest["sources"].remove(entry)
        self._save_manifest(manifest_path, manifest)
        for folder, name in (("01-originals", entry["stored_filename"]), ("02-parsed", f"{clean_id}.md")):
            _confine_path(ws_dir / folder / name, self.vault_root).unlink(missing_ok=True)
        self.refresh_map()
        return True

    def list_originals(self, slug: str) -> list[dict[str, Any]]:
        clean = validate_slug(slug)
        manifest = self._load_manifest(self._originals_manifest_path(clean), "sources")
        return [dict(item) for item in manifest["sources"]]

    def get_source(self, slug: str, source_id: str) -> dict[str, Any] | None:
        clean = validate_slug(slug)
        target_id = validate_source_id(source_id)
        for item in self.list_originals(clean):
            if item.get("source_id") == target_id:
                return item
        return None

    def get_original_path(self, slug: str, filename: str) -> Path:
        clean = validate_slug(slug)
        safe = validate_safe_component(filename, "filename")
        if safe == MANIFEST_FILENAME:
            raise ICMVaultError("internal manifest file cannot be served as an original")
        ws_dir = self._workspace_dir(clean, must_exist=True)
        originals_dir = _confine_path(ws_dir / "01-originals", self.vault_root)
        target = _confine_path(originals_dir / safe, self.vault_root)
        if not target.is_file():
            raise ICMVaultError("original file not found")
        return target.resolve(strict=True)

    # ------------------------------------------------------------------
    # Layer 4b: Parsed Markdown with explicit page/timestamp markers
    # ------------------------------------------------------------------

    @_one_at_a_time
    def save_parsed_markdown(
        self,
        slug: str,
        *,
        source_id: str,
        markdown: str,
        parser_used: str,
        parser_tier: int | str | None = None,
        fallback_used: bool = False,
        fallback_reason: str | None = None,
        page_count: int | None = None,
        locators: list[dict[str, Any]] | None = None,
        extra_frontmatter: dict[str, Any] | None = None,
        thumbnail_filename: str | None = None,
        thumbnail_url: str | None = None,
    ) -> dict[str, Any]:
        clean = validate_slug(slug)
        clean_id = validate_source_id(source_id)
        ws_dir = self._workspace_dir(clean, must_exist=True)
        manifest_path = self._originals_manifest_path(clean)
        manifest = self._load_manifest(manifest_path, "sources")

        source_entry = None
        for item in manifest["sources"]:
            if item.get("source_id") == clean_id:
                source_entry = item
                break
        if source_entry is None:
            raise ICMVaultError(f"source_id '{clean_id}' not found in workspace '{clean}'")

        parsed_name = f"{clean_id}.md"
        parsed_path = _confine_path(ws_dir / "02-parsed" / parsed_name, self.vault_root)

        orig_url = f"/originals/{clean}/{source_entry['stored_filename']}"
        fm_lines = [
            "---",
            f'source_id: {_yaml_quote(clean_id)}',
            f'workspace: {_yaml_quote(clean)}',
            f'sha256: {_yaml_quote(source_entry["sha256"])}',
            f'original_filename: {_yaml_quote(source_entry["original_filename"])}',
            f'original_url: {_yaml_quote(orig_url)}',
            f'parser_used: {_yaml_quote(str(parser_used))}',
            f'parser_tier: {json.dumps(parser_tier)}',
            f'fallback_used: {"true" if fallback_used else "false"}',
        ]
        if thumbnail_filename:
            fm_lines.append(f'thumbnail_filename: {_yaml_quote(str(thumbnail_filename))}')
        if thumbnail_url:
            fm_lines.append(f'thumbnail_url: {_yaml_quote(str(thumbnail_url))}')
        if fallback_reason:
            fm_lines.append(f'fallback_reason: {_yaml_quote(str(fallback_reason))}')
        if page_count is not None:
            fm_lines.append(f"page_count: {int(page_count)}")
        if extra_frontmatter:
            for k, v in sorted(extra_frontmatter.items()):
                if isinstance(v, bool):
                    fm_lines.append(f'{k}: {"true" if v else "false"}')
                elif isinstance(v, (int, float)):
                    fm_lines.append(f"{k}: {v}")
                elif v is None:
                    fm_lines.append(f"{k}: null")
                else:
                    fm_lines.append(f"{k}: {json.dumps(v, ensure_ascii=False)}")
        fm_lines.append(f'parsed_at: {_yaml_quote(_utc_now())}')
        fm_lines.append("---")

        full_md = "\n".join(fm_lines) + "\n\n" + markdown.lstrip("\n")
        if not full_md.endswith("\n"):
            full_md += "\n"
        source_entry["parsed_filename"] = parsed_name
        source_entry["relative_parsed_path"] = f"workspaces/{clean}/02-parsed/{parsed_name}"
        source_entry["parser_used"] = str(parser_used)
        source_entry["fallback_used"] = bool(fallback_used)
        if thumbnail_filename:
            source_entry["thumbnail_filename"] = str(thumbnail_filename)
        if thumbnail_url:
            source_entry["thumbnail_url"] = str(thumbnail_url)
        if page_count is not None:
            source_entry["physical_pages"] = int(page_count)
        if locators is not None:
            source_entry["locators"] = list(locators)
        source_entry["state"] = "searchable" if markdown.strip() else "saved"
        with _undone_if_it_fails(parsed_path):
            _atomic_write_text(parsed_path, full_md)
            self._save_manifest(manifest_path, manifest)
        self._overview()

        return {
            "source_id": clean_id,
            "workspace": clean,
            "parsed_filename": parsed_name,
            "relative_parsed_path": f"workspaces/{clean}/02-parsed/{parsed_name}",
            "parsed_path": parsed_path.resolve(strict=True),
            "markdown": full_md,
            "source": dict(source_entry),
        }

    def get_parsed_markdown(self, slug: str, source_id: str) -> str | None:
        clean = validate_slug(slug)
        clean_id = validate_source_id(source_id)
        ws_dir = self._workspace_dir(clean, must_exist=True)
        parsed_path = _confine_path(ws_dir / "02-parsed" / f"{clean_id}.md", self.vault_root)
        if not parsed_path.is_file():
            return None
        return parsed_path.read_text(encoding="utf-8")

    # ------------------------------------------------------------------
    # Layer 4c: Cited Notes with AI Draft / User Edited provenance
    # ------------------------------------------------------------------

    @_one_at_a_time
    def _finish_note(self, slug: str) -> None:
        """Writes the note in ``.saving.json``, if any, to its file and to the list.

        Every step can be done again, so a stop at any moment loses nothing.
        """
        notes_dir = _confine_path(self._workspace_dir(slug, must_exist=True) / "03-notes", self.vault_root)
        saving = _confine_path(notes_dir / _SAVING_FILENAME, self.vault_root)
        if not saving.is_file():
            return
        try:
            data = json.loads(saving.read_text(encoding="utf-8"))
            record, markdown = data["record"], data["markdown"]
            note_id = validate_source_id(record["note_id"])
        except (ICMVaultError, ValueError, KeyError, TypeError):
            # Not readable, for example after a fault of the disk. It must not stop later notes.
            os.replace(saving, notes_dir / f".saving-unreadable-{secrets.token_hex(4)}.json")
            return
        manifest_path = self._notes_manifest_path(slug)
        manifest = self._load_manifest(manifest_path, "notes")
        _atomic_write_text(_confine_path(notes_dir / f"{note_id}.md", self.vault_root), markdown)
        for idx, item in enumerate(manifest["notes"]):
            if item.get("note_id") == note_id:
                manifest["notes"][idx] = record
                break
        else:
            manifest["notes"].append(record)
        self._save_manifest(manifest_path, manifest)
        try:
            saving.unlink()
        except OSError:
            pass  # the note is saved; the next save or start removes it

    @_one_at_a_time
    def save_cited_note(
        self,
        slug: str,
        *,
        title: str,
        body: str,
        citations: list[dict[str, Any]],
        provenance: str = "ai_draft",
        note_id: str | None = None,
        editable: bool = True,
    ) -> dict[str, Any]:
        clean = validate_slug(slug)
        ws_dir = self._workspace_dir(clean, must_exist=True)

        if not isinstance(title, str) or not title.strip():
            raise ICMVaultError("note title must be a non-empty string")
        if not isinstance(body, str) or not body.strip():
            raise ICMVaultError("note body must be a non-empty string")
        if provenance not in VALID_PROVENANCES:
            raise ICMVaultError(f"provenance must be one of {sorted(VALID_PROVENANCES)}")
        if not isinstance(editable, bool) or not editable:
            raise ICMVaultError("cited notes must remain editable (editable=True)")
        if not isinstance(citations, list) or not citations:
            raise ICMVaultError("cited note must include at least one citation")

        # Validate citations against sources in this workspace (strict isolation!)
        sources_by_id = {s["source_id"]: s for s in self.list_originals(clean)}
        normalized_citations: list[dict[str, Any]] = []
        for cit in citations:
            if not isinstance(cit, dict):
                raise ICMVaultError("each citation must be a JSON object")
            sid = validate_source_id(cit.get("source_id"))
            if sid not in sources_by_id:
                raise ICMVaultError(
                    f"citation source_id '{sid}' does not exist in workspace '{clean}'"
                )
            src = sources_by_id[sid]
            locator = cit.get("locator")
            if isinstance(locator, dict):
                clean_locator: Any = locator
            elif isinstance(locator, str) and locator.strip():
                clean_locator = locator.strip()
            else:
                raise ICMVaultError("citation locator must be a non-empty string or object")
            supplied_sha = cit.get("source_sha256")
            if supplied_sha is not None and str(supplied_sha).lower() != src["sha256"]:
                raise ICMVaultError("citation source_sha256 does not match workspace original")
            normalized_citations.append(
                {
                    "source_id": sid,
                    "source_sha256": src["sha256"],
                    "locator": clean_locator,
                }
            )

        self._finish_note(clean)
        notes = {n.get("note_id"): n for n in self.list_notes(clean)}
        now = _utc_now()

        def note_file(name: str) -> Path:
            return _confine_path(ws_dir / "03-notes" / f"{name}.md", self.vault_root)

        if note_id is not None:
            resolved_note_id = validate_source_id(note_id)
            if resolved_note_id not in notes and note_file(resolved_note_id).exists():
                raise ICMVaultError(f"note '{resolved_note_id}' has a file but is missing in the list; it was not overwritten")
        else:
            resolved_note_id = f"NOTE-{secrets.token_hex(8)}"
            while resolved_note_id in notes or note_file(resolved_note_id).exists():
                resolved_note_id = f"NOTE-{secrets.token_hex(8)}"

        existing = notes.get(resolved_note_id)
        created_at = existing["created_at"] if existing else now
        provenance_label = {
            "ai_draft": "AI Draft",
            "user_edited": "User Edited",
            "user": "User",
        }[provenance]

        note_filename = f"{resolved_note_id}.md"
        note_path = note_file(resolved_note_id)

        md_lines = [
            "---",
            f'note_id: {_yaml_quote(resolved_note_id)}',
            f'workspace: {_yaml_quote(clean)}',
            f'title: {_yaml_quote(title.strip())}',
            f'provenance: {_yaml_quote(provenance)}',
            f'provenance_label: {_yaml_quote(provenance_label)}',
            "editable: true",
            f'citations: {json.dumps(normalized_citations, ensure_ascii=False)}',
            f'created_at: {_yaml_quote(created_at)}',
            f'updated_at: {_yaml_quote(now)}',
            "---",
            "",
            f"# {title.strip()}",
            "",
            f"> Provenance: **{provenance_label}** | Workspace: `{clean}`",
            "",
            body.strip(),
            "",
            "## Citations",
        ]
        for cit in normalized_citations:
            loc_str = (
                json.dumps(cit["locator"], ensure_ascii=False)
                if isinstance(cit["locator"], dict)
                else str(cit["locator"])
            )
            md_lines.append(
                f"- `{cit['source_id']}` ({loc_str}) — sha256 `{cit['source_sha256'][:12]}`"
            )
        md_lines.append("")
        note_md = "\n".join(md_lines)

        record = {
            "note_id": resolved_note_id,
            "workspace": clean,
            "title": title.strip(),
            "provenance": provenance,
            "provenance_label": provenance_label,
            "editable": True,
            "citations": normalized_citations,
            "relative_note_path": f"workspaces/{clean}/03-notes/{note_filename}",
            "created_at": created_at,
            "updated_at": now,
        }
        saving = _confine_path(ws_dir / "03-notes" / _SAVING_FILENAME, self.vault_root)
        try:
            with _undone_if_it_fails(note_path):
                _atomic_write_text(saving, json.dumps({"record": record, "markdown": note_md}, ensure_ascii=False))
                self._finish_note(clean)
        except Exception:
            # The caller hears that it failed, so it must not appear with a later save.
            _when_free(lambda: saving.unlink(missing_ok=True), "a note")
            raise
        self._overview()

        return {
            **record,
            "note_path": str(note_path.resolve(strict=True)),
            "markdown": note_md,
        }

    def list_notes(self, slug: str) -> list[dict[str, Any]]:
        clean = validate_slug(slug)
        manifest = self._load_manifest(self._notes_manifest_path(clean), "notes")
        return [dict(item) for item in manifest["notes"]]
