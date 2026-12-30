"""Lightweight loopback-only HTTP server for Atlas ICM Vault & Ingestion Sidecar.

Binds strictly to loopback (default ``127.0.0.1:8795``). Pure Python 3.11+ stdlib
``ThreadingHTTPServer`` — zero web framework bloat, works identically on Windows
and macOS Apple Silicon (M1-M4).

Endpoints:
  - GET  /health
  - GET  /hardware
  - GET  /icm/map
  - GET  /icm/workspaces
  - POST /icm/workspaces
  - GET  /icm/workspaces/<slug>/context
  - PUT  /icm/workspaces/<slug>/context
  - POST /ingest/file
  - POST /ingest/note
  - GET  /originals/<slug>/<filename>   (supports HTTP Range for PDF/video/audio)
  - POST /backup/export
  - POST /backup/restore
  - POST /backup/check
  - POST /media/process-reel
  - POST /media/process-podcast
  - POST /podcast/probe, /podcast/transcribe (one JSON object per line, while it works), /podcast/save, /podcast/discard
  - GET  /inbox/status
  - POST /inbox/configure
  - POST /inbox/scan
  - GET  /inbox/cloud-config
  - POST /inbox/cloud-config
  - POST /inbox/sync-cloud
  - POST /analyst/reindex
  - POST /analyst/frequency
  - POST /analyst/extract-table
  - POST /analyst/cross-reference
  - POST /analyst/breakdown
  - GET  /voice/status
  - POST /voice/transcribe
"""

from __future__ import annotations

import argparse
import base64
from datetime import datetime, timezone
import errno
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
import os
from pathlib import Path
import re
import socket
import sys
from typing import Any
from urllib.parse import unquote, urlsplit

# Allow running both as `python server.py` and imported via sys.path
_HERE = Path(__file__).resolve().parent
if str(_HERE) not in sys.path:
    sys.path.insert(0, str(_HERE))

from analyst_engine import (
    AnalystEngineError,
    breakdown_source,
    cross_reference,
    extract_and_index_document,
    forget_document,
    extract_table,
    query_frequency,
    reindex_workspace,
)
from backup import (
    BackupError,
    NoSpace,
    export_backup_zip,
    inspect_backup_zip,
    restore_backup_zip,
    turn_off_connections,
)
from cloud_sync import CloudSyncError, get_cloud_config, save_cloud_config, sync_cloud_inbox
from github_extractor import write_repo_cards_to_vault
from hardware import sample_hardware_load, validate_loopback_ollama_url
from icm_vault import ICMVault, ICMVaultError, _confine_path, sanitize_filename
from inbox_watcher import InboxWatcher, InboxWatcherError
from media_worker import (
    AUDIO_EXTS,
    MediaWorkerError,
    VIDEO_EXTS,
    find_media_binaries,
    is_faster_whisper_available,
    process_audio_podcast,
    process_audio_podcast_to_vault,
    process_reel,
    process_reel_to_vault,
)
from parsers import ParserError, detect_available_parsers, parse_document
import podcast_audio
import voice_stt

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8795
SIDE_VERSION = "0.1.0"
_ALLOWED_BIND_HOSTS: frozenset[str] = frozenset({"127.0.0.1", "localhost"})
_MAX_BODY_BYTES = 100 * 1024 * 1024  # 100 MB cap for base64 file uploads
_OWN_HOST_RE = re.compile(r"(127\.0\.0\.1|localhost)(:\d{1,5})?", re.IGNORECASE)
_MAX_REFUSED_BODY_BYTES = 64 * 1024
_RANGE_RE = re.compile(r"^bytes=(\d*)-(\d*)$")


def _utc_stamp() -> str:
    return datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")


class SidecarConfig:
    def __init__(
        self,
        *,
        vault_root: Path | str | None = None,
        ollama_url: str | None = None,
        backup_root: Path | str | None = None,
        restore_root: Path | str | None = None,
        allow_loopback_cloud_relay: bool | None = None,
    ) -> None:
        self.vault = ICMVault(vault_root=vault_root)
        self.ollama_url = validate_loopback_ollama_url(ollama_url) if ollama_url else None
        self.inbox = InboxWatcher(self.vault, ollama_url=self.ollama_url)
        self.allow_loopback_cloud_relay = (
            bool(allow_loopback_cloud_relay)
            if allow_loopback_cloud_relay is not None
            else (os.environ.get("ATLAS_ALLOW_LOOPBACK_RELAY") == "1")
        )
        backups = backup_root or os.environ.get("ATLAS_BACKUP_DIR") or self.vault.vault_root.parent / "backups"
        self.backup_root = Path(backups).resolve(strict=False)
        self.restore_root = Path(restore_root).resolve(strict=False) if restore_root else None

    def backup_path(self, raw: Any) -> Path:
        """Backups are written, read and unpacked only in the backup folder and the restore folder."""
        path = Path(str(raw)).resolve(strict=False)
        if any(root and path != root and path.is_relative_to(root) for root in (self.backup_root, self.restore_root)):
            return path
        raise ValueError("backups can only use the backup folder and the restore folder of Atlas")


class SidecarHTTPServer(ThreadingHTTPServer):
    # Windows lets two programs that both set allow_reuse_address listen on one port, and gives each of them some of the requests.
    allow_reuse_address = sys.platform != "win32"
    daemon_threads = True
    # Python lets 5 callers wait and refuses the next ones, also when they only come at the same moment.
    request_queue_size = 128

    def __init__(self, server_address: tuple[str, int], config: SidecarConfig) -> None:
        host, _port = server_address
        if str(host).strip().lower() not in _ALLOWED_BIND_HOSTS:
            raise ValueError(
                f"Sidecar refuses non-loopback bind address '{host}'; use 127.0.0.1 or localhost"
            )
        self.config = config
        super().__init__(server_address, SidecarRequestHandler)

    def server_bind(self) -> None:
        if sys.platform == "win32":
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


class SidecarRequestHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        # Suppress noisy default stderr logs; keep structured silence during tests.
        if os.environ.get("ATLAS_SIDECAR_VERBOSE") == "1":
            super().log_message(format, *args)

    @property
    def cfg(self) -> SidecarConfig:
        return self.server.config  # type: ignore[attr-defined]

    def parse_request(self) -> bool:
        """Refuse a request from a web page before anything of it is used.

        Only programs of Atlas on this computer talk to the sidecar, never a page:
        a page talks to the main server. The Host is checked as well, because a
        website can point its own name to this computer.
        """
        if not super().parse_request():
            return False
        foreign = (
            not _OWN_HOST_RE.fullmatch(self.headers.get("Host", "").strip())
            or "Origin" in self.headers
            or self.headers.get("Sec-Fetch-Site") in ("cross-site", "same-site")
        )
        if foreign:
            self._refuse(HTTPStatus.FORBIDDEN, "the Atlas sidecar takes no requests from web pages")
            return False
        if self.command in ("POST", "PUT") and self.headers.get_content_type() != "application/json":
            self._refuse(HTTPStatus.UNSUPPORTED_MEDIA_TYPE, "Content-Type must be application/json")
            return False
        return True

    def _refuse(self, status: int, message: str) -> None:
        # The body must not be taken for the next request, so the connection ends here. A small
        # body is thrown away first: otherwise Windows can cut the connection before the answer arrives.
        self.close_connection = True
        length = self.headers.get("Content-Length", "")
        if length.isdecimal() and int(length) <= _MAX_REFUSED_BODY_BYTES:
            self.rfile.read(int(length))
        self._send_error_json(status, message, code="refused")

    def _send_common_headers(self) -> None:
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-store")
        if self.close_connection:
            self.send_header("Connection", "close")

    def _send_json(self, status: int, payload: dict[str, Any]) -> None:
        raw = (json.dumps(payload, ensure_ascii=False, sort_keys=True) + "\n").encode("utf-8")
        self.send_response(status)
        self._send_common_headers()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(raw)

    def _send_error_json(self, status: int, message: str, *, code: str = "error") -> None:
        self._send_json(status, {"error": message, "code": code, "status": status})

    def _read_json_body(self) -> dict[str, Any]:
        raw_len = self.headers.get("Content-Length")
        if raw_len is None:
            return {}
        try:
            length = int(raw_len)
        except ValueError:
            raise ValueError("invalid Content-Length header") from None
        if length < 0 or length > _MAX_BODY_BYTES:
            raise ValueError("request body size exceeds permitted limit")
        if length == 0:
            return {}
        data = self.rfile.read(length)
        try:
            parsed = json.loads(data.decode("utf-8"))
        except (UnicodeError, json.JSONDecodeError):
            raise ValueError("request body must be valid UTF-8 JSON") from None
        if not isinstance(parsed, dict):
            raise ValueError("JSON body must be an object")
        return parsed

    def do_OPTIONS(self) -> None:  # noqa: N802
        self.send_response(HTTPStatus.NO_CONTENT)
        self._send_common_headers()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_HEAD(self) -> None:  # noqa: N802
        self._dispatch_get(head_only=True)

    def do_GET(self) -> None:  # noqa: N802
        self._dispatch_get(head_only=False)

    def _dispatch_get(self, *, head_only: bool) -> None:
        parsed_url = urlsplit(self.path)
        path = parsed_url.path.rstrip("/") or "/"
        try:
            if path == "/health":
                bins = find_media_binaries()
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "status": "ok",
                        "service": "atlas-icm-vault-sidecar",
                        "version": SIDE_VERSION,
                        "vault_root": str(self.cfg.vault.vault_root),
                        "workspace_count": len(self.cfg.vault.list_workspaces()),
                        "parsers": detect_available_parsers(),
                        "media_binaries": {
                            "ffmpeg_available": bins["ffmpeg"] is not None,
                            "ffprobe_available": bins["ffprobe"] is not None,
                            "ytdlp_available": bins["yt-dlp"] is not None,
                            "faster_whisper_available": is_faster_whisper_available(),
                        },
                        "ollama_url": self.cfg.ollama_url,
                    },
                )
                return

            if path == "/voice/status":
                self._send_json(HTTPStatus.OK, {"listening": voice_stt.is_ready()})
                return

            if path == "/hardware":
                sample = sample_hardware_load(ollama_url=self.cfg.ollama_url)
                self._send_json(HTTPStatus.OK, sample)
                return

            if path == "/icm/map":
                self._send_json(HTTPStatus.OK, self.cfg.vault.get_map())
                return

            if path == "/icm/workspaces":
                self._send_json(
                    HTTPStatus.OK,
                    {"workspaces": self.cfg.vault.list_workspaces()},
                )
                return

            if path == "/inbox/status":
                self._send_json(HTTPStatus.OK, self.cfg.inbox.status())
                return

            if path == "/inbox/cloud-config":
                self._send_json(HTTPStatus.OK, get_cloud_config(self.cfg.vault))
                return

            # GET /icm/workspaces/<slug>/context
            m_ctx = re.fullmatch(r"/icm/workspaces/([^/]+)/context", path)
            if m_ctx:
                slug = unquote(m_ctx.group(1))
                ctx = self.cfg.vault.get_workspace_context(slug)
                self._send_json(HTTPStatus.OK, ctx)
                return

            # GET /originals/<slug>/<filename>
            m_orig = re.fullmatch(r"/originals/([^/]+)/([^/]+)", path)
            if m_orig:
                slug = unquote(m_orig.group(1))
                filename = unquote(m_orig.group(2))
                self._serve_original(slug, filename, head_only=head_only)
                return

            self._send_error_json(HTTPStatus.NOT_FOUND, "endpoint not found", code="not_found")
        except (ICMVaultError, InboxWatcherError, AnalystEngineError, CloudSyncError) as exc:
            status = HTTPStatus.NOT_FOUND if "not found" in str(exc).lower() or "does not exist" in str(exc).lower() else HTTPStatus.BAD_REQUEST
            self._send_error_json(status, str(exc), code=type(exc).__name__)
        except ValueError as exc:
            self._send_error_json(HTTPStatus.BAD_REQUEST, str(exc), code="bad_request")
        except Exception as exc:
            self._send_error_json(
                HTTPStatus.INTERNAL_SERVER_ERROR,
                f"internal server error: {type(exc).__name__}",
                code="internal_error",
            )

    def _serve_original(self, slug: str, filename: str, *, head_only: bool) -> None:
        file_path = self.cfg.vault.get_original_path(slug, filename)
        total_size = file_path.stat().st_size
        ctype, _ = mimetypes.guess_type(file_path.name)
        ext_low = file_path.suffix.lower()
        if ext_low == ".pdf":
            ctype = "application/pdf"
        elif ext_low == ".mp4":
            ctype = "video/mp4"
        elif ext_low in (".jpg", ".jpeg"):
            ctype = "image/jpeg"
        elif ext_low == ".png":
            ctype = "image/png"
        elif ext_low == ".webp":
            ctype = "image/webp"
        elif ext_low == ".mp3":
            ctype = "audio/mpeg"
        elif ext_low == ".m4a":
            ctype = "audio/mp4"
        elif ext_low == ".wav":
            ctype = "audio/wav"
        elif ext_low == ".ogg":
            ctype = "audio/ogg"
        elif ext_low == ".flac":
            ctype = "audio/flac"
        content_type = ctype or "application/octet-stream"

        range_hdr = (self.headers.get("Range") or "").strip()
        start = 0
        end = total_size - 1
        status = HTTPStatus.OK

        if range_hdr and total_size > 0:
            m = _RANGE_RE.fullmatch(range_hdr)
            if m:
                start_s, end_s = m.group(1), m.group(2)
                if start_s == "" and end_s != "":
                    suffix_len = int(end_s)
                    start = max(0, total_size - suffix_len)
                    end = total_size - 1
                else:
                    start = int(start_s) if start_s else 0
                    end = int(end_s) if end_s else total_size - 1
                if start >= total_size or end < start:
                    self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                    self._send_common_headers()
                    self.send_header("Content-Range", f"bytes */{total_size}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                end = min(end, total_size - 1)
                status = HTTPStatus.PARTIAL_CONTENT

        length = max(0, (end - start + 1) if total_size > 0 else 0)
        self.send_response(status)
        self._send_common_headers()
        self.send_header("Content-Type", content_type)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Disposition", f'inline; filename="{file_path.name}"')
        if status == HTTPStatus.PARTIAL_CONTENT:
            self.send_header("Content-Range", f"bytes {start}-{end}/{total_size}")
        self.send_header("Content-Length", str(length))
        self.end_headers()

        if head_only or length == 0:
            return

        with file_path.open("rb") as fh:
            fh.seek(start)
            remaining = length
            while remaining > 0:
                chunk = fh.read(min(64 * 1024, remaining))
                if not chunk:
                    break
                self.wfile.write(chunk)
                remaining -= len(chunk)

    def do_PUT(self) -> None:  # noqa: N802
        path = urlsplit(self.path).path.rstrip("/") or "/"
        try:
            body = self._read_json_body()
            m_ctx = re.fullmatch(r"/icm/workspaces/([^/]+)/context", path)
            if m_ctx:
                slug = unquote(m_ctx.group(1))
                ctx = self.cfg.vault.update_workspace_context(
                    slug,
                    description=body.get("description"),
                    cloud_mcp_allowed=body.get("cloud_mcp_allowed"),
                    pinned_references=body.get("pinned_references"),
                    isolated_scope=body.get("isolated_scope"),
                    extra_notes=body.get("extra_notes"),
                )
                self._send_json(HTTPStatus.OK, ctx)
                return

            self._send_error_json(HTTPStatus.NOT_FOUND, "endpoint not found", code="not_found")
        except ICMVaultError as exc:
            status = HTTPStatus.NOT_FOUND if "does not exist" in str(exc).lower() else HTTPStatus.BAD_REQUEST
            self._send_error_json(status, str(exc), code="vault_error")
        except ValueError as exc:
            self._send_error_json(HTTPStatus.BAD_REQUEST, str(exc), code="bad_request")
        except Exception as exc:
            self._send_error_json(
                HTTPStatus.INTERNAL_SERVER_ERROR,
                f"internal server error: {type(exc).__name__}",
                code="internal_error",
            )

    def do_POST(self) -> None:  # noqa: N802
        path = urlsplit(self.path).path.rstrip("/") or "/"
        try:
            body = self._read_json_body()

            if path == "/icm/workspaces":
                slug = body.get("slug") or body.get("workspace")
                ctx = self.cfg.vault.create_workspace(
                    slug,
                    description=str(body.get("description") or ""),
                    cloud_mcp_allowed=bool(body.get("cloud_mcp_allowed", False)),
                    pinned_references=body.get("pinned_references"),
                    isolated_scope=bool(body.get("isolated_scope", True)),
                )
                self._send_json(HTTPStatus.CREATED, ctx)
                return

            if path == "/ingest/file":
                self._handle_ingest_file(body)
                return

            if path == "/ingest/note":
                workspace = body.get("workspace")
                note = self.cfg.vault.save_cited_note(
                    workspace,
                    title=body.get("title"),
                    body=body.get("body"),
                    citations=body.get("citations"),
                    provenance=str(body.get("provenance") or "ai_draft"),
                    note_id=body.get("note_id"),
                    editable=bool(body.get("editable", True)),
                )
                self._send_json(HTTPStatus.CREATED, note)
                return

            if path == "/backup/export":
                out_zip = body.get("output_zip")
                if not out_zip:
                    self.cfg.backup_root.mkdir(parents=True, exist_ok=True)
                    out_zip = str(self.cfg.backup_root / f"atlas-backup-{_utc_stamp()}.zip")
                res = export_backup_zip(
                    self.cfg.vault.vault_root,
                    self.cfg.backup_path(out_zip),
                    anythingllm_db_path=body.get("anythingllm_db_path"),
                )
                self._send_json(HTTPStatus.OK, res)
                return

            if path == "/backup/check":
                if not body.get("backup_zip"):
                    raise ValueError("backup_zip is required")
                self._send_json(
                    HTTPStatus.OK,
                    inspect_backup_zip(self.cfg.backup_path(body["backup_zip"])),
                )
                return

            if path == "/backup/restore":
                backup_zip = body.get("backup_zip")
                restore_dir = body.get("restore_dir")
                if not backup_zip or not restore_dir:
                    raise ValueError("backup_zip and restore_dir are required")
                db_target = body.get("restore_anythingllm_db_to")
                res = restore_backup_zip(
                    self.cfg.backup_path(backup_zip),
                    self.cfg.backup_path(restore_dir),
                    restore_anythingllm_db_to=self.cfg.backup_path(db_target) if db_target else None,
                )
                if body.get("turn_off_connections"):
                    if not res["anythingllm_db_path"]:
                        raise BackupError("the Atlas database is not in this backup")
                    res |= turn_off_connections(res["restored_vault_root"], res["anythingllm_db_path"])
                    # Every restore closes them already.
                    res["turned_off"]["outside_access"] += len(res["closed_to_other_apps"])
                self._send_json(HTTPStatus.OK, res)
                return

            if path == "/media/process-reel":
                self._handle_process_reel(body)
                return

            if path == "/media/process-podcast":
                self._handle_process_podcast(body)
                return

            if path == "/podcast/probe":
                sound = self._sound_file(body)
                podcast_audio.need_speech_model()
                self._send_json(HTTPStatus.OK, podcast_audio.probe(sound))
                return

            if path == "/podcast/transcribe":
                self._handle_podcast_transcribe(self._sound_file(body))
                return

            if path == "/podcast/save":
                self._handle_podcast_save(body)
                return

            if path == "/podcast/discard":
                self._send_json(HTTPStatus.OK, {"discarded": self._discard_podcast(body.get("workspace"), body.get("source_id"))})
                return

            if path == "/voice/transcribe":
                self._send_json(HTTPStatus.OK, voice_stt.transcribe_recording(body.get("audio_base64")))
                return

            if path == "/inbox/configure":
                res = self.cfg.inbox.configure(
                    folders=body.get("folders"),
                    add_folder=body.get("add_folder"),
                    default_workspace=body.get("default_workspace"),
                    enabled=body.get("enabled"),
                    allow_network=body.get("allow_network"),
                    use_vision=body.get("use_vision"),
                    include_default_inbox=bool(body.get("include_default_inbox", True)),
                )
                self._send_json(HTTPStatus.OK, res)
                return

            if path == "/inbox/scan":
                res = self.cfg.inbox.scan_once(
                    allow_network=body.get("allow_network"),
                    use_vision=body.get("use_vision"),
                    ollama_url=body.get("ollama_url") or self.cfg.ollama_url,
                )
                self._send_json(HTTPStatus.OK, res)
                return

            if path == "/inbox/cloud-config":
                res = save_cloud_config(
                    self.cfg.vault,
                    relay_url=body.get("relay_url"),
                    bearer_token=body.get("bearer_token"),
                    target_workspace=body.get("target_workspace"),
                    enabled=body.get("enabled"),
                    auto_purge=body.get("auto_purge"),
                    clear_token=bool(body.get("clear_token", False)),
                    allow_loopback=self.cfg.allow_loopback_cloud_relay,
                )
                self._send_json(HTTPStatus.OK, res)
                return

            if path == "/inbox/sync-cloud":
                res = sync_cloud_inbox(
                    self.cfg.vault,
                    ollama_url=body.get("ollama_url") or self.cfg.ollama_url,
                    target_workspace=body.get("target_workspace") or body.get("workspace"),
                    vision_model=str(body.get("vision_model") or "qwen3-vl:4b"),
                    summary_model=str(body.get("summary_model") or "qwen3:4b-instruct"),
                    stt_model=str(body.get("stt_model") or "tiny"),
                    enable_stt=bool(body.get("enable_stt", True)),
                    enrich_github=bool(body.get("enrich_github", True)),
                    create_repo_cards=bool(body.get("create_repo_cards", True)),
                    keep_alive=str(body.get("keep_alive") or "2m"),
                    purge=body.get("purge"),
                    allow_loopback=self.cfg.allow_loopback_cloud_relay,
                )
                self._send_json(HTTPStatus.OK, res)
                return

            if path == "/analyst/reindex":
                res = reindex_workspace(
                    self.cfg.vault,
                    workspace=body.get("workspace"),
                    use_ollama=bool(body.get("use_ollama", False)),
                    ollama_url=body.get("ollama_url") or self.cfg.ollama_url,
                )
                self._send_json(HTTPStatus.OK, res)
                return

            if path == "/analyst/frequency":
                workspace = body.get("workspace")
                if not workspace:
                    raise ValueError("workspace is required")
                res = query_frequency(
                    self.cfg.vault,
                    workspace,
                    source_types=body.get("source_types"),
                    date_from=body.get("date_from"),
                    date_to=body.get("date_to"),
                    kind=str(body.get("kind") or "technique"),
                    rank_by=str(body.get("rank_by") or "client"),
                    extra_workspaces=body.get("extra_workspaces"),
                )
                self._send_json(HTTPStatus.OK, res)
                return

            if path == "/analyst/extract-table":
                workspace = body.get("workspace")
                if not workspace:
                    raise ValueError("workspace is required")
                res = extract_table(
                    self.cfg.vault,
                    workspace,
                    source_types=body.get("source_types"),
                    date_from=body.get("date_from"),
                    date_to=body.get("date_to"),
                    kind=str(body.get("kind") or "offer"),
                    keyword=body.get("keyword"),
                )
                self._send_json(HTTPStatus.OK, res)
                return

            if path == "/analyst/cross-reference":
                source_workspace = body.get("source_workspace")
                source_filename = body.get("source_filename")
                target_workspace = body.get("target_workspace")
                if not source_workspace or not source_filename or not target_workspace:
                    raise ValueError("source_workspace, source_filename, and target_workspace are required")
                res = cross_reference(
                    self.cfg.vault,
                    source_workspace,
                    source_filename,
                    target_workspace,
                    target_source_types=body.get("target_source_types"),
                    query_terms=body.get("query_terms"),
                )
                self._send_json(HTTPStatus.OK, res)
                return

            if path == "/analyst/breakdown":
                workspace = body.get("workspace")
                filename = body.get("filename")
                if not workspace or not filename:
                    raise ValueError("workspace and filename are required")
                res = breakdown_source(self.cfg.vault, workspace, filename)
                self._send_json(HTTPStatus.OK, res)
                return

            self._send_error_json(HTTPStatus.NOT_FOUND, "endpoint not found", code="not_found")
        except NoSpace as exc:
            self._send_error_json(HTTPStatus.INSUFFICIENT_STORAGE, str(exc), code="no_space")
        except (ICMVaultError, ParserError, MediaWorkerError, BackupError, InboxWatcherError, AnalystEngineError, CloudSyncError, ValueError) as exc:
            status = (
                HTTPStatus.NOT_FOUND
                if isinstance(exc, (ICMVaultError, AnalystEngineError))
                and ("not found" in str(exc).lower() or "does not exist" in str(exc).lower())
                else HTTPStatus.BAD_REQUEST
            )
            self._send_error_json(status, str(exc), code=type(exc).__name__)
        except Exception as exc:
            if isinstance(exc, OSError) and exc.errno == errno.ENOSPC:
                self._send_error_json(HTTPStatus.INSUFFICIENT_STORAGE, "the disk is full", code="no_space")
                return
            self._send_error_json(
                HTTPStatus.INTERNAL_SERVER_ERROR,
                f"internal server error: {type(exc).__name__}",
                code="internal_error",
            )

    @staticmethod
    def _sound_file(body: dict[str, Any]) -> Path:
        path = Path(str(body.get("file_path") or ""))
        if path.is_symlink() or not path.is_file():
            raise ValueError("file_path must point to an existing regular file")
        return path

    def _handle_podcast_transcribe(self, path: Path) -> None:
        """Sends each line of text as soon as it is there. When the caller goes away, the work stops at the next line."""
        self.close_connection = True
        self.send_response(HTTPStatus.OK)
        self._send_common_headers()
        self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
        self.end_headers()

        def send(item: dict[str, Any]) -> None:
            self.wfile.write((json.dumps(item, ensure_ascii=False) + "\n").encode("utf-8"))

        try:
            for item in podcast_audio.transcribe(path):
                send(item)
        except ConnectionError:
            return  # stopped by the user
        except Exception as exc:
            # Too late for a status code: the answer has already started.
            message = str(exc) if isinstance(exc, podcast_audio.PodcastError) else "Atlas could not turn this recording into text."
            try:
                send({"error": message})
            except ConnectionError:
                return

    def _discard_podcast(self, workspace: Any, source_id: Any) -> bool:
        gone = self.cfg.vault.discard_original(workspace, source_id)
        forget_document(self.cfg.vault, workspace, source_id)
        return gone

    def _handle_podcast_save(self, body: dict[str, Any]) -> None:
        """Stores the recording and its text together. When a step fails, a new recording is taken back."""
        vault, workspace, markdown = self.cfg.vault, body.get("workspace"), str(body.get("markdown") or "")
        if not markdown.strip():
            raise ValueError("markdown is required")
        stored = vault.store_original(workspace, filename=body.get("filename"), source_path=self._sound_file(body),
                                      canonical_url=body.get("canonical_url"))
        source = stored["source"]
        slug, source_id = source["workspace"], source["source_id"]
        facts = {"doc_type": "podcast", "source_type": "podcast"}
        try:
            parsed = vault.save_parsed_markdown(slug, source_id=source_id, markdown=markdown, parser_used="podcast", parser_tier="media",
                                                locators=body.get("locators") or [], extra_frontmatter=facts)
            extract_and_index_document(vault, slug, source["original_filename"], parsed["markdown"], metadata={
                "source_id": source_id, "source_type": "podcast", "original_filename": source["original_filename"],
                "parsed_filename": parsed["parsed_filename"]})
        except Exception:
            if not stored["deduplicated"]:
                self._discard_podcast(slug, source_id)
            raise
        self._send_json(HTTPStatus.OK, {
            "source_id": source_id, "workspace": slug, "sha256": source["sha256"], "deduplicated": stored["deduplicated"],
            "original_filename": source["original_filename"], "stored_filename": source["stored_filename"]})

    def _handle_ingest_file(self, body: dict[str, Any]) -> None:
        workspace = body.get("workspace")
        if not workspace:
            raise ValueError("workspace is required")

        file_path_raw = body.get("file_path")
        content_b64 = body.get("content_base64")
        content_text = body.get("content_text")
        filename = body.get("filename")

        if file_path_raw:
            src_path = Path(str(file_path_raw))
            if src_path.is_symlink() or not src_path.is_file():
                raise ValueError("file_path must point to an existing regular file")
            resolved_name = filename or src_path.name
            stored = self.cfg.vault.store_original(
                workspace,
                filename=resolved_name,
                source_path=src_path,
                source_id=body.get("source_id"),
                canonical_url=body.get("canonical_url"),
            )
        elif content_b64 is not None:
            if not filename:
                raise ValueError("filename is required when supplying content_base64")
            try:
                raw_bytes = base64.b64decode(str(content_b64), validate=True)
            except Exception:
                raise ValueError("content_base64 is not valid base64") from None
            stored = self.cfg.vault.store_original(
                workspace,
                filename=filename,
                content_bytes=raw_bytes,
                source_id=body.get("source_id"),
                canonical_url=body.get("canonical_url"),
            )
        elif content_text is not None:
            if not filename:
                raise ValueError("filename is required when supplying content_text")
            stored = self.cfg.vault.store_original(
                workspace,
                filename=filename,
                content_bytes=str(content_text).encode("utf-8"),
                source_id=body.get("source_id"),
                canonical_url=body.get("canonical_url"),
            )
        else:
            raise ValueError("provide file_path, content_base64, or content_text")

        source = stored["source"]
        source_id = source["source_id"]
        orig_path: Path = stored["original_path"]
        ws_slug = source["workspace"]

        # Reuse existing parsed markdown on dedup unless force_reparse=True
        if stored["deduplicated"] and not body.get("force_reparse", False):
            existing_md = self.cfg.vault.get_parsed_markdown(ws_slug, source_id)
            if existing_md is not None:
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "source_id": source_id,
                        "workspace": ws_slug,
                        "sha256": source["sha256"],
                        "byte_size": source["byte_size"],
                        "deduplicated": True,
                        "original_filename": source["original_filename"],
                        "stored_filename": source["stored_filename"],
                        "original_url": stored["original_url"],
                        "thumbnail_filename": source.get("thumbnail_filename"),
                        "thumbnail_url": source.get("thumbnail_url"),
                        "parsed_filename": source.get("parsed_filename"),
                        "relative_parsed_path": source.get("relative_parsed_path"),
                        "parser_used": source.get("parser_used"),
                        "fallback_used": bool(source.get("fallback_used", False)),
                        "page_count": source.get("physical_pages"),
                        "locators": source.get("locators") or [],
                        "markdown": existing_md,
                        "metadata": source,
                    },
                )
                return

        ext = orig_path.suffix.lower()
        if ext in VIDEO_EXTS:
            frames_dir = (
                self.cfg.vault.vault_root
                / "workspaces"
                / ws_slug
                / "02-parsed"
                / f"{source_id}_frames"
            )
            stored_stem = Path(source["stored_filename"]).stem
            poster_filename = sanitize_filename(f"{stored_stem}-poster.jpg")
            originals_dir = _confine_path(
                self.cfg.vault.vault_root / "workspaces" / ws_slug / "01-originals",
                self.cfg.vault.vault_root,
            )
            poster_path = _confine_path(originals_dir / poster_filename, self.cfg.vault.vault_root)
            poster_url = f"/originals/{ws_slug}/{poster_filename}"

            reel_res = process_reel(
                orig_path,
                frames_out_dir=frames_dir,
                poster_out_path=poster_path,
                thumbnail_url=poster_url,
                scene_threshold=float(body.get("scene_threshold", 0.3)),
                max_frames=int(body.get("max_frames", 12)),
                ollama_url=body.get("ollama_url") or self.cfg.ollama_url,
                vision_model=str(body.get("vision_model") or "qwen3-vl:4b"),
                summary_model=str(body.get("summary_model") or "qwen3:4b-instruct"),
                stt_model=str(body.get("stt_model") or "tiny"),
                enable_stt=bool(body.get("enable_stt", True)),
                enrich_github=bool(body.get("enrich_github", True)),
                keep_alive=str(body.get("keep_alive") or "2m"),
                caption=body.get("caption"),
                canonical_url=body.get("canonical_url"),
            )
            repo_cards = []
            if bool(body.get("create_repo_cards", True)) and reel_res.get("github_repos"):
                repo_cards = write_repo_cards_to_vault(
                    self.cfg.vault,
                    ws_slug,
                    reel_res["github_repos"],
                    source_reel_filename=source["stored_filename"],
                    source_reel_id=source_id,
                )
            parsed = self.cfg.vault.save_parsed_markdown(
                ws_slug,
                source_id=source_id,
                markdown=reel_res["markdown"],
                parser_used=f"media_worker:{reel_res['extraction_mode']}",
                parser_tier="media",
                fallback_used=(reel_res["extraction_mode"] == "uniform_fallback"),
                locators=reel_res["locators"],
                thumbnail_filename=reel_res.get("thumbnail_filename"),
                thumbnail_url=reel_res.get("thumbnail_url"),
                extra_frontmatter={
                    "doc_type": "reel",
                    "source_type": str(body.get("source_type") or "saved_reel"),
                    "silent_clip": reel_res["silent_clip"],
                    "extraction_mode": reel_res["extraction_mode"],
                    "scene_cuts_detected": reel_res["scene_cuts_detected"],
                    "vision_status": reel_res["vision_status"],
                    "stt_status": reel_res["stt_status"],
                    "lessons_status": reel_res["lessons_status"],
                    "github_repos": [r["full_name"] for r in (reel_res.get("github_repos") or [])],
                    **({"doc_date": body["doc_date"]} if body.get("doc_date") else {}),
                    **({"client_or_entity": body["client_or_entity"]} if body.get("client_or_entity") else {}),
                },
            )
            extract_and_index_document(
                self.cfg.vault,
                ws_slug,
                source["original_filename"],
                parsed["markdown"],
                metadata={
                    "source_id": source_id,
                    "source_type": str(body.get("source_type") or "saved_reel"),
                    "doc_date": body.get("doc_date"),
                    "client_or_entity": body.get("client_or_entity"),
                    "original_filename": source["original_filename"],
                    "parsed_filename": parsed["parsed_filename"],
                },
            )
            self._send_json(
                HTTPStatus.OK,
                {
                    "source_id": source_id,
                    "workspace": ws_slug,
                    "sha256": source["sha256"],
                    "byte_size": source["byte_size"],
                    "deduplicated": stored["deduplicated"],
                    "original_filename": source["original_filename"],
                    "stored_filename": source["stored_filename"],
                    "original_url": stored["original_url"],
                    "thumbnail_filename": reel_res.get("thumbnail_filename"),
                    "thumbnail_url": reel_res.get("thumbnail_url"),
                    "parsed_filename": parsed["parsed_filename"],
                    "relative_parsed_path": parsed["relative_parsed_path"],
                    "parser_used": f"media_worker:{reel_res['extraction_mode']}",
                    "parser_tier": "media",
                    "fallback_used": (reel_res["extraction_mode"] == "uniform_fallback"),
                    "page_count": None,
                    "locators": reel_res["locators"],
                    "stt_status": reel_res["stt_status"],
                    "transcript_language": reel_res.get("transcript_language"),
                    "lessons_status": reel_res["lessons_status"],
                    "github_repos": reel_res.get("github_repos") or [],
                    "repo_cards": repo_cards,
                    "markdown": parsed["markdown"],
                    "metadata": {
                        **parsed["source"],
                        "silent_clip": reel_res["silent_clip"],
                        "extraction_mode": reel_res["extraction_mode"],
                        "scene_cuts_detected": reel_res["scene_cuts_detected"],
                        "vision_status": reel_res["vision_status"],
                        "stt_status": reel_res["stt_status"],
                        "lessons_status": reel_res["lessons_status"],
                    },
                },
            )
            return

        if ext in AUDIO_EXTS:
            pod_res = process_audio_podcast(
                orig_path,
                stt_model=str(body.get("stt_model") or "tiny"),
                enable_stt=bool(body.get("enable_stt", True)),
                chunk_window_s=float(body.get("chunk_window_s", 45.0)),
                ollama_url=body.get("ollama_url") or self.cfg.ollama_url,
                summary_model=str(body.get("summary_model") or "qwen3:4b-instruct"),
                keep_alive=str(body.get("keep_alive") or "2m"),
                caption=body.get("caption"),
                canonical_url=body.get("canonical_url"),
                supplied_transcript=body.get("supplied_transcript"),
            )
            resolved_st = str(body.get("source_type") or "podcast").strip() or "podcast"
            extra_fm_audio: dict[str, Any] = {
                "doc_type": "podcast",
                "source_type": resolved_st,
                "extraction_mode": "audio_only",
                "stt_status": pod_res["stt_status"],
                "synthesis_status": pod_res["synthesis_status"],
                "duration_s": pod_res["probe"].get("duration_s", 0.0),
            }
            if pod_res.get("transcript_language"):
                extra_fm_audio["transcript_language"] = pod_res["transcript_language"]
            if body.get("doc_date"):
                extra_fm_audio["doc_date"] = str(body["doc_date"]).strip()
            if body.get("client_or_entity"):
                extra_fm_audio["client_or_entity"] = str(body["client_or_entity"]).strip()

            parsed = self.cfg.vault.save_parsed_markdown(
                ws_slug,
                source_id=source_id,
                markdown=pod_res["markdown"],
                parser_used="media_worker:audio_podcast",
                parser_tier="media",
                fallback_used=False,
                locators=pod_res["locators"],
                extra_frontmatter=extra_fm_audio,
            )
            extract_and_index_document(
                self.cfg.vault,
                ws_slug,
                source["original_filename"],
                parsed["markdown"],
                metadata={
                    "source_id": source_id,
                    "source_type": resolved_st,
                    "doc_date": body.get("doc_date"),
                    "client_or_entity": body.get("client_or_entity"),
                    "original_filename": source["original_filename"],
                    "parsed_filename": parsed["parsed_filename"],
                },
            )
            self._send_json(
                HTTPStatus.OK,
                {
                    "source_id": source_id,
                    "workspace": ws_slug,
                    "sha256": source["sha256"],
                    "byte_size": source["byte_size"],
                    "deduplicated": stored["deduplicated"],
                    "original_filename": source["original_filename"],
                    "stored_filename": source["stored_filename"],
                    "original_url": stored["original_url"],
                    "parsed_filename": parsed["parsed_filename"],
                    "relative_parsed_path": parsed["relative_parsed_path"],
                    "parser_used": "media_worker:audio_podcast",
                    "parser_tier": "media",
                    "doc_type": "podcast",
                    "source_type": resolved_st,
                    "extraction_mode": "audio_only",
                    "frames": [],
                    "stt_status": pod_res["stt_status"],
                    "transcript_language": pod_res.get("transcript_language"),
                    "synthesis_status": pod_res["synthesis_status"],
                    "locators": pod_res["locators"],
                    "markdown": parsed["markdown"],
                    "metadata": {**parsed["source"], **extra_fm_audio},
                },
            )
            return

        prefer_parser = str(body.get("prefer_parser") or "auto")
        parse_res = parse_document(
            orig_path,
            prefer_parser=prefer_parser,
            use_vision=bool(body.get("use_vision", False)),
            ollama_url=body.get("ollama_url") or self.cfg.ollama_url,
            vision_model=str(body.get("vision_model") or "qwen3-vl:4b"),
            source_type=body.get("source_type"),
        )
        extra_fm: dict[str, Any] = {}
        if parse_res.metadata.get("doc_type"):
            extra_fm["doc_type"] = parse_res.metadata["doc_type"]
        if body.get("source_type"):
            extra_fm["source_type"] = str(body["source_type"]).strip()
        elif parse_res.metadata.get("source_type"):
            extra_fm["source_type"] = parse_res.metadata["source_type"]
        if body.get("doc_date"):
            extra_fm["doc_date"] = str(body["doc_date"]).strip()
        if body.get("client_or_entity"):
            extra_fm["client_or_entity"] = str(body["client_or_entity"]).strip()

        parsed = self.cfg.vault.save_parsed_markdown(
            ws_slug,
            source_id=source_id,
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
            self.cfg.vault,
            ws_slug,
            source["original_filename"],
            parsed["markdown"],
            metadata={
                "source_id": source_id,
                "original_filename": source["original_filename"],
                "parsed_filename": parsed["parsed_filename"],
                **extra_fm,
            },
        )
        self._send_json(
            HTTPStatus.OK,
            {
                "source_id": source_id,
                "workspace": ws_slug,
                "sha256": source["sha256"],
                "byte_size": source["byte_size"],
                "deduplicated": stored["deduplicated"],
                "original_filename": source["original_filename"],
                "stored_filename": source["stored_filename"],
                "original_url": stored["original_url"],
                "parsed_filename": parsed["parsed_filename"],
                "relative_parsed_path": parsed["relative_parsed_path"],
                "parser_used": parse_res.parser_used,
                "parser_tier": parse_res.parser_tier,
                "fallback_used": parse_res.fallback_used,
                "fallback_reason": parse_res.fallback_reason,
                "page_count": parse_res.page_count,
                "locators": parse_res.locators,
                "warnings": parse_res.warnings,
                "markdown": parsed["markdown"],
                "metadata": {**parsed["source"], **parse_res.metadata, **extra_fm},
            },
        )

    def _handle_process_reel(self, body: dict[str, Any]) -> None:
        workspace = body.get("workspace")
        if not workspace:
            raise ValueError("workspace is required")
        result = process_reel_to_vault(
            self.cfg.vault,
            workspace,
            file_path=body.get("file_path"),
            url=body.get("url"),
            allow_network=bool(body.get("allow_network", False)),
            scene_threshold=float(body.get("scene_threshold", 0.3)),
            min_scene_frames=int(body.get("min_scene_frames", 2)),
            interval_s=float(body.get("interval_s", 2.0)),
            max_frames=int(body.get("max_frames", 12)),
            ollama_url=body.get("ollama_url") or self.cfg.ollama_url,
            vision_model=str(body.get("vision_model") or "qwen3-vl:4b"),
            summary_model=str(body.get("summary_model") or "qwen3:4b-instruct"),
            stt_model=str(body.get("stt_model") or "tiny"),
            enable_stt=bool(body.get("enable_stt", True)),
            enrich_github=bool(body.get("enrich_github", True)),
            create_repo_cards=bool(body.get("create_repo_cards", True)),
            keep_alive=str(body.get("keep_alive") or "2m"),
            caption=body.get("caption"),
            supplied_transcript=body.get("supplied_transcript"),
        )
        extract_and_index_document(
            self.cfg.vault,
            result["workspace"],
            result["original_filename"],
            result["markdown"],
            metadata={
                "source_id": result["source_id"],
                "source_type": str(body.get("source_type") or "saved_reel"),
                "doc_date": body.get("doc_date"),
                "client_or_entity": body.get("client_or_entity"),
                "original_filename": result["original_filename"],
                "parsed_filename": f"{result['source_id']}.md",
            },
        )
        self._send_json(HTTPStatus.OK, result)

    def _handle_process_podcast(self, body: dict[str, Any]) -> None:
        workspace = body.get("workspace")
        file_path = body.get("file_path")
        if not workspace or not file_path:
            raise ValueError("workspace and file_path are required")
        result = process_audio_podcast_to_vault(
            self.cfg.vault,
            workspace,
            file_path=file_path,
            source_type=str(body.get("source_type") or "podcast"),
            doc_date=body.get("doc_date"),
            client_or_entity=body.get("client_or_entity"),
            stt_model=str(body.get("stt_model") or "tiny"),
            enable_stt=bool(body.get("enable_stt", True)),
            chunk_window_s=float(body.get("chunk_window_s", 45.0)),
            ollama_url=body.get("ollama_url") or self.cfg.ollama_url,
            summary_model=str(body.get("summary_model") or "qwen3:4b-instruct"),
            keep_alive=str(body.get("keep_alive") or "2m"),
            caption=body.get("caption"),
            canonical_url=body.get("canonical_url"),
            supplied_transcript=body.get("supplied_transcript"),
        )
        extract_and_index_document(
            self.cfg.vault,
            result["workspace"],
            result["original_filename"],
            result["markdown"],
            metadata={
                "source_id": result["source_id"],
                "source_type": result["source_type"],
                "doc_date": body.get("doc_date"),
                "client_or_entity": body.get("client_or_entity"),
                "original_filename": result["original_filename"],
                "parsed_filename": result["parsed_filename"],
            },
        )
        self._send_json(HTTPStatus.OK, result)


