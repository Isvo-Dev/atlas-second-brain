"""Telegram-Free Watched Sync-Folder Inbox for Atlas ICM Vault Sidecar.

Watches ``<vault_root>/00-inbox/`` plus any user-configured local or cloud-synced
folders (iCloud Drive, OneDrive, Google Drive) persisted in
``<vault_root>/_inbox_config.json``.

Supported drops:
  - ``.url`` (Windows Internet Shortcut)
  - ``.txt`` (URL bookmark or plain-text document)
  - ``.json`` (Apple Shortcut / Android Share JSON payload:
    ``{"url": "...", "note": "...", "workspace": "saved-reels", "source_type": "..."}``)
  - ``.mp4`` (and other video extensions) -> ``media_worker.process_reel_to_vault``
  - ``.mp3`` / ``.m4a`` / ``.wav`` / ``.ogg`` / ``.flac`` -> ``media_worker.process_audio_podcast_to_vault``
  - ``.png`` / ``.jpg`` / ``.jpeg`` / ``.webp`` -> ``parsers.parse_document`` (Indra OCR + optional qwen3-vl)
  - ``.pdf`` / ``.md`` (and Office/HTML/EML) -> ``parsers.parse_document``

Every ingested item is deduplicated by SHA-256 and canonical URL, auto-indexed into
``icm_facts.db``, and moved into ``_processed/`` (or ``_failed/`` with an error JSON
sidecar) so no drop is ever lost or double-ingested.
"""

from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import threading
from typing import Any, Callable
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from analyst_engine import extract_and_index_document
from icm_vault import (
    ICMVault,
    ICMVaultError,
    _atomic_write_text,
    sanitize_filename,
    validate_slug,
)
from media_worker import (
    AUDIO_EXTS,
    VIDEO_EXTS,
    MediaWorkerError,
    _validate_public_media_url,
    process_audio_podcast_to_vault,
    process_reel_to_vault,
)
from parsers import (
    STDLIB_TEXT_EXTS,
    TIER1_IMAGE_EXTS,
    TIER1_PDF_EXTS,
    TIER2_OFFICE_EXTS,
    ParserError,
    parse_document,
)


class InboxWatcherError(Exception):
    """Metadata-only error for inbox configuration or scanning."""


INBOX_CONFIG_FILENAME = "_inbox_config.json"
INBOX_STATE_FILENAME = "_inbox_state.json"
DEFAULT_INBOX_WORKSPACE = "saved-reels"
OWN_INBOX_LABEL = "vault-00-inbox"
_IGNORED_NAMES: frozenset[str] = frozenset(
    {
        ".ds_store",
        "thumbs.db",
        "desktop.ini",
        INBOX_CONFIG_FILENAME,
        INBOX_STATE_FILENAME,
    }
)
_IGNORED_SUFFIXES: frozenset[str] = frozenset({".tmp", ".part", ".crdownload", ".ytdl", ".download"})
_IGNORED_DIRS: frozenset[str] = frozenset({"_processed", "_failed"})
_TRACKING_QUERY_PREFIXES: tuple[str, ...] = ("utm_",)
_TRACKING_QUERY_KEYS: frozenset[str] = frozenset(
    {"igsh", "igshid", "fbclid", "gclid", "si", "ref", "feature", "spm", "s", "t"}
)
_SUPPORTED_DROP_EXTS: frozenset[str] = (
    frozenset({".url", ".txt", ".json"})
    | VIDEO_EXTS
    | AUDIO_EXTS
    | TIER1_IMAGE_EXTS
    | TIER1_PDF_EXTS
    | TIER2_OFFICE_EXTS
    | STDLIB_TEXT_EXTS
)
_URL_LINE_RE = re.compile(r"^https?://\S+$", re.IGNORECASE)
_INI_URL_RE = re.compile(r"(?im)^\s*URL\s*=\s*(\S+)\s*$")


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while chunk := fh.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def canonicalize_url(raw_url: str) -> str:
    """Validate and normalize a public HTTP/HTTPS URL for stable deduplication."""
    clean = _validate_public_media_url(raw_url)
    parsed = urlsplit(clean)
    scheme = parsed.scheme.lower()
    host = (parsed.hostname or "").lower()
    port = parsed.port
    if (scheme == "http" and port == 80) or (scheme == "https" and port == 443) or port is None:
        netloc = host
    else:
        netloc = f"{host}:{port}"

    path = re.sub(r"/{2,}", "/", parsed.path or "/")
    if path != "/" and path.endswith("/"):
        path = path.rstrip("/")

    kept_params: list[tuple[str, str]] = []
    for k, v in parse_qsl(parsed.query, keep_blank_values=False):
        kl = k.lower()
        if kl in _TRACKING_QUERY_KEYS or any(kl.startswith(p) for p in _TRACKING_QUERY_PREFIXES):
            continue
        kept_params.append((k, v))
    kept_params.sort()
    query = urlencode(kept_params, doseq=True)
    return urlunsplit((scheme, netloc, path, query, ""))


