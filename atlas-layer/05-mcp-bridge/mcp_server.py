"""Atlas 24/7 Agent & OpenAI ChatGPT Dots MCP Bridge (Feature #12).

Standards-compliant Model Context Protocol (MCP) JSON-RPC 2.0 server built on
pure Python 3.11+ standard library (zero external dependencies, cross-platform
Windows + macOS Apple Silicon + Linux).

Transports:
  1. ``stdio`` (default ``--mode local``):
     Newline-delimited JSON-RPC 2.0 over stdin/stdout for 100% local 24/7 agents
     (Hermes, Claude Code, Cursor, Codex) with zero network exposure.
  2. ``http`` (default ``--mode cloud`` on ``127.0.0.1:8796/mcp``):
     MCP Streamable HTTP / SSE transport with mandatory ``Authorization: Bearer``
     authentication in cloud mode for OpenAI ChatGPT Dots via custom MCP server
     + ``openai/tunnel-client``, Tailscale, or Cloudflare Tunnel.

Security & ICM Progressive-Disclosure Guarantees:
  - Strict loopback bind (``127.0.0.1`` / ``localhost``) and loopback-only
    upstreams (ICM Sidecar ``127.0.0.1:8795`` & AnythingLLM ``127.0.0.1:3001``).
  - Fail-closed ``cloud_mcp_allowed`` gate checked BEFORE calling AnythingLLM or
    sidecar write endpoints. In ``cloud`` mode, workspaces with
    ``cloud_mcp_allowed != true`` are hidden from ``atlas_read_vault_map`` and
    ``atlas_list_workspaces``, and return ``403`` / ``CLOUD_MCP_DENIED`` on
    ``atlas_read_workspace_context``, ``atlas_search``, ``atlas_ask``, and
    ``atlas_save_item``.
  - Single-workspace scope enforcement: zero cross-workspace mixing.
  - Local filesystem path exfiltration guard: ``cloud`` mode rejects host
    ``file_path`` ingestion in ``atlas_save_item``.
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
from datetime import datetime, timezone
import errno
import hmac
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import secrets
import socket
import sys
import threading
from typing import Any, TextIO
import urllib.error
from urllib.parse import parse_qs, quote, urlsplit
import urllib.request

SERVER_NAME = "atlas-mcp-bridge"
SERVER_VERSION = "0.1.0"
PROTOCOL_VERSION = "2025-03-26"
SUPPORTED_PROTOCOL_VERSIONS: tuple[str, ...] = ("2025-03-26", "2024-11-05")

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8796
DEFAULT_SIDECAR_URL = "http://127.0.0.1:8795"
DEFAULT_ANYTHINGLLM_URL = "http://127.0.0.1:3001"

_LOOPBACK_HOSTS: frozenset[str] = frozenset({"127.0.0.1", "localhost", "::1"})
_ALLOWED_BIND_HOSTS: frozenset[str] = frozenset({"127.0.0.1", "localhost"})
_SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,62}$")
_RESERVED_NAMES: frozenset[str] = frozenset(
    {"CON", "PRN", "AUX", "NUL"}
    | {f"{prefix}{n}" for prefix in ("COM", "LPT") for n in range(1, 10)}
)
_PAGE_MARKER_RE = re.compile(r"<!--\s*page\s*:\s*(\d+)\s*-->", re.IGNORECASE)
_VISUAL_TS_RE = re.compile(r"\[visual\s+(\d+(?:\.\d+)?)s\]", re.IGNORECASE)
_VIDEO_EXTS: frozenset[str] = frozenset({".mp4", ".mov", ".webm", ".mkv", ".m4v"})
_REEL_HOST_SUBSTRINGS: tuple[str, ...] = (
    "instagram.com",
    "instagr.am",
    "tiktok.com",
    "youtube.com",
    "youtu.be",
    "vimeo.com",
    "dailymotion.com",
    "facebook.com/reel",
    "fb.watch",
)
_MAX_HTTP_BODY_BYTES = 10 * 1024 * 1024  # 10 MB cap for MCP JSON-RPC requests
_MAX_TOP_N = 20
_VALID_MODES: frozenset[str] = frozenset({"local", "cloud"})
_VALID_ASK_MODES: frozenset[str] = frozenset({"query", "chat"})
_VALID_SAVE_KINDS: frozenset[str] = frozenset(
    {"auto", "reel", "video", "file", "note", "text", "url"}
)


class MCPBridgeError(Exception):
    """Base metadata-safe error raised by AtlasMCPBridge."""

    def __init__(self, message: str, *, code: str = "BRIDGE_ERROR", status: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.code = code
        self.status = status


NOT_OPEN = "This workspace is not open to other apps. You can open it in Settings, Privacy and backup."


class ScopeDeniedError(MCPBridgeError):
    """Raised when fail-closed ICM workspace scope or cloud_mcp_allowed denies access."""

    def __init__(
        self,
        message: str,
        *,
        workspace: str | None = None,
        code: str = "CLOUD_MCP_DENIED",
        status: int = 403,
    ) -> None:
        super().__init__(message, code=code, status=status)
        self.workspace = workspace


class UpstreamError(MCPBridgeError):
    """Raised when loopback sidecar or AnythingLLM returns an error."""

    def __init__(
        self,
        message: str,
        *,
        upstream: str = "upstream",
        code: str = "UPSTREAM_ERROR",
        status: int = 502,
    ) -> None:
        super().__init__(message, code=code, status=status)
        self.upstream = upstream


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def validate_loopback_url(url: str, label: str) -> str:
    """Strictly validate that an upstream service URL points to loopback only."""
    if not isinstance(url, str) or not url.strip():
        raise ValueError(f"{label} must be a non-empty loopback URL")
    parsed = urlsplit(url.strip())
    if parsed.scheme not in {"http", "https"}:
        raise ValueError(f"{label} must use http or https scheme")
    host = (parsed.hostname or "").lower()
    if host not in _LOOPBACK_HOSTS:
        raise ValueError(
            f"{label} refuses non-loopback host {host!r}; use 127.0.0.1 or localhost"
        )
    return url.strip().rstrip("/")


def validate_workspace_slug(slug: object) -> str:
    """Validate an ICM workspace slug (lowercase alphanumeric, hyphen, underscore)."""
    if not isinstance(slug, str) or not slug.strip():
        raise MCPBridgeError(
            "workspace must be a non-empty string", code="INVALID_WORKSPACE", status=400
        )
    clean = slug.strip().lower()
    if not _SLUG_RE.fullmatch(clean) or clean.upper() in _RESERVED_NAMES:
        raise MCPBridgeError(
            "workspace slug must match ^[a-z0-9][a-z0-9_-]{0,62}$ and avoid reserved names",
            code="INVALID_WORKSPACE",
            status=400,
        )
    return clean


def _slugify_filename(title: str, default_stem: str = "mcp-item") -> str:
    raw = re.sub(r"[^A-Za-z0-9._-]+", "-", (title or "").strip()).strip("._-")
    if not raw:
        raw = default_stem
    if len(raw) > 80:
        raw = raw[:80].rstrip("._-") or default_stem
    if not raw.lower().endswith(".md"):
        raw = f"{raw}.md"
    return raw


def _is_http_url(value: str) -> bool:
    parsed = urlsplit(value.strip())
    return parsed.scheme in {"http", "https"} and bool(parsed.netloc)


def _is_reel_or_video_url(value: str) -> bool:
    if not _is_http_url(value):
        return False
    parsed = urlsplit(value.strip())
    host_and_path = f"{(parsed.hostname or '').lower()}{parsed.path.lower()}"
    if any(ext in parsed.path.lower() and parsed.path.lower().endswith(ext) for ext in _VIDEO_EXTS):
        return True
    for marker in _REEL_HOST_SUBSTRINGS:
        if marker in host_and_path:
            # For instagram, match reels/posts/tv; for youtube, shorts/watch/youtu.be; etc.
            if marker == "instagram.com":
                if any(seg in parsed.path.lower() for seg in ("/reel/", "/reels/", "/p/", "/tv/")):
                    return True
                continue
            if marker == "youtube.com":
                if any(seg in parsed.path.lower() for seg in ("/shorts/", "/watch")):
                    return True
                continue
            return True
    return False


def _looks_like_local_path(value: str) -> bool:
    text = value.strip()
    if not text or "\n" in text or "\r" in text or _is_http_url(text):
        return False
    # Windows drive letter, UNC path, POSIX absolute path, or explicit relative path
    if re.match(r"^[A-Za-z]:[\\/]", text) or text.startswith(("\\\\", "/", "./", "../", ".\\", "..\\")):
        return True
    return False


def _extract_markers(text: str) -> tuple[list[int], list[str]]:
    pages: list[int] = []
    seen_pages: set[int] = set()
    for match in _PAGE_MARKER_RE.finditer(text or ""):
        num = int(match.group(1))
        if num not in seen_pages:
            seen_pages.add(num)
            pages.append(num)
    visuals: list[str] = []
    seen_vis: set[str] = set()
    for match in _VISUAL_TS_RE.finditer(text or ""):
        ts = f"{match.group(1)}s"
        if ts not in seen_vis:
            seen_vis.add(ts)
            visuals.append(ts)
    return pages, visuals


def _render_filtered_cloud_map(workspaces: list[dict[str, Any]]) -> str:
    """Re-render ICM Layer 1 _map.md strictly from cloud_mcp_allowed=true workspaces.

    Private workspaces are completely omitted — neither their slugs, descriptions,
    nor aggregate private count appear in the rendered Markdown.
    """
    lines = [
        "---",
        'layer: "Layer 1 (Workspace Routing Map)"',
        "auto_maintained: true",
        "filtered_for_cloud_mcp: true",
        f'updated_at: {json.dumps(_utc_now())}',
        f"workspace_count: {len(workspaces)}",
        "---",
        "",
        "# Atlas ICM Workspace Routing Map (`_map.md` — Open Workspaces Only)",
        "",
        "> Only workspaces with `cloud_mcp_allowed: true` are listed.",
        "",
        "| Workspace | Isolated Scope | Cloud MCP Allowed | Originals | Parsed | Notes | Description |",
        "| :--- | :---: | :---: | ---: | ---: | ---: | :--- |",
    ]
    if not workspaces:
        lines.append(
            "| *(no cloud-enabled workspaces)* | — | — | 0 | 0 | 0 | "
            "Enable `cloud_mcp_allowed: true` on a workspace CONTEXT.md to expose it here |"
        )
    else:
        for ws in workspaces:
            iso = "true" if ws.get("isolated_scope", True) else "false"
            desc = str(ws.get("description") or "").replace("|", "\\|").replace("\n", " ")
            lines.append(
                f"| `{ws['workspace']}` | `{iso}` | `true` | "
                f"{int(ws.get('originals_count', 0))} | "
                f"{int(ws.get('parsed_count', 0))} | "
                f"{int(ws.get('notes_count', 0))} | {desc} |"
            )
    lines.append("")
    return "\n".join(lines)


def _summarize_workspace(ws: dict[str, Any]) -> dict[str, Any]:
    return {
        "workspace": str(ws.get("workspace") or ""),
        "isolated_scope": bool(ws.get("isolated_scope", True)),
        "cloud_mcp_allowed": ws.get("cloud_mcp_allowed") is True,
        "description": str(ws.get("description") or ""),
        "originals_count": int(ws.get("originals_count") or 0),
        "parsed_count": int(ws.get("parsed_count") or 0),
        "notes_count": int(ws.get("notes_count") or 0),
        "pinned_references": list(ws.get("pinned_references") or []),
        "updated_at": str(ws.get("updated_at") or ""),
    }


def _http_json(
    method: str,
    url: str,
    payload: dict[str, Any] | None = None,
    *,
    headers: dict[str, str] | None = None,
    timeout: float = 60.0,
) -> tuple[int, dict[str, Any]]:
    """Loopback-safe JSON HTTP client bypassing system proxies."""
    req_headers: dict[str, str] = {"Accept": "application/json"}
    if headers:
        req_headers.update(headers)
    body_bytes: bytes | None = None
    if payload is not None:
        body_bytes = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        req_headers["Content-Type"] = "application/json; charset=utf-8"

    req = urllib.request.Request(url, data=body_bytes, headers=req_headers, method=method.upper())
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(req, timeout=float(timeout)) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            if not raw.strip():
                return int(resp.status), {}
            try:
                parsed = json.loads(raw)
            except json.JSONDecodeError:
                return int(resp.status), {"raw": raw}
            return int(resp.status), parsed if isinstance(parsed, dict) else {"data": parsed}
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(raw) if raw.strip() else {}
        except json.JSONDecodeError:
            parsed = {"raw": raw}
        return int(exc.code), parsed if isinstance(parsed, dict) else {"data": parsed}
    except (urllib.error.URLError, TimeoutError, socket.timeout, OSError) as exc:
        raise UpstreamError(
            f"failed to reach local upstream ({type(exc).__name__})",
            code="UPSTREAM_UNREACHABLE",
            status=503,
        ) from None


@dataclass
class BridgeConfig:
    """Configuration for AtlasMCPBridge."""

    sidecar_url: str = DEFAULT_SIDECAR_URL
    anythingllm_url: str = DEFAULT_ANYTHINGLLM_URL
    anythingllm_api_key: str | None = None
    key_file: Path | None = None  # the search key that Atlas makes, used when no API key is given
    mode: str = "local"  # "local" (stdio) or "cloud" (HTTP / ChatGPT Dots)
    auth_token: str | None = None
    require_auth: bool = False
    http_timeout_s: float = 120.0

    def __post_init__(self) -> None:
        self.sidecar_url = validate_loopback_url(self.sidecar_url, "sidecar_url")
        self.anythingllm_url = validate_loopback_url(self.anythingllm_url, "anythingllm_url")
        clean_mode = str(self.mode or "local").strip().lower()
        if clean_mode not in _VALID_MODES:
            raise ValueError(f"mode must be one of {sorted(_VALID_MODES)}")
        self.mode = clean_mode
        if self.anythingllm_api_key is not None:
            key = str(self.anythingllm_api_key).strip()
            self.anythingllm_api_key = key or None
        if self.auth_token is not None:
            tok = str(self.auth_token).strip()
            self.auth_token = tok or None
        if self.mode == "cloud":
            self.require_auth = True
        self.http_timeout_s = max(1.0, float(self.http_timeout_s))


TOOL_DEFINITIONS: tuple[dict[str, Any], ...] = (
    {
        "name": "atlas_read_vault_map",
        "description": (
            "Read Atlas ICM Layer 1 (_map.md) workspace routing table. "
            "Leaves out all workspaces with cloud_mcp_allowed=false "
            "before returning."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {},
            "additionalProperties": False,
        },
        "annotations": {
            "title": "Read Atlas Vault Map (ICM Layer 1)",
            "readOnlyHint": True,
            "destructiveHint": False,
            "idempotentHint": True,
            "openWorldHint": False,
        },
    },
    {
        "name": "atlas_read_workspace_context",
        "description": (
            "Read Atlas ICM Layer 2 (workspaces/<slug>/CONTEXT.md) contract, scope flags, "
            "description, counts, and pinned references for a single workspace. "
            "Fails closed (403) unless cloud_mcp_allowed=true."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "workspace": {
                    "type": "string",
                    "description": "Target ICM workspace slug (e.g. 'reference' or 'expert-arch-ux').",
                }
            },
            "required": ["workspace"],
            "additionalProperties": False,
        },
        "annotations": {
            "title": "Read Workspace Context (ICM Layer 2)",
            "readOnlyHint": True,
            "destructiveHint": False,
            "idempotentHint": True,
            "openWorldHint": False,
        },
    },
    {
        "name": "atlas_list_workspaces",
        "description": (
            "List allowed Atlas workspaces with scope metadata (isolated_scope, cloud_mcp_allowed, "
            "counts, description). Hides every workspace with cloud_mcp_allowed=false."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {},
            "additionalProperties": False,
        },
        "annotations": {
            "title": "List Allowed Atlas Workspaces",
            "readOnlyHint": True,
            "destructiveHint": False,
            "idempotentHint": True,
            "openWorldHint": False,
        },
    },
    {
        "name": "atlas_search",
        "description": (
            "Search a single Atlas workspace with a meaning-based search, returning grounded chunks "
            "and extracted page/visual-timestamp citations with zero cross-workspace mixing. "
            "Checks ICM cloud_mcp_allowed gate FIRST in cloud mode."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "workspace": {
                    "type": "string",
                    "description": "Single target workspace slug.",
                },
                "query": {
                    "type": "string",
                    "description": "Search query text.",
                },
                "top_n": {
                    "type": "integer",
                    "description": "Maximum number of grounded chunks to return (1-20, default 4).",
                    "default": 4,
                    "minimum": 1,
                    "maximum": 20,
                },
            },
            "required": ["workspace", "query"],
            "additionalProperties": False,
        },
        "annotations": {
            "title": "Search Single Atlas Workspace",
            "readOnlyHint": True,
            "destructiveHint": False,
            "idempotentHint": True,
            "openWorldHint": False,
        },
    },
    {
        "name": "atlas_ask",
        "description": (
            "Ask a grounded question against a single Atlas workspace with a chat "
            "(defaults to strict 'query' mode). Checks ICM cloud_mcp_allowed gate FIRST in cloud mode."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "workspace": {
                    "type": "string",
                    "description": "Single target workspace slug.",
                },
                "question": {
                    "type": "string",
                    "description": "Question to answer strictly from this workspace's sources.",
                },
                "mode": {
                    "type": "string",
                    "enum": ["query", "chat"],
                    "default": "query",
                    "description": "Workspace chat mode ('query' recommended for strict grounding).",
                },
            },
            "required": ["workspace", "question"],
            "additionalProperties": False,
        },
        "annotations": {
            "title": "Ask Single Atlas Workspace",
            "readOnlyHint": True,
            "destructiveHint": False,
            "idempotentHint": False,
            "openWorldHint": False,
        },
    },
    {
        "name": "atlas_save_item",
        "description": (
            "Save a video/reel URL, note, text snippet, URL, or local file (local mode only) into "
            "a single Atlas workspace via the ICM sidecar (/media/process-reel, /ingest/file, or "
            "/ingest/note) and immediately index parsed Markdown into Atlas (/api/v1/document/raw-text "
            "+ /update-embeddings). Checks ICM cloud_mcp_allowed gate FIRST in cloud mode."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "workspace": {
                    "type": "string",
                    "description": "Single target workspace slug.",
                },
                "content_or_url": {
                    "type": "string",
                    "description": "Raw text/note content, URL (article or reel/video), or local file path (local mode only).",
                },
                "kind": {
                    "type": "string",
                    "enum": ["auto", "reel", "video", "file", "note", "text", "url"],
                    "default": "auto",
                    "description": "Item type ('auto' detects reel/video URLs, local files, URLs, or text).",
                },
                "title": {
                    "type": "string",
                    "default": "",
                    "description": "Optional human-readable title.",
                },
                "note": {
                    "type": "string",
                    "default": "",
                    "description": "Optional user commentary saved alongside the item.",
                },
                "citations": {
                    "type": "array",
                    "description": "Optional citations array ([{source_id, locator}]) when saving a cited note to /ingest/note.",
                    "items": {
                        "type": "object",
                        "properties": {
                            "source_id": {"type": "string"},
                            "locator": {},
                            "source_sha256": {"type": "string"},
                        },
                        "required": ["source_id", "locator"],
                    },
                },
                "allow_network": {
                    "type": "boolean",
                    "default": False,
                    "description": "Explicit opt-in for cookie-free public reel download via sidecar yt-dlp.",
                },
            },
            "required": ["workspace", "content_or_url"],
            "additionalProperties": False,
        },
        "annotations": {
            "title": "Save & Index Item Into Atlas Workspace",
            "readOnlyHint": False,
            "destructiveHint": False,
            "idempotentHint": False,
            "openWorldHint": False,
        },
    },
)


class AtlasMCPBridge:
    """Core MCP tool dispatcher with ICM progressive disclosure and fail-closed scope gating."""

    def __init__(self, config: BridgeConfig) -> None:
        self.config = config
        self._tool_handlers = {
            "atlas_read_vault_map": self._tool_read_vault_map,
            "atlas_read_workspace_context": self._tool_read_workspace_context,
            "atlas_list_workspaces": self._tool_list_workspaces,
            "atlas_search": self._tool_search,
            "atlas_ask": self._tool_ask,
            "atlas_save_item": self._tool_save_item,
        }

    @property
    def is_cloud_mode(self) -> bool:
        return self.config.mode == "cloud"

    def _anythingllm_headers(self) -> dict[str, str]:
        if self.config.anythingllm_api_key:
            return {"Authorization": f"Bearer {self.config.anythingllm_api_key}"}
        # Read every time: Atlas may make the file after the bridge has started.
        try:
            key = self.config.key_file.read_text(encoding="utf-8").strip() if self.config.key_file else ""
        except (OSError, UnicodeError):
            key = ""
        return {"Authorization": f"Bearer {key}"} if key.isascii() and key.isprintable() and key else {}

    def access(self) -> str:
        """What decides which workspaces can be searched: the switches in Settings, a key that a person set, or both."""
        if not self.config.anythingllm_api_key:
            return "switches"
        return "both" if self.is_cloud_mode else "key"

    def search_state(self) -> str:
        """Whether a search would be let in, in one word for the settings screen. Names no workspace and no key."""
        headers = self._anythingllm_headers()
        if not headers:
            return "no_key"
        try:
            status, data = _http_json("GET", f"{self.config.anythingllm_url}/api/v1/auth", headers=headers, timeout=2)
        except UpstreamError:
            return "atlas_unreachable"
        if status in (401, 403):
            return "refused"
        if status != 200:
            return "atlas_unreachable"
        # A key that the person gave can be a real key and still not be allowed to search.
        if self.config.anythingllm_api_key and not {"full", "workspace"} & set(data.get("scopes") or []):
            return "refused"
        # Not /health: that also looks for the reading tools, which can take seconds.
        try:
            status, _ = _http_json("GET", f"{self.config.sidecar_url}/icm/workspaces", timeout=3)
        except UpstreamError:
            status = 0
        return "ok" if status == 200 else "files_unreachable"

    # ------------------------------------------------------------------
    # Fail-Closed ICM Scope Gate
    # ------------------------------------------------------------------

    def _fetch_workspace_context_raw(self, slug: str) -> tuple[int, dict[str, Any]]:
        encoded = quote(slug, safe="")
        url = f"{self.config.sidecar_url}/icm/workspaces/{encoded}/context"
        return _http_json("GET", url, timeout=min(15.0, self.config.http_timeout_s))

    def _open_in_atlas(self) -> list[str]:
        """The workspaces that are open on both sides: in Atlas and in the file service.

        A person closes a workspace in Atlas, and the file service can learn it later. So its answer alone is not enough.
        """
        status, data = _http_json(
            "GET",
            f"{self.config.anythingllm_url}/api/v1/auth/open-workspaces",
            headers=self._anythingllm_headers(),
            timeout=15,
        )
        slugs = data.get("workspaces")
        if status != 200 or not isinstance(slugs, list):
            raise UpstreamError(
                f"Atlas did not say which workspaces are open: {data.get('error') or f'HTTP {status}'}",
                upstream="anythingllm",
                status=status if status >= 400 else 502,
            )
        return slugs

    def _enforce_workspace_gate(
        self, workspace: object, *, switch_decides: bool = False
    ) -> tuple[str, dict[str, Any]]:
        """Validate workspace slug and enforce fail-closed cloud_mcp_allowed BEFORE upstream calls.

        In cloud mode:
          - Refuses if sidecar or Atlas is unreachable or returns non-200, or
            if the workspace is not open in both.
          - Uses a uniform 403 CLOUD_MCP_DENIED error so private workspace
            existence is never leaked to cloud callers.
        In local mode:
          - The same switch decides, unless a person set an API key. Then that key decides
            in Atlas, except where ``switch_decides`` says otherwise.
          - A closed workspace and an unknown one get the same answer.
        """
        slug = validate_workspace_slug(workspace)
        by_switch = switch_decides or self.access() != "key"
        try:
            status, ctx = self._fetch_workspace_context_raw(slug)
        except UpstreamError:
            if self.is_cloud_mode:
                raise ScopeDeniedError(
                    f"Access denied for workspace '{slug}': ICM scope gate unavailable (fail-closed).",
                    workspace=slug,
                    code="CLOUD_MCP_DENIED",
                    status=403,
                ) from None
            raise

        if status != 200 or not isinstance(ctx, dict) or ctx.get("workspace") != slug:
            if self.is_cloud_mode:
                raise ScopeDeniedError(NOT_OPEN, workspace=slug, code="CLOUD_MCP_DENIED", status=403)
            if by_switch:
                raise ScopeDeniedError(NOT_OPEN, workspace=slug, code="WORKSPACE_NOT_OPEN")
            msg = ctx.get("error") if isinstance(ctx, dict) else None
            raise MCPBridgeError(
                str(msg or f"workspace '{slug}' not found in ICM vault"),
                code="WORKSPACE_NOT_FOUND",
                status=404,
            )

        if by_switch:
            code = "CLOUD_MCP_DENIED" if self.is_cloud_mode else "WORKSPACE_NOT_OPEN"
            try:
                is_open = ctx.get("cloud_mcp_allowed") is True and slug in self._open_in_atlas()
            except UpstreamError as exc:
                if self.is_cloud_mode:
                    raise ScopeDeniedError(exc.message, workspace=slug, code=code, status=403) from None
                raise
            if not is_open:
                raise ScopeDeniedError(NOT_OPEN, workspace=slug, code=code, status=403)
        return slug, ctx

    def _check_may_save(self, slug: str) -> None:
        """Ask Atlas before anything is written to the vault. Otherwise a refused save leaves its text there."""

        def refuse(why: str) -> None:
            raise ScopeDeniedError(f"Nothing was saved. {why}", workspace=slug, code="SAVE_NOT_ALLOWED")

        headers = self._anythingllm_headers()
        if not self.config.anythingllm_api_key:
            refuse(
                "Other apps can only search with the key that Atlas made. "
                "To save, make an API key in Settings and start the bridge with it."
            )
        status, data = _http_json("GET", f"{self.config.anythingllm_url}/api/v1/auth", headers=headers, timeout=15)
        if status != 200:
            refuse(str(data.get("error") or f"Atlas answered HTTP {status}."))
        scopes = set(data.get("scopes") or [])
        if "full" not in scopes and not {"documents", "workspace"} <= scopes:
            refuse("The API key needs the permissions for documents and for workspaces.")
        if data.get("workspaces") is not None:
            refuse("The API key is limited to certain workspaces, and Atlas lets no such key add a new text.")
        encoded = quote(slug, safe="")
        status, data = _http_json(
            "GET", f"{self.config.anythingllm_url}/api/v1/workspace/{encoded}", headers=headers, timeout=15
        )
        if status != 200:
            refuse(str(data.get("error") or f"Atlas answered HTTP {status}."))
        # The vault takes the text before Atlas reads it, and has no way to take it back.
        status, _ = _http_json(
            "GET", f"{self.config.anythingllm_url}/api/v1/document/accepted-file-types", headers=headers, timeout=15
        )
        if status != 200:
            refuse("The reading part of Atlas is not running. Stop Atlas and start it again.")

    # ------------------------------------------------------------------
    # Tool Implementations
    # ------------------------------------------------------------------

    def _tool_read_vault_map(self, args: dict[str, Any]) -> dict[str, Any]:
        if args:
            raise MCPBridgeError(
                "atlas_read_vault_map accepts no arguments", code="INVALID_PARAMS", status=400
            )
        status, data = _http_json(
            "GET",
            f"{self.config.sidecar_url}/icm/map",
            timeout=min(20.0, self.config.http_timeout_s),
        )
        if status != 200:
            raise UpstreamError(
                f"ICM sidecar /icm/map returned HTTP {status}",
                upstream="icm-sidecar",
                status=status,
            )
        raw_workspaces = data.get("workspaces") if isinstance(data.get("workspaces"), list) else []
        open_slugs = self._open_in_atlas()
        # Also in local mode: the assistant on this computer often sends what it reads to an online model.
        allowed = [
            _summarize_workspace(ws)
            for ws in raw_workspaces
            if isinstance(ws, dict) and ws.get("cloud_mcp_allowed") is True and ws.get("workspace") in open_slugs
        ]
        return {
            "mode": self.config.mode,
            "filtered_for_cloud_mcp": True,
            "map_path": "_map.md",
            "workspace_count": len(allowed),
            "workspaces": allowed,
            "markdown": _render_filtered_cloud_map(allowed),
        }

    def _tool_read_workspace_context(self, args: dict[str, Any]) -> dict[str, Any]:
        # The file service answers this one without a key, so only the switch can decide.
        slug, ctx = self._enforce_workspace_gate(args.get("workspace"), switch_decides=True)
        return {
            "mode": self.config.mode,
            "workspace": slug,
            "active_scope": slug,
            "isolated_scope": bool(ctx.get("isolated_scope", True)),
            "cloud_mcp_allowed": ctx.get("cloud_mcp_allowed") is True,
            "description": str(ctx.get("description") or ""),
            "pinned_references": list(ctx.get("pinned_references") or []),
            "originals_count": int(ctx.get("originals_count") or 0),
            "parsed_count": int(ctx.get("parsed_count") or 0),
            "notes_count": int(ctx.get("notes_count") or 0),
            "references": list(ctx.get("references") or []),
            "context_path": str(ctx.get("context_path") or f"workspaces/{slug}/CONTEXT.md"),
            "created_at": str(ctx.get("created_at") or ""),
            "updated_at": str(ctx.get("updated_at") or ""),
            "markdown": str(ctx.get("raw_markdown") or ""),
        }

    def _tool_list_workspaces(self, args: dict[str, Any]) -> dict[str, Any]:
        if args:
            raise MCPBridgeError(
                "atlas_list_workspaces accepts no arguments", code="INVALID_PARAMS", status=400
            )
        status, data = _http_json(
            "GET",
            f"{self.config.sidecar_url}/icm/workspaces",
            timeout=min(20.0, self.config.http_timeout_s),
        )
        if status != 200:
            raise UpstreamError(
                f"ICM sidecar /icm/workspaces returned HTTP {status}",
                upstream="icm-sidecar",
                status=status,
            )
        raw_workspaces = data.get("workspaces") if isinstance(data.get("workspaces"), list) else []
        open_slugs = self._open_in_atlas()
        filtered: list[dict[str, Any]] = []
        for ws in raw_workspaces:
            if not isinstance(ws, dict):
                continue
            if ws.get("cloud_mcp_allowed") is not True or ws.get("workspace") not in open_slugs:
                continue
            filtered.append(_summarize_workspace(ws))
        return {
            "mode": self.config.mode,
            "filtered_for_cloud_mcp": True,
            "workspace_count": len(filtered),
            "workspaces": filtered,
        }

    def _tool_search(self, args: dict[str, Any]) -> dict[str, Any]:
        # 1. Fail-closed ICM scope & cloud_mcp_allowed gate FIRST
        slug, ctx = self._enforce_workspace_gate(args.get("workspace"))

        query = args.get("query")
        if not isinstance(query, str) or not query.strip():
            raise MCPBridgeError(
                "query must be a non-empty string", code="INVALID_PARAMS", status=400
            )
        raw_top_n = args.get("top_n", 4)
        if isinstance(raw_top_n, bool) or not isinstance(raw_top_n, int):
            raise MCPBridgeError(
                "top_n must be an integer between 1 and 20", code="INVALID_PARAMS", status=400
            )
        if raw_top_n < 1 or raw_top_n > _MAX_TOP_N:
            raise MCPBridgeError(
                f"top_n must be between 1 and {_MAX_TOP_N}", code="INVALID_PARAMS", status=400
            )

        # 2. Call AnythingLLM single-workspace vector-search
        encoded = quote(slug, safe="")
        status, data = _http_json(
            "POST",
            f"{self.config.anythingllm_url}/api/v1/workspace/{encoded}/vector-search",
            {"query": query.strip(), "topN": raw_top_n},
            headers=self._anythingllm_headers(),
            timeout=self.config.http_timeout_s,
        )
        if status != 200:
            detail = data.get("message") or data.get("error") or f"HTTP {status}"
            raise UpstreamError(
                f"Atlas search failed for '{slug}': {detail}",
                upstream="anythingllm",
                status=status,
            )

        # A person can close the workspace while Atlas searches.
        self._enforce_workspace_gate(slug)
        raw_results = data.get("results") if isinstance(data.get("results"), list) else []
        results: list[dict[str, Any]] = []
        for idx, item in enumerate(raw_results[:raw_top_n], start=1):
            if not isinstance(item, dict):
                continue
            chunk_text = str(item.get("text") or "")
            meta = item.get("metadata") if isinstance(item.get("metadata"), dict) else {}
            pages, visuals = _extract_markers(chunk_text)
            results.append(
                {
                    "rank": idx,
                    "id": str(item.get("id") or ""),
                    "workspace": slug,
                    "score": item.get("score"),
                    "distance": item.get("distance"),
                    "text": chunk_text,
                    "citation": {
                        "workspace": slug,
                        "title": str(meta.get("title") or ""),
                        "url": str(meta.get("url") or ""),
                        "doc_source": str(meta.get("docSource") or ""),
                        "chunk_source": str(meta.get("chunkSource") or ""),
                        "pages": pages,
                        "visual_timestamps": visuals,
                    },
                    "metadata": meta,
                }
            )

        return {
            "workspace": slug,
            "active_scope": slug,
            "isolated_scope": bool(ctx.get("isolated_scope", True)),
            "query": query.strip(),
            "top_n": raw_top_n,
            "result_count": len(results),
            "message": data.get("message"),
            "results": results,
        }

    def _tool_ask(self, args: dict[str, Any]) -> dict[str, Any]:
        # 1. Fail-closed ICM scope & cloud_mcp_allowed gate FIRST
        slug, ctx = self._enforce_workspace_gate(args.get("workspace"))

        question = args.get("question")
        if not isinstance(question, str) or not question.strip():
            raise MCPBridgeError(
                "question must be a non-empty string", code="INVALID_PARAMS", status=400
            )
        ask_mode = str(args.get("mode") or "query").strip().lower()
        if ask_mode not in _VALID_ASK_MODES:
            raise MCPBridgeError(
                f"mode must be one of {sorted(_VALID_ASK_MODES)}",
                code="INVALID_PARAMS",
                status=400,
            )

        # 2. Call AnythingLLM single-workspace chat endpoint
        encoded = quote(slug, safe="")
        status, data = _http_json(
            "POST",
            f"{self.config.anythingllm_url}/api/v1/workspace/{encoded}/chat",
            {"message": question.strip(), "mode": ask_mode},
            headers=self._anythingllm_headers(),
            timeout=self.config.http_timeout_s,
        )
        if status != 200:
            detail = data.get("error") or data.get("message") or f"HTTP {status}"
            raise UpstreamError(
                f"Atlas chat failed for '{slug}': {detail}",
                upstream="anythingllm",
                status=status,
            )

        # An answer can take minutes. A person can close the workspace in that time.
        self._enforce_workspace_gate(slug)
        raw_sources = data.get("sources") if isinstance(data.get("sources"), list) else []
        citations: list[dict[str, Any]] = []
        for src in raw_sources:
            if not isinstance(src, dict):
                continue
            chunk = str(src.get("chunk") or src.get("text") or "")
            pages, visuals = _extract_markers(chunk)
            citations.append(
                {
                    "workspace": slug,
                    "title": str(src.get("title") or ""),
                    "url": str(src.get("url") or ""),
                    "doc_source": str(src.get("docSource") or ""),
                    "chunk_source": str(src.get("chunkSource") or ""),
                    "score": src.get("score"),
                    "pages": pages,
                    "visual_timestamps": visuals,
                    "excerpt": chunk[:400],
                }
            )

        return {
            "workspace": slug,
            "active_scope": slug,
            "isolated_scope": bool(ctx.get("isolated_scope", True)),
            "mode": ask_mode,
            "id": data.get("id"),
            "type": data.get("type"),
            "answer": data.get("textResponse"),
            "sources": raw_sources,
            "citations": citations,
            "error": data.get("error"),
        }

    def _push_markdown_to_anythingllm(
        self,
        slug: str,
        *,
        markdown: str,
        title: str,
        doc_source: str,
        description: str,
    ) -> dict[str, Any]:
        headers = self._anythingllm_headers()
        raw_payload = {
            "textContent": markdown,
            "metadata": {
                "title": title,
                "docSource": doc_source,
                "description": description,
            },
        }
        status, upload_resp = _http_json(
            "POST",
            f"{self.config.anythingllm_url}/api/v1/document/raw-text",
            raw_payload,
            headers=headers,
            timeout=self.config.http_timeout_s,
        )
        if status not in {200, 201} or upload_resp.get("success") is False:
            detail = upload_resp.get("error") or upload_resp.get("message") or f"HTTP {status}"
            raise UpstreamError(
                f"Atlas /api/v1/document/raw-text failed: {detail}",
                upstream="anythingllm",
                status=status,
            )

        docs = upload_resp.get("documents") if isinstance(upload_resp.get("documents"), list) else []
        locations = [
            str(d["location"])
            for d in docs
            if isinstance(d, dict) and isinstance(d.get("location"), str) and d["location"].strip()
        ]
        if not locations:
            raise UpstreamError(
                "Atlas raw-text upload returned no document locations",
                upstream="anythingllm",
                status=502,
            )

        encoded = quote(slug, safe="")
        embed_status, embed_resp = _http_json(
            "POST",
            f"{self.config.anythingllm_url}/api/v1/workspace/{encoded}/update-embeddings",
            {"adds": locations, "deletes": []},
            headers=headers,
            timeout=self.config.http_timeout_s,
        )
        if embed_status not in {200, 201}:
            detail = embed_resp.get("error") or embed_resp.get("message") or f"HTTP {embed_status}"
            raise UpstreamError(
                f"Atlas update-embeddings failed for '{slug}': {detail}",
                upstream="anythingllm",
                status=embed_status,
            )
        return {"indexed": True, "locations": locations, "workspace": slug}

    def _tool_save_item(self, args: dict[str, Any]) -> dict[str, Any]:
        # 1. Fail-closed ICM scope & cloud_mcp_allowed gate FIRST
        slug, _ctx = self._enforce_workspace_gate(args.get("workspace"))

        content_or_url = args.get("content_or_url")
        if not isinstance(content_or_url, str) or not content_or_url.strip():
            raise MCPBridgeError(
                "content_or_url must be a non-empty string", code="INVALID_PARAMS", status=400
            )
        raw_input = content_or_url.strip()

        kind = str(args.get("kind") or "auto").strip().lower()
        if kind not in _VALID_SAVE_KINDS:
            raise MCPBridgeError(
                f"kind must be one of {sorted(_VALID_SAVE_KINDS)}",
                code="INVALID_PARAMS",
                status=400,
            )
        title = str(args.get("title") or "").strip()
        note = str(args.get("note") or "").strip()
        citations = args.get("citations")
        allow_network = bool(args.get("allow_network", False))

        # Determine effective routing kind
        resolved_kind = kind
        if kind == "auto":
            if _is_reel_or_video_url(raw_input):
                resolved_kind = "reel_url"
            elif _is_http_url(raw_input):
                resolved_kind = "url"
            elif _looks_like_local_path(raw_input):
                if self.is_cloud_mode:
                    raise ScopeDeniedError(
                        "Local filesystem file paths are forbidden in Cloud MCP mode.",
                        workspace=slug,
                        code="CLOUD_LOCAL_FILE_FORBIDDEN",
                        status=403,
                    )
                local_p = Path(raw_input)
                if local_p.suffix.lower() in _VIDEO_EXTS:
                    resolved_kind = "reel_file"
                else:
                    resolved_kind = "file"
            elif citations:
                resolved_kind = "cited_note"
            else:
                resolved_kind = "text"
        elif kind in {"reel", "video"}:
            if _is_http_url(raw_input):
                resolved_kind = "reel_url"
            else:
                if self.is_cloud_mode:
                    raise ScopeDeniedError(
                        "Local video file paths are forbidden in Cloud MCP mode.",
                        workspace=slug,
                        code="CLOUD_LOCAL_FILE_FORBIDDEN",
                        status=403,
                    )
                resolved_kind = "reel_file"
        elif kind == "file":
            if self.is_cloud_mode:
                raise ScopeDeniedError(
                    "Local filesystem file paths are forbidden in Cloud MCP mode.",
                    workspace=slug,
                    code="CLOUD_LOCAL_FILE_FORBIDDEN",
                    status=403,
                )
            resolved_kind = "file"
        elif kind == "note":
            resolved_kind = "cited_note" if citations else "note_text"

        # 2. Ask Atlas first, then route to the exact ICM Vault Sidecar endpoint
        self._check_may_save(slug)
        sidecar_endpoint: str
        sidecar_resp: dict[str, Any]

        if resolved_kind == "reel_url":
            sidecar_endpoint = "/media/process-reel"
            st, sidecar_resp = _http_json(
                "POST",
                f"{self.config.sidecar_url}{sidecar_endpoint}",
                {
                    "workspace": slug,
                    "url": raw_input,
                    "allow_network": allow_network,
                },
                timeout=self.config.http_timeout_s,
            )
            if st not in {200, 201}:
                detail = sidecar_resp.get("error") or f"HTTP {st}"
                raise UpstreamError(
                    f"Sidecar /media/process-reel failed: {detail}",
                    upstream="icm-sidecar",
                    status=st,
                )
            doc_title = title or str(sidecar_resp.get("filename") or sidecar_resp.get("source_id") or "Reel")
            doc_source = raw_input

        elif resolved_kind == "reel_file":
            sidecar_endpoint = "/media/process-reel"
            st, sidecar_resp = _http_json(
                "POST",
                f"{self.config.sidecar_url}{sidecar_endpoint}",
                {
                    "workspace": slug,
                    "file_path": raw_input,
                },
                timeout=self.config.http_timeout_s,
            )
            if st not in {200, 201}:
                detail = sidecar_resp.get("error") or f"HTTP {st}"
                raise UpstreamError(
                    f"Sidecar /media/process-reel failed: {detail}",
                    upstream="icm-sidecar",
                    status=st,
                )
            doc_title = title or str(sidecar_resp.get("filename") or Path(raw_input).name)
            doc_source = str(sidecar_resp.get("original_url") or Path(raw_input).name)

        elif resolved_kind == "file":
            sidecar_endpoint = "/ingest/file"
            st, sidecar_resp = _http_json(
                "POST",
                f"{self.config.sidecar_url}{sidecar_endpoint}",
                {
                    "workspace": slug,
                    "file_path": raw_input,
                },
                timeout=self.config.http_timeout_s,
            )
            if st not in {200, 201}:
                detail = sidecar_resp.get("error") or f"HTTP {st}"
                raise UpstreamError(
                    f"Sidecar /ingest/file failed: {detail}",
                    upstream="icm-sidecar",
                    status=st,
                )
            doc_title = title or str(sidecar_resp.get("original_filename") or Path(raw_input).name)
            doc_source = str(sidecar_resp.get("original_url") or Path(raw_input).name)

        elif resolved_kind == "cited_note":
            sidecar_endpoint = "/ingest/note"
            note_title = title or "Atlas Cited Note"
            note_body = raw_input if not note else f"{raw_input}\n\n{note}"
            st, sidecar_resp = _http_json(
                "POST",
                f"{self.config.sidecar_url}{sidecar_endpoint}",
                {
                    "workspace": slug,
                    "title": note_title,
                    "body": note_body,
                    "citations": citations,
                    "provenance": "ai_draft",
                    "editable": True,
                },
                timeout=self.config.http_timeout_s,
            )
            if st not in {200, 201}:
                detail = sidecar_resp.get("error") or f"HTTP {st}"
                raise UpstreamError(
                    f"Sidecar /ingest/note failed: {detail}",
                    upstream="icm-sidecar",
                    status=st,
                )
            doc_title = note_title
            doc_source = str(sidecar_resp.get("relative_note_path") or f"workspaces/{slug}/03-notes")

        else:
            # "text", "url", or standalone "note_text" -> store + parse via sidecar /ingest/file
            sidecar_endpoint = "/ingest/file"
            is_url = resolved_kind == "url" or _is_http_url(raw_input)
            doc_title = title or (urlsplit(raw_input).netloc if is_url else "Saved Note")
            filename = _slugify_filename(doc_title, default_stem="saved-link" if is_url else "saved-note")
            md_parts = [f"# {doc_title}", ""]
            if is_url:
                md_parts.append(f"- **URL**: {raw_input}")
                md_parts.append(f"- **Saved At**: {_utc_now()}")
                md_parts.append("")
            else:
                md_parts.append(raw_input)
                md_parts.append("")
            if note:
                md_parts.extend(["## Note", "", note, ""])
            content_text = "\n".join(md_parts)
            ingest_payload: dict[str, Any] = {
                "workspace": slug,
                "filename": filename,
                "content_text": content_text,
            }
            if is_url:
                ingest_payload["canonical_url"] = raw_input
            st, sidecar_resp = _http_json(
                "POST",
                f"{self.config.sidecar_url}{sidecar_endpoint}",
                ingest_payload,
                timeout=self.config.http_timeout_s,
            )
            if st not in {200, 201}:
                detail = sidecar_resp.get("error") or f"HTTP {st}"
                raise UpstreamError(
                    f"Sidecar /ingest/file failed: {detail}",
                    upstream="icm-sidecar",
                    status=st,
                )
            doc_source = raw_input if is_url else str(sidecar_resp.get("original_url") or filename)

        parsed_markdown = str(sidecar_resp.get("markdown") or "").strip()
        if not parsed_markdown:
            raise UpstreamError(
                f"Sidecar {sidecar_endpoint} returned empty markdown",
                upstream="icm-sidecar",
                status=502,
            )
        if note and resolved_kind in {"reel_url", "reel_file", "file"}:
            parsed_markdown = f"{parsed_markdown}\n\n## Saved Note\n\n{note}\n"

        # 3. Push parsed Markdown to AnythingLLM (/raw-text + /update-embeddings)
        source_id = sidecar_resp.get("source_id")
        note_id = sidecar_resp.get("note_id")
        desc_parts = [f"workspace={slug}", f"kind={resolved_kind}"]
        if source_id:
            desc_parts.append(f"source_id={source_id}")
        if note_id:
            desc_parts.append(f"note_id={note_id}")
        if sidecar_resp.get("sha256"):
            desc_parts.append(f"sha256={sidecar_resp['sha256']}")

        try:
            index_res = self._push_markdown_to_anythingllm(
                slug,
                markdown=parsed_markdown,
                title=doc_title,
                doc_source=doc_source,
                description=" | ".join(desc_parts),
            )
        except UpstreamError as exc:
            raise UpstreamError(
                f"The text was stored but cannot be searched yet. Save it again. Reason: {exc.message}",
                upstream=exc.upstream,
                code=exc.code,
                status=exc.status,
            ) from None

        return {
            "workspace": slug,
            "active_scope": slug,
            "resolved_kind": resolved_kind,
            "sidecar_endpoint": sidecar_endpoint,
            "source_id": source_id,
            "note_id": note_id,
            "sha256": sidecar_resp.get("sha256"),
            "deduplicated": bool(sidecar_resp.get("deduplicated", False)),
            "original_url": sidecar_resp.get("original_url"),
            "relative_parsed_path": sidecar_resp.get("relative_parsed_path"),
            "parser_used": sidecar_resp.get("parser_used"),
            "atlas_indexed": index_res["indexed"],
            "atlas_locations": index_res["locations"],
            # The names from before, for programs that already read them.
            "anythingllm_indexed": index_res["indexed"],
            "anythingllm_locations": index_res["locations"],
            "title": doc_title,
            "markdown_length": len(parsed_markdown),
        }

    # ------------------------------------------------------------------
    # JSON-RPC 2.0 / MCP Protocol Dispatcher
    # ------------------------------------------------------------------

    def call_tool(self, name: str, arguments: dict[str, Any] | None = None) -> dict[str, Any]:
        """Invoke a named MCP tool and return an MCP CallToolResult dict."""
        handler = self._tool_handlers.get(name)
        if handler is None:
            raise MCPBridgeError(f"Unknown tool: {name!r}", code="UNKNOWN_TOOL", status=404)
        args = arguments if arguments is not None else {}
        if not isinstance(args, dict):
            raise MCPBridgeError("tool arguments must be a JSON object", code="INVALID_PARAMS", status=400)
        try:
            result = handler(args)
        except ScopeDeniedError as exc:
            denied_payload = {
                "denied": True,
                "status": exc.status,
                "code": exc.code,
                "workspace": exc.workspace,
                "error": exc.message,
            }
            return {
                "content": [
                    {
                        "type": "text",
                        "text": json.dumps(denied_payload, ensure_ascii=False, indent=2),
                    }
                ],
                "structuredContent": denied_payload,
                "isError": True,
            }
        except MCPBridgeError as exc:
            err_payload = {
                "denied": exc.status == 403,
                "status": exc.status,
                "code": exc.code,
                "error": exc.message,
            }
            return {
                "content": [
                    {
                        "type": "text",
                        "text": json.dumps(err_payload, ensure_ascii=False, indent=2),
                    }
                ],
                "structuredContent": err_payload,
                "isError": True,
            }

        return {
            "content": [
                {
                    "type": "text",
                    "text": json.dumps(result, ensure_ascii=False, indent=2),
                }
            ],
            "structuredContent": result,
            "isError": False,
        }

    def handle_jsonrpc_message(self, message: Any) -> dict[str, Any] | None:
        """Process a single JSON-RPC 2.0 request/notification.

        Returns ``None`` for valid notifications (messages without an ``id``).
        """
        if not isinstance(message, dict) or message.get("jsonrpc") != "2.0":
            return {
                "jsonrpc": "2.0",
                "id": message.get("id") if isinstance(message, dict) else None,
                "error": {"code": -32600, "message": "Invalid Request: expected JSON-RPC 2.0 object"},
            }

        method = message.get("method")
        has_id = "id" in message
        req_id = message.get("id")
        params = message.get("params")

        if not isinstance(method, str) or not method.strip():
            return {
                "jsonrpc": "2.0",
                "id": req_id if has_id else None,
                "error": {"code": -32600, "message": "Invalid Request: missing method"},
            }

        # Notifications (no id) produce no JSON-RPC response
        if method.startswith("notifications/") or not has_id:
            return None

        if params is not None and not isinstance(params, dict):
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "error": {"code": -32602, "message": "Invalid params: expected object"},
            }
        params_dict = params or {}

        if method == "initialize":
            requested = str(params_dict.get("protocolVersion") or PROTOCOL_VERSION)
            negotiated = requested if requested in SUPPORTED_PROTOCOL_VERSIONS else PROTOCOL_VERSION
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "protocolVersion": negotiated,
                    "capabilities": {
                        "tools": {"listChanged": False},
                    },
                    "serverInfo": {
                        "name": SERVER_NAME,
                        "version": SERVER_VERSION,
                    },
                    "instructions": (
                        "Atlas ICM Progressive Disclosure workflow: "
                        "(1) Call atlas_read_vault_map or atlas_list_workspaces to inspect allowed workspaces. "
                        "(2) Call atlas_read_workspace_context(workspace) to read that workspace's rules. "
                        "(3) Call atlas_search, atlas_ask, or atlas_save_item strictly within one workspace. "
                        "Never attempt to mix content across workspaces."
                    ),
                },
            }

        if method == "ping":
            return {"jsonrpc": "2.0", "id": req_id, "result": {}}

        if method == "tools/list":
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {"tools": list(TOOL_DEFINITIONS)},
            }

        if method == "tools/call":
            tool_name = params_dict.get("name")
            tool_args = params_dict.get("arguments")
            if not isinstance(tool_name, str) or not tool_name.strip():
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {"code": -32602, "message": "Invalid params: tool 'name' is required"},
                }
            if tool_name not in self._tool_handlers:
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {"code": -32602, "message": f"Unknown tool: {tool_name}"},
                }
            if tool_args is not None and not isinstance(tool_args, dict):
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {"code": -32602, "message": "Invalid params: 'arguments' must be an object"},
                }
            call_result = self.call_tool(tool_name, tool_args or {})
            return {"jsonrpc": "2.0", "id": req_id, "result": call_result}

        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "error": {"code": -32601, "message": f"Method not found: {method}"},
        }


# ----------------------------------------------------------------------
# Transport 1: Zero-Network Stdio Loop
# ----------------------------------------------------------------------


def run_stdio_loop(
    bridge: AtlasMCPBridge,
    *,
    stdin: TextIO | None = None,
    stdout: TextIO | None = None,
) -> int:
    """Run MCP JSON-RPC 2.0 newline-delimited stdio loop."""
    in_stream = stdin if stdin is not None else sys.stdin
    out_stream = stdout if stdout is not None else sys.stdout
    for raw_line in in_stream:
        line = raw_line.strip()
        if not line:
            continue
        try:
            payload = json.loads(line)
        except json.JSONDecodeError:
            err_resp = {
                "jsonrpc": "2.0",
                "id": None,
                "error": {"code": -32700, "message": "Parse error: invalid JSON"},
            }
            out_stream.write(json.dumps(err_resp, ensure_ascii=False) + "\n")
            out_stream.flush()
            continue

        if isinstance(payload, list):
            responses = []
            for item in payload:
                resp = bridge.handle_jsonrpc_message(item)
                if resp is not None:
                    responses.append(resp)
            if responses:
                out_stream.write(json.dumps(responses, ensure_ascii=False) + "\n")
                out_stream.flush()
        else:
            resp = bridge.handle_jsonrpc_message(payload)
            if resp is not None:
                out_stream.write(json.dumps(resp, ensure_ascii=False) + "\n")
                out_stream.flush()
    return 0


# ----------------------------------------------------------------------
# Transport 2: Streamable HTTP / SSE Server (127.0.0.1:8796 /mcp)
# ----------------------------------------------------------------------


_OWN_HOST_RE = re.compile(r"(127\.0\.0\.1|localhost)(:\d{1,5})?", re.IGNORECASE)


class MCPHTTPServer(ThreadingHTTPServer):
    # Windows lets two programs that both set allow_reuse_address listen on one port, and gives each of them some of the requests.
    allow_reuse_address = sys.platform != "win32"
    daemon_threads = True

    def __init__(self, server_address: tuple[str, int], bridge: AtlasMCPBridge) -> None:
        host, _port = server_address
        if str(host).strip().lower() not in _ALLOWED_BIND_HOSTS:
            raise ValueError(
                f"MCP HTTP server refuses non-loopback bind host {host!r}; "
                "bind 127.0.0.1 or localhost and expose via a local tunnel."
            )
        if bridge.config.require_auth and not bridge.config.auth_token:
            raise ValueError(
                "Cloud/authenticated MCP HTTP mode requires a non-empty Bearer token "
                "(--auth-token or ATLAS_MCP_AUTH_TOKEN). Refusing to start unauthenticated."
            )
        self.bridge = bridge
        self._sessions: set[str] = set()
        self._sessions_lock = threading.Lock()
        self._shutdown_event = threading.Event()
        super().__init__(server_address, MCPHTTPRequestHandler)

    def server_bind(self) -> None:
        if sys.platform == "win32":
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()

    def create_session(self) -> str:
        sid = secrets.token_urlsafe(24)
        with self._sessions_lock:
            self._sessions.add(sid)
        return sid

    def has_session(self, sid: str) -> bool:
        with self._sessions_lock:
            return sid in self._sessions

    def remove_session(self, sid: str) -> bool:
        with self._sessions_lock:
            if sid in self._sessions:
                self._sessions.remove(sid)
                return True
            return False

    def shutdown(self) -> None:
        self._shutdown_event.set()
        super().shutdown()


class MCPHTTPRequestHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        if os.environ.get("ATLAS_MCP_VERBOSE") == "1":
            super().log_message(format, *args)

    @property
    def bridge(self) -> AtlasMCPBridge:
        return self.server.bridge  # type: ignore[attr-defined]

    def parse_request(self) -> bool:
        """Without a Bearer token, refuse every request from a web page before anything of it is used.

        Programs send no Origin. The Host is checked as well, because a website can point its own
        name to this computer. With a token the token decides, also behind a tunnel with another name.
        """
        if not super().parse_request():
            return False
        # /status asks for no token, so there the token cannot decide.
        if self.bridge.config.require_auth and urlsplit(self.path).path.rstrip("/") != "/status":
            return True
        if (
            _OWN_HOST_RE.fullmatch(self.headers.get("Host", "").strip())
            and "Origin" not in self.headers
            and self.headers.get("Sec-Fetch-Site") not in ("cross-site", "same-site")
        ):
            return True
        # The body must not be taken for the next request, so the connection ends here. A small body
        # is thrown away first: otherwise Windows can cut the connection before the answer arrives.
        self.close_connection = True
        length = self.headers.get("Content-Length", "")
        if length.isdecimal() and int(length) <= 64 * 1024:
            self.rfile.read(int(length))
        body = b'{"error": "the Atlas bridge takes no requests from web pages"}'
        self.send_response(HTTPStatus.FORBIDDEN)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)
        return False

    def _send_security_headers(self) -> None:
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-store")
        origin = (self.headers.get("Origin") or "").strip()
        if origin:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
            self.send_header(
                "Access-Control-Allow-Headers",
                "Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version",
            )
            self.send_header("Access-Control-Expose-Headers", "Mcp-Session-Id, MCP-Protocol-Version")

    def _send_json(
        self,
        status: int,
        payload: Any,
        *,
        extra_headers: dict[str, str] | None = None,
    ) -> None:
        raw = (json.dumps(payload, ensure_ascii=False) + "\n").encode("utf-8")
        self.send_response(status)
        self._send_security_headers()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _send_sse_payload(
        self,
        payload: Any,
        *,
        extra_headers: dict[str, str] | None = None,
    ) -> None:
        data_line = json.dumps(payload, ensure_ascii=False)
        body = f"event: message\ndata: {data_line}\n\n".encode("utf-8")
        self.send_response(HTTPStatus.OK)
        self._send_security_headers()
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _check_bearer_auth(self) -> bool:
        """Enforce mandatory Bearer token auth (constant-time) when required."""
        cfg = self.bridge.config
        if not cfg.require_auth:
            return True
        expected = cfg.auth_token or ""
        if not expected:
            self._send_json(
                HTTPStatus.UNAUTHORIZED,
                {"error": "Authentication required", "code": "UNAUTHORIZED"},
                extra_headers={"WWW-Authenticate": 'Bearer realm="atlas-mcp"'},
            )
            return False

        auth_header = (self.headers.get("Authorization") or "").strip()
        parts = auth_header.split(None, 1)
        if len(parts) != 2 or parts[0].lower() != "bearer":
            self._send_json(
                HTTPStatus.UNAUTHORIZED,
                {"error": "Missing or invalid Bearer token", "code": "UNAUTHORIZED"},
                extra_headers={"WWW-Authenticate": 'Bearer realm="atlas-mcp"'},
            )
            return False

        supplied = parts[1].strip()
        if not hmac.compare_digest(supplied.encode("utf-8"), expected.encode("utf-8")):
            self._send_json(
                HTTPStatus.UNAUTHORIZED,
                {"error": "Invalid Bearer token", "code": "UNAUTHORIZED"},
                extra_headers={"WWW-Authenticate": 'Bearer realm="atlas-mcp"'},
            )
            return False
        return True

    def _wants_sse(self, query_params: dict[str, list[str]]) -> bool:
        if query_params.get("stream", [""])[0] in {"1", "true", "yes"}:
            return True
        accept = (self.headers.get("Accept") or "").lower()
        return "text/event-stream" in accept and "application/json" not in accept

    def do_OPTIONS(self) -> None:  # noqa: N802
        self.send_response(HTTPStatus.NO_CONTENT)
        self._send_security_headers()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self) -> None:  # noqa: N802
        parsed = urlsplit(self.path)
        path = parsed.path.rstrip("/") or "/"
        query_params = parse_qs(parsed.query)

        if path == "/health":
            self._send_json(
                HTTPStatus.OK,
                {
                    "status": "ok",
                    "service": SERVER_NAME,
                    "version": SERVER_VERSION,
                    "protocol_version": PROTOCOL_VERSION,
                    "mode": self.bridge.config.mode,
                    "auth_required": self.bridge.config.require_auth,
                    "mcp_endpoint": "/mcp",
                },
            )
            return

        if path == "/status":
            self._send_json(HTTPStatus.OK, {"search": self.bridge.search_state(), "access": self.bridge.access()})
            return

        if path == "/mcp":
            if not self._check_bearer_auth():
                return
            accept = (self.headers.get("Accept") or "").lower()
            if "text/event-stream" not in accept:
                self._send_json(
                    HTTPStatus.METHOD_NOT_ALLOWED,
                    {"error": "GET /mcp requires Accept: text/event-stream"},
                    extra_headers={"Allow": "POST, GET, DELETE, OPTIONS"},
                )
                return
            # Streamable HTTP SSE stream handshake (returns priming comment; closes cleanly on once=1 or shutdown)
            session_id = (self.headers.get("Mcp-Session-Id") or "").strip()
            if not session_id:
                session_id = self.server.create_session()  # type: ignore[attr-defined]
            priming = (
                f": atlas-mcp-bridge stream ready\n"
                f"event: ready\n"
                f"data: {json.dumps({'service': SERVER_NAME, 'protocolVersion': PROTOCOL_VERSION, 'mode': self.bridge.config.mode})}\n\n"
            ).encode("utf-8")
            self.send_response(HTTPStatus.OK)
            self._send_security_headers()
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Mcp-Session-Id", session_id)
            self.send_header("MCP-Protocol-Version", PROTOCOL_VERSION)
            if query_params.get("once", [""])[0] in {"1", "true", "yes"}:
                self.send_header("Content-Length", str(len(priming)))
                self.end_headers()
                self.wfile.write(priming)
                return
            self.send_header("Connection", "close")
            self.end_headers()
            try:
                self.wfile.write(priming)
                self.wfile.flush()
                # Wait briefly for shutdown without holding connections open forever
                self.server._shutdown_event.wait(timeout=15.0)  # type: ignore[attr-defined]
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass
            return

        self._send_json(HTTPStatus.NOT_FOUND, {"error": "endpoint not found", "code": "NOT_FOUND"})

    def do_DELETE(self) -> None:  # noqa: N802
        path = urlsplit(self.path).path.rstrip("/") or "/"
        if path != "/mcp":
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "endpoint not found", "code": "NOT_FOUND"})
            return
        if not self._check_bearer_auth():
            return
        sid = (self.headers.get("Mcp-Session-Id") or "").strip()
        if sid:
            self.server.remove_session(sid)  # type: ignore[attr-defined]
        self.send_response(HTTPStatus.NO_CONTENT)
        self._send_security_headers()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_POST(self) -> None:  # noqa: N802
        parsed = urlsplit(self.path)
        path = parsed.path.rstrip("/") or "/"
        query_params = parse_qs(parsed.query)

        if path != "/mcp":
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "endpoint not found", "code": "NOT_FOUND"})
            return

        if not self._check_bearer_auth():
            return

        raw_len = self.headers.get("Content-Length")
        try:
            length = int(raw_len) if raw_len is not None else 0
        except ValueError:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {
                    "jsonrpc": "2.0",
                    "id": None,
                    "error": {"code": -32600, "message": "Invalid Content-Length header"},
                },
            )
            return
        if length <= 0 or length > _MAX_HTTP_BODY_BYTES:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {
                    "jsonrpc": "2.0",
                    "id": None,
                    "error": {"code": -32600, "message": "Request body empty or exceeds size limit"},
                },
            )
            return

        raw_body = self.rfile.read(length)
        try:
            payload = json.loads(raw_body.decode("utf-8"))
        except (UnicodeError, json.JSONDecodeError):
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {
                    "jsonrpc": "2.0",
                    "id": None,
                    "error": {"code": -32700, "message": "Parse error: invalid UTF-8 JSON"},
                },
            )
            return

        session_id = (self.headers.get("Mcp-Session-Id") or "").strip()
        extra_headers: dict[str, str] = {"MCP-Protocol-Version": PROTOCOL_VERSION}

        if isinstance(payload, list):
            if not payload:
                self._send_json(
                    HTTPStatus.BAD_REQUEST,
                    {
                        "jsonrpc": "2.0",
                        "id": None,
                        "error": {"code": -32600, "message": "Invalid Request: empty batch"},
                    },
                )
                return
            responses: list[dict[str, Any]] = []
            for item in payload:
                if isinstance(item, dict) and item.get("method") == "initialize" and not session_id:
                    session_id = self.server.create_session()  # type: ignore[attr-defined]
                resp = self.bridge.handle_jsonrpc_message(item)
                if resp is not None:
                    responses.append(resp)
            if session_id:
                extra_headers["Mcp-Session-Id"] = session_id
            if not responses:
                self.send_response(HTTPStatus.ACCEPTED)
                self._send_security_headers()
                for k, v in extra_headers.items():
                    self.send_header(k, v)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            if self._wants_sse(query_params):
                self._send_sse_payload(responses, extra_headers=extra_headers)
            else:
                self._send_json(HTTPStatus.OK, responses, extra_headers=extra_headers)
            return

        if isinstance(payload, dict) and payload.get("method") == "initialize" and not session_id:
            session_id = self.server.create_session()  # type: ignore[attr-defined]
        if session_id:
            extra_headers["Mcp-Session-Id"] = session_id

        resp = self.bridge.handle_jsonrpc_message(payload)
        if resp is None:
            # Valid JSON-RPC notification -> HTTP 202 Accepted per MCP Streamable HTTP spec
            self.send_response(HTTPStatus.ACCEPTED)
            self._send_security_headers()
            for k, v in extra_headers.items():
                self.send_header(k, v)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return

        if self._wants_sse(query_params):
            self._send_sse_payload(resp, extra_headers=extra_headers)
        else:
            self._send_json(HTTPStatus.OK, resp, extra_headers=extra_headers)


def create_http_server(
    *,
    host: str = DEFAULT_HOST,
    port: int = DEFAULT_PORT,
    sidecar_url: str = DEFAULT_SIDECAR_URL,
    anythingllm_url: str = DEFAULT_ANYTHINGLLM_URL,
    anythingllm_api_key: str | None = None,
    key_file: Path | None = None,
    mode: str = "cloud",
    auth_token: str | None = None,
    require_auth: bool | None = None,
    http_timeout_s: float = 120.0,
) -> MCPHTTPServer:
    effective_require_auth = True if mode == "cloud" else bool(require_auth)
    cfg = BridgeConfig(
        sidecar_url=sidecar_url,
        anythingllm_url=anythingllm_url,
        anythingllm_api_key=anythingllm_api_key,
        key_file=key_file,
        mode=mode,
        auth_token=auth_token,
        require_auth=effective_require_auth,
        http_timeout_s=http_timeout_s,
    )
    bridge = AtlasMCPBridge(cfg)
    return MCPHTTPServer((host, int(port)), bridge)


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Atlas 24/7 Agent & OpenAI ChatGPT Dots Scope-Guarded MCP Server"
    )
    parser.add_argument(
        "--transport",
        choices=("stdio", "http"),
        default="stdio",
        help="MCP transport: 'stdio' (local 24/7 agents, default) or 'http' (Streamable HTTP/SSE on 127.0.0.1:8796).",
    )
    parser.add_argument(
        "--mode",
        choices=("local", "cloud"),
        default=None,
        help="Security scope mode (defaults to 'local' for stdio, 'cloud' for http).",
    )
    parser.add_argument(
        "--host",
        default=DEFAULT_HOST,
        help=f"Loopback bind host for HTTP mode (default {DEFAULT_HOST}).",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=DEFAULT_PORT,
        help=f"Loopback port for HTTP mode (default {DEFAULT_PORT}).",
    )
    parser.add_argument(
        "--sidecar-url",
        default=os.environ.get("ATLAS_SIDECAR_URL", DEFAULT_SIDECAR_URL),
        help=f"Loopback Atlas ICM sidecar URL (default {DEFAULT_SIDECAR_URL}).",
    )
    parser.add_argument(
        "--anythingllm-url",
        default=os.environ.get("ANYTHINGLLM_URL", DEFAULT_ANYTHINGLLM_URL),
        help=f"Loopback Atlas server URL (default {DEFAULT_ANYTHINGLLM_URL}).",
    )
    parser.add_argument(
        "--anythingllm-api-key",
        default=None,
        help="Optional Atlas API key (defaults to ANYTHINGLLM_API_KEY env var).",
    )
    parser.add_argument(
        "--auth-token",
        default=None,
        help="Bearer auth token for HTTP cloud mode (defaults to ATLAS_MCP_AUTH_TOKEN env var).",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=120.0,
        help="Upstream loopback HTTP timeout in seconds (default 120).",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_arg_parser().parse_args(argv)
    mode = args.mode or ("local" if args.transport == "stdio" else "cloud")
    api_key = args.anythingllm_api_key or os.environ.get("ANYTHINGLLM_API_KEY")
    auth_token = args.auth_token or os.environ.get("ATLAS_MCP_AUTH_TOKEN")
    # The same place as in anything-llm/server/utils/atlas/bridgeKey.js.
    key_file = Path(
        os.environ.get("ATLAS_BRIDGE_KEY_FILE")
        or Path(__file__).resolve().parents[2] / ".local" / "atlas-bridge.key"
    )

    if args.transport == "stdio":
        cfg = BridgeConfig(
            sidecar_url=args.sidecar_url,
            anythingllm_url=args.anythingllm_url,
            anythingllm_api_key=api_key,
            key_file=key_file,
            mode=mode,
            auth_token=auth_token,
            require_auth=False,
            http_timeout_s=args.timeout,
        )
        bridge = AtlasMCPBridge(cfg)
        return run_stdio_loop(bridge)

    try:
        server = create_http_server(
            host=args.host,
            port=args.port,
            sidecar_url=args.sidecar_url,
            anythingllm_url=args.anythingllm_url,
            anythingllm_api_key=api_key,
            key_file=key_file,
            mode=mode,
            auth_token=auth_token,
            require_auth=(mode == "cloud" or bool(auth_token)),
            http_timeout_s=args.timeout,
        )
    except OSError as error:
        if error.errno not in (errno.EADDRINUSE, errno.EACCES):
            raise
        print(
            f"Port {args.port} is already in use, probably by an Atlas that already runs. This second bridge was not started.",
            file=sys.stderr,
        )
        return 1
    actual_host, actual_port = server.server_address[:2]
    print(
        json.dumps(
            {
                "status": "listening",
                "service": SERVER_NAME,
                "url": f"http://{actual_host}:{actual_port}/mcp",
                "health_url": f"http://{actual_host}:{actual_port}/health",
                "mode": server.bridge.config.mode,
                "auth_required": server.bridge.config.require_auth,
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