def create_server(
    *,
    host: str = DEFAULT_HOST,
    port: int = DEFAULT_PORT,
    vault_root: Path | str | None = None,
    ollama_url: str | None = None,
    backup_root: Path | str | None = None,
    restore_root: Path | str | None = None,
    allow_loopback_cloud_relay: bool | None = None,
) -> SidecarHTTPServer:
    cfg = SidecarConfig(
        vault_root=vault_root,
        ollama_url=ollama_url,
        backup_root=backup_root,
        restore_root=restore_root,
        allow_loopback_cloud_relay=allow_loopback_cloud_relay,
    )
    return SidecarHTTPServer((host, int(port)), cfg)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Atlas ICM Vault & Ingestion Sidecar HTTP Server")
    parser.add_argument("--host", default=DEFAULT_HOST, help="Loopback bind host (default 127.0.0.1)")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help="Port (default 8795)")
    parser.add_argument("--vault-root", default=None, help="ICM vault root directory (default .local/atlas-vault)")
    parser.add_argument("--ollama-url", default=None, help="Optional loopback Ollama URL (e.g. http://127.0.0.1:11434)")
    parser.add_argument("--backup-root", default=None, help="Backup folder (default ATLAS_BACKUP_DIR or backups beside the vault)")
    parser.add_argument("--restore-root", default=None, help="Second folder in which backups may be unpacked")
    args = parser.parse_args(argv)

    try:
        server = create_server(
            host=args.host,
            port=args.port,
            vault_root=args.vault_root,
            ollama_url=args.ollama_url,
            backup_root=args.backup_root,
            restore_root=args.restore_root,
        )
    except OSError as error:
        # An error with a file name is about the vault, not about the port.
        if error.filename or error.errno not in (errno.EADDRINUSE, errno.EACCES):
            raise
        print(
            f"Port {args.port} is already in use, probably by an Atlas that already runs. This second file service was not started.",
            file=sys.stderr,
        )
        return 1
    actual_host, actual_port = server.server_address[:2]
    print(
        json.dumps(
            {
                "status": "listening",
                "url": f"http://{actual_host}:{actual_port}",
                "vault_root": str(server.config.vault.vault_root),
            }
        ),
        flush=True,
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