def _validate_folder_path(raw_path: str | Path) -> Path:
    text = str(raw_path or "").strip()
    if not text or "\x00" in text:
        raise InboxWatcherError("watched folder path must be a non-empty path without null bytes")
    p = Path(text).expanduser()
    if p.is_symlink():
        raise InboxWatcherError("watched folder path must not be a symlink")
    return p.resolve(strict=False)


def _move_to_archive_dir(src_file: Path, dest_dir: Path) -> Path:
    dest_dir.mkdir(parents=True, exist_ok=True)
    target = dest_dir / src_file.name
    if target.exists():
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S")
        target = dest_dir / f"{src_file.stem}_{stamp}{src_file.suffix}"
        counter = 1
        while target.exists():
            target = dest_dir / f"{src_file.stem}_{stamp}_{counter}{src_file.suffix}"
            counter += 1
    shutil.move(str(src_file), str(target))
    return target.resolve(strict=False)


def _write_failure_record(failed_file: Path, *, original_name: str, error: Exception) -> Path:
    err_path = failed_file.with_name(f"{failed_file.name}.error.json")
    payload = {
        "original_filename": original_name,
        "failed_filename": failed_file.name,
        "error_type": type(error).__name__,
        "error": str(error),
        "failed_at": _utc_now(),
    }
    _atomic_write_text(err_path, json.dumps(payload, indent=2, ensure_ascii=False, sort_keys=True) + "\n")
    return err_path


def _parse_url_file(path: Path) -> tuple[str, str | None]:
    raw = path.read_text(encoding="utf-8", errors="replace")
    m = _INI_URL_RE.search(raw)
    if not m:
        raise InboxWatcherError("invalid .url shortcut file: missing URL= entry")
    return m.group(1).strip(), None


def _parse_txt_drop(path: Path) -> dict[str, Any]:
    raw = path.read_text(encoding="utf-8", errors="replace").strip()
    if not raw:
        raise InboxWatcherError("empty .txt inbox drop")
    lines = [ln.strip() for ln in raw.splitlines() if ln.strip()]
    if lines and _URL_LINE_RE.fullmatch(lines[0]) and len(lines) <= 6:
        note = "\n".join(lines[1:]).strip() or None
        return {"mode": "url", "url": lines[0], "note": note}
    return {"mode": "document"}


def _parse_json_drop(path: Path) -> dict[str, Any]:
    raw = path.read_text(encoding="utf-8", errors="replace")
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise InboxWatcherError(f"invalid JSON drop: {exc.msg}") from None
    if not isinstance(data, dict):
        raise InboxWatcherError("JSON drop must be a JSON object")

    url = data.get("url")
    note = data.get("note") or data.get("caption") or data.get("text")
    workspace = data.get("workspace")
    source_type = data.get("source_type")
    title = data.get("title")
    doc_date = data.get("doc_date")
    client_or_entity = data.get("client_or_entity") or data.get("client")

    if not url and not note:
        raise InboxWatcherError("JSON drop must include at least 'url' or 'note'")
    return {
        "mode": "url" if url else "note_json",
        "url": str(url).strip() if url else None,
        "note": str(note).strip() if note else None,
        "workspace": str(workspace).strip() if workspace else None,
        "source_type": str(source_type).strip() if source_type else None,
        "title": str(title).strip() if title else None,
        "doc_date": str(doc_date).strip() if doc_date else None,
        "client_or_entity": str(client_or_entity).strip() if client_or_entity else None,
        "raw_payload": data,
    }


def _url_slug_filename(canonical_url: str, fallback_stem: str) -> str:
    parsed = urlsplit(canonical_url)
    host = re.sub(r"[^a-z0-9]+", "-", (parsed.hostname or "link").lower()).strip("-")
    path_bits = [re.sub(r"[^a-z0-9]+", "-", p.lower()).strip("-") for p in parsed.path.split("/") if p]
    tail = "-".join(path_bits[-2:]) if path_bits else ""
    digest = hashlib.sha256(canonical_url.encode("utf-8")).hexdigest()[:8]
    stem = f"{host}-{tail}-{digest}" if tail else f"{host}-{fallback_stem}-{digest}"
    return sanitize_filename(f"{stem[:96]}.md")


class InboxWatcher:
    """Manages watched sync-folder configuration, deduplication, and automatic ICM ingestion."""

    def __init__(
        self,
        vault: ICMVault,
        *,
        ollama_url: str | None = None,
    ) -> None:
        self.vault = vault
        self.ollama_url = ollama_url
        self.config_path: Path = self.vault.vault_root / INBOX_CONFIG_FILENAME
        self.state_path: Path = self.vault.vault_root / INBOX_STATE_FILENAME
        self._lock = threading.Lock()
        self._ensure_config()

    def _default_config(self) -> dict[str, Any]:
        return {
            "schema_version": 1,
            "enabled": True,
            "default_workspace": DEFAULT_INBOX_WORKSPACE,
            "allow_network": False,
            "use_vision": False,
            "folders": [
                {
                    "path": str(self.vault.inbox_dir),
                    "label": OWN_INBOX_LABEL,
                    "default_workspace": DEFAULT_INBOX_WORKSPACE,
                    "enabled": True,
                }
            ],
            "updated_at": _utc_now(),
        }

    def _ensure_config(self) -> dict[str, Any]:
        if not self.config_path.exists():
            cfg = self._default_config()
            _atomic_write_text(
                self.config_path,
                json.dumps(self._for_file(cfg), indent=2, ensure_ascii=False, sort_keys=True) + "\n",
            )
            return cfg
        return self.load_config()

    def load_config(self) -> dict[str, Any]:
        if not self.config_path.exists():
            return self._ensure_config()
        try:
            data = json.loads(self.config_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            raise InboxWatcherError("inbox config file is corrupted") from None
        if not isinstance(data, dict):
            raise InboxWatcherError("inbox config must be a JSON object")
        if isinstance(data.get("folders"), list):
            data["folders"] = self._own_folders(data["folders"])
        return data

    def _own_folders(self, folders: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """The saved folders with full paths, without those of another vault, which a copied config can hold."""
        kept: list[dict[str, Any]] = []
        for entry in folders:
            path = Path(entry["path"])
            if entry.get("label") == OWN_INBOX_LABEL:
                path = self.vault.inbox_dir
            elif not path.is_absolute():
                path = (self.vault.vault_root / path).resolve(strict=False)
            if not self._is_in_another_vault(path):
                kept.append({**entry, "path": str(path)})
        return kept

    def _is_in_another_vault(self, path: Path) -> bool:
        if path.is_relative_to(self.vault.vault_root):
            return False
        return any((folder / INBOX_CONFIG_FILENAME).is_file() for folder in (path, *path.parents))

    def _for_file(self, cfg: dict[str, Any]) -> dict[str, Any]:
        """Folders of this vault are saved relative to it, so that a copy of the vault watches its own."""
        root = self.vault.vault_root
        folders = [
            {**entry, "path": Path(entry["path"]).relative_to(root).as_posix()}
            if Path(entry["path"]).is_relative_to(root)
            else entry
            for entry in cfg.get("folders") or []
        ]
        return {**cfg, "folders": folders}

    def _save_config(self, cfg: dict[str, Any]) -> None:
        cfg["updated_at"] = _utc_now()
        _atomic_write_text(
            self.config_path,
            json.dumps(self._for_file(cfg), indent=2, ensure_ascii=False, sort_keys=True) + "\n",
        )

    def _load_state(self) -> dict[str, Any]:
        if not self.state_path.exists():
            return {
                "schema_version": 1,
                "seen_sha256": {},
                "seen_urls": {},
                "last_scan_at": None,
                "totals": {"ingested": 0, "deduplicated": 0, "failed": 0},
            }
        try:
            data = json.loads(self.state_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return {
                "schema_version": 1,
                "seen_sha256": {},
                "seen_urls": {},
                "last_scan_at": None,
                "totals": {"ingested": 0, "deduplicated": 0, "failed": 0},
            }
        data.setdefault("seen_sha256", {})
        data.setdefault("seen_urls", {})
        data.setdefault("totals", {"ingested": 0, "deduplicated": 0, "failed": 0})
        return data

    def _save_state(self, state: dict[str, Any]) -> None:
        _atomic_write_text(
            self.state_path,
            json.dumps(state, indent=2, ensure_ascii=False, sort_keys=True) + "\n",
        )

    def configure(
        self,
        *,
        folders: list[dict[str, Any] | str] | None = None,
        add_folder: str | dict[str, Any] | None = None,
        default_workspace: str | None = None,
        enabled: bool | None = None,
        allow_network: bool | None = None,
        use_vision: bool | None = None,
        include_default_inbox: bool = True,
    ) -> dict[str, Any]:
        """Update and persist ``_inbox_config.json`` with validated watched folder paths."""
        with self._lock:
            cfg = self.load_config()
            if default_workspace is not None:
                cfg["default_workspace"] = validate_slug(default_workspace)
            if enabled is not None:
                if not isinstance(enabled, bool):
                    raise InboxWatcherError("enabled must be a boolean")
                cfg["enabled"] = enabled
            if allow_network is not None:
                if not isinstance(allow_network, bool):
                    raise InboxWatcherError("allow_network must be a boolean")
                cfg["allow_network"] = allow_network
            if use_vision is not None:
                if not isinstance(use_vision, bool):
                    raise InboxWatcherError("use_vision must be a boolean")
                cfg["use_vision"] = use_vision

            def _normalize_folder_entry(item: str | dict[str, Any]) -> dict[str, Any]:
                if isinstance(item, str):
                    p = _validate_folder_path(item)
                    return {
                        "path": str(p),
                        "label": p.name or "sync-folder",
                        "default_workspace": cfg["default_workspace"],
                        "enabled": True,
                    }
                if not isinstance(item, dict) or not item.get("path"):
                    raise InboxWatcherError("each folder entry must be a path string or object with 'path'")
                p = _validate_folder_path(item["path"])
                ws = validate_slug(item.get("default_workspace") or cfg["default_workspace"])
                return {
                    "path": str(p),
                    "label": str(item.get("label") or p.name or "sync-folder").strip(),
                    "default_workspace": ws,
                    "enabled": bool(item.get("enabled", True)),
                }

            if folders is not None:
                normalized: list[dict[str, Any]] = []
                seen_paths: set[str] = set()
                if include_default_inbox:
                    default_entry = {
                        "path": str(self.vault.inbox_dir),
                        "label": OWN_INBOX_LABEL,
                        "default_workspace": cfg["default_workspace"],
                        "enabled": True,
                    }
                    normalized.append(default_entry)
                    seen_paths.add(os.path.normcase(default_entry["path"]))
                for raw_item in folders:
                    entry = _normalize_folder_entry(raw_item)
                    key = os.path.normcase(entry["path"])
                    if key in seen_paths:
                        # Update existing entry (e.g. default inbox workspace override)
                        for idx, existing in enumerate(normalized):
                            if os.path.normcase(existing["path"]) == key:
                                normalized[idx] = entry
                                break
                    else:
                        normalized.append(entry)
                        seen_paths.add(key)
                cfg["folders"] = normalized

            if add_folder is not None:
                entry = _normalize_folder_entry(add_folder)
                existing_list = list(cfg.get("folders") or [])
                key = os.path.normcase(entry["path"])
                replaced = False
                for idx, ex in enumerate(existing_list):
                    if os.path.normcase(str(ex.get("path", ""))) == key:
                        existing_list[idx] = entry
                        replaced = True
                        break
                if not replaced:
                    existing_list.append(entry)
                cfg["folders"] = existing_list

            # Ensure all enabled local folders exist when inside vault or already created
            for entry in cfg.get("folders") or []:
                p = Path(entry["path"])
                if p == self.vault.inbox_dir:
                    p.mkdir(parents=True, exist_ok=True)

            self._save_config(cfg)
            return self.status()

    def status(self) -> dict[str, Any]:
        """Return live inbox configuration, watched folder availability, and pending/processed/failed counts."""
        cfg = self.load_config()
        state = self._load_state()
        folder_summaries: list[dict[str, Any]] = []
        total_pending = 0
        total_processed = 0
        total_failed = 0

        for entry in cfg.get("folders") or []:
            folder_path = Path(entry["path"])
            exists = folder_path.is_dir() and not folder_path.is_symlink()
            pending_files = self._list_pending_files(folder_path) if exists else []
            proc_dir = folder_path / "_processed"
            fail_dir = folder_path / "_failed"
            proc_count = (
                sum(1 for p in proc_dir.iterdir() if p.is_file())
                if exists and proc_dir.is_dir()
                else 0
            )
            fail_count = (
                sum(1 for p in fail_dir.iterdir() if p.is_file() and not p.name.endswith(".error.json"))
                if exists and fail_dir.is_dir()
                else 0
            )
            total_pending += len(pending_files)
            total_processed += proc_count
            total_failed += fail_count
            folder_summaries.append(
                {
                    "path": str(folder_path),
                    "label": entry.get("label") or folder_path.name,
                    "default_workspace": entry.get("default_workspace") or cfg.get("default_workspace", DEFAULT_INBOX_WORKSPACE),
                    "enabled": bool(entry.get("enabled", True)),
                    "exists": exists,
                    "pending_count": len(pending_files),
                    "processed_count": proc_count,
                    "failed_count": fail_count,
                }
            )

        return {
            "enabled": bool(cfg.get("enabled", True)),
            "config_path": str(self.config_path),
            "default_workspace": cfg.get("default_workspace", DEFAULT_INBOX_WORKSPACE),
            "allow_network": bool(cfg.get("allow_network", False)),
            "use_vision": bool(cfg.get("use_vision", False)),
            "folders": folder_summaries,
            "pending_total": total_pending,
            "processed_total": total_processed,
            "failed_total": total_failed,
            "dedup_tracked_hashes": len(state.get("seen_sha256") or {}),
            "dedup_tracked_urls": len(state.get("seen_urls") or {}),
            "last_scan_at": state.get("last_scan_at"),
            "totals": state.get("totals") or {"ingested": 0, "deduplicated": 0, "failed": 0},
        }

    def _list_pending_files(self, folder_path: Path) -> list[Path]:
        if not folder_path.is_dir() or folder_path.is_symlink():
            return []
        pending: list[Path] = []
        for child in sorted(folder_path.iterdir()):
            if child.is_dir() or child.is_symlink():
                continue
            low_name = child.name.lower()
            if low_name.startswith(".") or low_name in _IGNORED_NAMES:
                continue
            if child.suffix.lower() in _IGNORED_SUFFIXES:
                continue
            pending.append(child)
        return pending

    def scan_once(
        self,
        *,
        allow_network: bool | None = None,
        use_vision: bool | None = None,
        ollama_url: str | None = None,
        transcriber: Callable[..., dict[str, Any]] | None = None,
        frame_analyzer: Callable[..., str | None] | None = None,
        vision_analyzer: Callable[..., str | None] | None = None,
        ytdlp_runner: Callable[..., Any] | None = None,
    ) -> dict[str, Any]:
        """Scan all enabled watched folders once, ingesting/deduplicating and archiving every drop."""
        with self._lock:
            cfg = self.load_config()
            state = self._load_state()
            eff_allow_network = (
                bool(allow_network)
                if allow_network is not None
                else bool(cfg.get("allow_network", False))
            )
            eff_use_vision = (
                bool(use_vision)
                if use_vision is not None
                else bool(cfg.get("use_vision", False))
            )
            eff_ollama_url = ollama_url or self.ollama_url

            results: list[dict[str, Any]] = []
            scanned_folders: list[str] = []
            ingested_count = 0
            dedup_count = 0
            failed_count = 0
            skipped_count = 0

            if not cfg.get("enabled", True):
                return {
                    "enabled": False,
                    "scanned_folders": [],
                    "ingested": 0,
                    "deduplicated": 0,
                    "failed": 0,
                    "skipped": 0,
                    "items": [],
                }

            for entry in cfg.get("folders") or []:
                if not entry.get("enabled", True):
                    continue
                folder_path = Path(entry["path"])
                if not folder_path.is_dir() or folder_path.is_symlink():
                    continue
                scanned_folders.append(str(folder_path))
                folder_ws = validate_slug(
                    entry.get("default_workspace") or cfg.get("default_workspace") or DEFAULT_INBOX_WORKSPACE
                )

                for drop_file in self._list_pending_files(folder_path):
                    outcome = self._process_single_drop(
                        drop_file,
                        folder_path=folder_path,
                        default_workspace=folder_ws,
                        state=state,
                        allow_network=eff_allow_network,
                        use_vision=eff_use_vision,
                        ollama_url=eff_ollama_url,
                        transcriber=transcriber,
                        frame_analyzer=frame_analyzer,
                        vision_analyzer=vision_analyzer,
                        ytdlp_runner=ytdlp_runner,
                    )
                    results.append(outcome)
                    st = outcome["status"]
                    if st == "ingested":
                        ingested_count += 1
                    elif st == "deduplicated":
                        dedup_count += 1
                    elif st == "failed":
                        failed_count += 1
                    else:
                        skipped_count += 1

            state["last_scan_at"] = _utc_now()
            totals = state.setdefault("totals", {"ingested": 0, "deduplicated": 0, "failed": 0})
            totals["ingested"] = int(totals.get("ingested", 0)) + ingested_count
            totals["deduplicated"] = int(totals.get("deduplicated", 0)) + dedup_count
            totals["failed"] = int(totals.get("failed", 0)) + failed_count
            self._save_state(state)

            return {
                "enabled": True,
                "scanned_folders": scanned_folders,
                "ingested": ingested_count,
                "deduplicated": dedup_count,
                "failed": failed_count,
                "skipped": skipped_count,
                "items": results,
            }

    def _ensure_workspace(self, workspace: str) -> str:
        clean_ws = validate_slug(workspace)
        ws_dir = self.vault.workspaces_dir / clean_ws
        if not (ws_dir / "CONTEXT.md").is_file():
            self.vault.create_workspace(clean_ws, description=f"Auto-created inbox target workspace '{clean_ws}'")
        return clean_ws

    def _find_existing_canonical_url(self, workspace: str, canonical_url: str, state: dict[str, Any]) -> dict[str, Any] | None:
        key = f"{workspace}|{canonical_url}"
        if key in state.get("seen_urls", {}):
            return dict(state["seen_urls"][key])
        ws_dir = self.vault.workspaces_dir / workspace
        if (ws_dir / "CONTEXT.md").is_file():
            for orig in self.vault.list_originals(workspace):
                if orig.get("canonical_url") == canonical_url:
                    return {
                        "workspace": workspace,
                        "source_id": orig["source_id"],
                        "original_filename": orig["original_filename"],
                    }
        return None

    def _process_single_drop(
        self,
        drop_file: Path,
        *,
        folder_path: Path,
        default_workspace: str,
        state: dict[str, Any],
        allow_network: bool,
        use_vision: bool,
        ollama_url: str | None,
        transcriber: Callable[..., dict[str, Any]] | None,
        frame_analyzer: Callable[..., str | None] | None,
        vision_analyzer: Callable[..., str | None] | None,
        ytdlp_runner: Callable[..., Any] | None,
    ) -> dict[str, Any]:
        original_name = drop_file.name
        ext = drop_file.suffix.lower()

        try:
            if ext not in _SUPPORTED_DROP_EXTS:
                raise InboxWatcherError(f"unsupported inbox file extension '{ext or '(none)'}'")

            file_sha = _sha256_file(drop_file)

            # Determine routing mode & metadata for .url / .txt / .json drops
            target_ws = default_workspace
            source_type: str | None = None
            doc_date: str | None = None
            client_or_entity: str | None = None
            url_str: str | None = None
            note_str: str | None = None
            title_str: str | None = None
            mode = "file"

            if ext == ".url":
                url_str, note_str = _parse_url_file(drop_file)
                mode = "url"
            elif ext == ".txt":
                parsed_txt = _parse_txt_drop(drop_file)
                if parsed_txt["mode"] == "url":
                    url_str = parsed_txt["url"]
                    note_str = parsed_txt.get("note")
                    mode = "url"
            elif ext == ".json":
                parsed_js = _parse_json_drop(drop_file)
                mode = parsed_js["mode"]
                url_str = parsed_js.get("url")
                note_str = parsed_js.get("note")
                if parsed_js.get("workspace"):
                    target_ws = validate_slug(parsed_js["workspace"])
                source_type = parsed_js.get("source_type")
                title_str = parsed_js.get("title")
                doc_date = parsed_js.get("doc_date")
                client_or_entity = parsed_js.get("client_or_entity")

            target_ws = self._ensure_workspace(target_ws)

            # 1. URL-based drop (.url, URL .txt, or .json with "url")
            if mode == "url" and url_str is not None:
                canon_url = canonicalize_url(url_str)
                existing = self._find_existing_canonical_url(target_ws, canon_url, state)
                if existing is not None:
                    archived = _move_to_archive_dir(drop_file, folder_path / "_processed")
                    return {
                        "status": "deduplicated",
                        "reason": "canonical_url_match",
                        "original_filename": original_name,
                        "workspace": target_ws,
                        "canonical_url": canon_url,
                        "source_id": existing["source_id"],
                        "archived_to": str(archived),
                    }

                if allow_network or ytdlp_runner is not None:
                    reel_res = process_reel_to_vault(
                        self.vault,
                        target_ws,
                        url=canon_url,
                        allow_network=True,
                        ollama_url=ollama_url,
                        caption=note_str,
                        transcriber=transcriber,
                        frame_analyzer=frame_analyzer,
                        ytdlp_runner=ytdlp_runner,
                    )
                    sid = reel_res["source_id"]
                    extract_and_index_document(
                        self.vault,
                        target_ws,
                        reel_res["original_filename"],
                        reel_res["markdown"],
                        metadata={
                            "source_id": sid,
                            "source_type": source_type or "saved_reel",
                            "doc_date": doc_date,
                            "client_or_entity": client_or_entity,
                            "original_filename": reel_res["original_filename"],
                            "parsed_filename": f"{sid}.md",
                        },
                    )
                    state["seen_urls"][f"{target_ws}|{canon_url}"] = {
                        "workspace": target_ws,
                        "source_id": sid,
                        "original_filename": reel_res["original_filename"],
                    }
                    state["seen_sha256"][f"{target_ws}|{file_sha}"] = {
                        "workspace": target_ws,
                        "source_id": sid,
                    }
                    archived = _move_to_archive_dir(drop_file, folder_path / "_processed")
                    return {
                        "status": "deduplicated" if reel_res.get("deduplicated") else "ingested",
                        "route": "reel_url",
                        "original_filename": original_name,
                        "workspace": target_ws,
                        "canonical_url": canon_url,
                        "source_id": sid,
                        "archived_to": str(archived),
                    }

                # Local-first offline mode (allow_network=False): persist verified URL capture card
                card_filename = _url_slug_filename(canon_url, drop_file.stem)
                card_title = title_str or f"Saved Link: {canon_url}"
                card_lines = [
                    f"# {card_title}",
                    "",
                    "## Source Link",
                    f"- **URL**: {canon_url}",
                    f"- **Capture Mode**: `offline_bookmark` (network download disabled by local-first default)",
                ]
                if source_type:
                    card_lines.append(f"- **Source Type**: `{source_type}`")
                if doc_date:
                    card_lines.append(f"- **Date**: {doc_date}")
                if client_or_entity:
                    card_lines.append(f"- **Client / Entity**: {client_or_entity}")
                if note_str:
                    card_lines.extend(["", "## User Note", "", note_str])
                card_lines.append("")
                card_md = "\n".join(card_lines)

                stored = self.vault.store_original(
                    target_ws,
                    filename=card_filename,
                    content_bytes=card_md.encode("utf-8"),
                    canonical_url=canon_url,
                )
                sid = stored["source"]["source_id"]
                resolved_st = source_type or "saved_reel"
                parsed = self.vault.save_parsed_markdown(
                    target_ws,
                    source_id=sid,
                    markdown=card_md,
                    parser_used="inbox-url-capture",
                    parser_tier=3,
                    locators=[{"locator": "full text"}],
                    extra_frontmatter={
                        "doc_type": "url_capture",
                        "source_type": resolved_st,
                        "canonical_url": canon_url,
                        **({"doc_date": doc_date} if doc_date else {}),
                        **({"client_or_entity": client_or_entity} if client_or_entity else {}),
                    },
                )
                extract_and_index_document(
                    self.vault,
                    target_ws,
                    stored["source"]["original_filename"],
                    parsed["markdown"],
                    metadata={
                        "source_id": sid,
                        "source_type": resolved_st,
                        "doc_date": doc_date,
                        "client_or_entity": client_or_entity,
                        "original_filename": stored["source"]["original_filename"],
                        "parsed_filename": parsed["parsed_filename"],
                    },
                )
                state["seen_urls"][f"{target_ws}|{canon_url}"] = {
                    "workspace": target_ws,
                    "source_id": sid,
                    "original_filename": stored["source"]["original_filename"],
                }
                state["seen_sha256"][f"{target_ws}|{file_sha}"] = {
                    "workspace": target_ws,
                    "source_id": sid,
                }
                archived = _move_to_archive_dir(drop_file, folder_path / "_processed")
                return {
                    "status": "deduplicated" if stored["deduplicated"] else "ingested",
                    "route": "url_bookmark",
                    "original_filename": original_name,
                    "workspace": target_ws,
                    "canonical_url": canon_url,
                    "source_id": sid,
                    "archived_to": str(archived),
                }

            # 2. JSON note-only drop
            if mode == "note_json":
                sha_key = f"{target_ws}|{file_sha}"
                if sha_key in state.get("seen_sha256", {}):
                    archived = _move_to_archive_dir(drop_file, folder_path / "_processed")
                    return {
                        "status": "deduplicated",
                        "reason": "sha256_match",
                        "original_filename": original_name,
                        "workspace": target_ws,
                        "source_id": state["seen_sha256"][sha_key]["source_id"],
                        "archived_to": str(archived),
                    }
                note_filename = sanitize_filename(f"{drop_file.stem}.md")
                md_body = f"# {title_str or drop_file.stem}\n\n{note_str or ''}\n"
                stored = self.vault.store_original(
                    target_ws,
                    filename=note_filename,
                    content_bytes=md_body.encode("utf-8"),
                )
                sid = stored["source"]["source_id"]
                resolved_st = source_type or "inbox_note"
                parsed = self.vault.save_parsed_markdown(
                    target_ws,
                    source_id=sid,
                    markdown=md_body,
                    parser_used="inbox-json-note",
                    parser_tier=3,
                    locators=[{"locator": "full text"}],
                    extra_frontmatter={
                        "doc_type": "note",
                        "source_type": resolved_st,
                        **({"doc_date": doc_date} if doc_date else {}),
                        **({"client_or_entity": client_or_entity} if client_or_entity else {}),
                    },
                )
                extract_and_index_document(
                    self.vault,
                    target_ws,
                    stored["source"]["original_filename"],
                    parsed["markdown"],
                    metadata={
                        "source_id": sid,
                        "source_type": resolved_st,
                        "doc_date": doc_date,
                        "client_or_entity": client_or_entity,
                        "original_filename": stored["source"]["original_filename"],
                        "parsed_filename": parsed["parsed_filename"],
                    },
                )
                state["seen_sha256"][sha_key] = {"workspace": target_ws, "source_id": sid}
                archived = _move_to_archive_dir(drop_file, folder_path / "_processed")
                return {
                    "status": "deduplicated" if stored["deduplicated"] else "ingested",
                    "route": "json_note",
                    "original_filename": original_name,
                    "workspace": target_ws,
                    "source_id": sid,
                    "archived_to": str(archived),
                }

            # 3. Direct media & document drops — check SHA-256 dedup first
            sha_key = f"{target_ws}|{file_sha}"
            if sha_key in state.get("seen_sha256", {}):
                archived = _move_to_archive_dir(drop_file, folder_path / "_processed")
                return {
                    "status": "deduplicated",
                    "reason": "sha256_match",
                    "original_filename": original_name,
                    "workspace": target_ws,
                    "source_id": state["seen_sha256"][sha_key]["source_id"],
                    "archived_to": str(archived),
                }

            if ext in VIDEO_EXTS:
                reel_res = process_reel_to_vault(
                    self.vault,
                    target_ws,
                    file_path=drop_file,
                    ollama_url=ollama_url,
                    transcriber=transcriber,
                    frame_analyzer=frame_analyzer,
                )
                sid = reel_res["source_id"]
                extract_and_index_document(
                    self.vault,
                    target_ws,
                    reel_res["original_filename"],
                    reel_res["markdown"],
                    metadata={
                        "source_id": sid,
                        "source_type": "saved_reel",
                        "original_filename": reel_res["original_filename"],
                        "parsed_filename": f"{sid}.md",
                    },
                )
                state["seen_sha256"][sha_key] = {"workspace": target_ws, "source_id": sid}
                archived = _move_to_archive_dir(drop_file, folder_path / "_processed")
                return {
                    "status": "deduplicated" if reel_res.get("deduplicated") else "ingested",
                    "route": "video_reel",
                    "original_filename": original_name,
                    "workspace": target_ws,
                    "source_id": sid,
                    "archived_to": str(archived),
                }

            if ext in AUDIO_EXTS:
                pod_res = process_audio_podcast_to_vault(
                    self.vault,
                    target_ws,
                    file_path=drop_file,
                    ollama_url=ollama_url,
                    transcriber=transcriber,
                )
                sid = pod_res["source_id"]
                extract_and_index_document(
                    self.vault,
                    target_ws,
                    pod_res["original_filename"],
                    pod_res["markdown"],
                    metadata={
                        "source_id": sid,
                        "source_type": "podcast",
                        "original_filename": pod_res["original_filename"],
                        "parsed_filename": pod_res["parsed_filename"],
                    },
                )
                state["seen_sha256"][sha_key] = {"workspace": target_ws, "source_id": sid}
                archived = _move_to_archive_dir(drop_file, folder_path / "_processed")
                return {
                    "status": "deduplicated" if pod_res.get("deduplicated") else "ingested",
                    "route": "audio_podcast",
                    "original_filename": original_name,
                    "workspace": target_ws,
                    "source_id": sid,
                    "archived_to": str(archived),
                }

            # Documents & Screenshots (PDF, PNG/JPG/WEBP, MD, TXT, Office)
            stored = self.vault.store_original(
                target_ws,
                filename=original_name,
                source_path=drop_file,
            )
            sid = stored["source"]["source_id"]
            if stored["deduplicated"] and self.vault.get_parsed_markdown(target_ws, sid) is not None:
                state["seen_sha256"][sha_key] = {"workspace": target_ws, "source_id": sid}
                archived = _move_to_archive_dir(drop_file, folder_path / "_processed")
                return {
                    "status": "deduplicated",
                    "reason": "vault_sha256_match",
                    "original_filename": original_name,
                    "workspace": target_ws,
                    "source_id": sid,
                    "archived_to": str(archived),
                }

            parse_res = parse_document(
                stored["original_path"],
                use_vision=use_vision,
                ollama_url=ollama_url,
                vision_analyzer=vision_analyzer,
            )
            extra_fm: dict[str, Any] = {}
            if parse_res.metadata.get("doc_type"):
                extra_fm["doc_type"] = parse_res.metadata["doc_type"]
            if parse_res.metadata.get("source_type"):
                extra_fm["source_type"] = parse_res.metadata["source_type"]

            parsed = self.vault.save_parsed_markdown(
                target_ws,
                source_id=sid,
                markdown=parse_res.markdown,
                parser_used=parse_res.parser_used,
                parser_tier=parse_res.parser_tier,
                fallback_used=parse_res.fallback_used,
                fallback_reason=parse_res.fallback_reason,
                page_count=parse_res.page_count,
                locators=parse_res.locators,
                extra_frontmatter=extra_fm or None,
            )
            extract_and_index_document(
                self.vault,
                target_ws,
                stored["source"]["original_filename"],
                parsed["markdown"],
                metadata={
                    "source_id": sid,
                    "original_filename": stored["source"]["original_filename"],
                    "parsed_filename": parsed["parsed_filename"],
                    **extra_fm,
                },
            )
            state["seen_sha256"][sha_key] = {"workspace": target_ws, "source_id": sid}
            archived = _move_to_archive_dir(drop_file, folder_path / "_processed")
            return {
                "status": "ingested",
                "route": "screenshot" if ext in TIER1_IMAGE_EXTS else "document",
                "original_filename": original_name,
                "workspace": target_ws,
                "source_id": sid,
                "parser_used": parse_res.parser_used,
                "archived_to": str(archived),
            }
        except (InboxWatcherError, ICMVaultError, ParserError, MediaWorkerError, ValueError, OSError) as exc:
            failed_target = _move_to_archive_dir(drop_file, folder_path / "_failed")
            err_json = _write_failure_record(failed_target, original_name=original_name, error=exc)
            return {
                "status": "failed",
                "original_filename": original_name,
                "error_type": type(exc).__name__,
                "error": str(exc),
                "failed_to": str(failed_target),
                "error_json": str(err_json),
            }
