"""Local Atlas Cloud-Inbox Sync Client for the Ephemeral Instagram DM Relay.

Persists relay URL, Bearer sync token, and target workspace strictly inside
the gitignored ICM vault root (``<vault_root>/_cloud_relay_config.json``).
Never exposes plaintext tokens in status responses or error messages.

Pull flow (outbound HTTPS only — zero port forwarding):
  1. GET  <relay_url>/api/queue  (Authorization: Bearer <token>)
  2. Download each queued .mp4 into a temporary staging path (100 MB cap)
  3. Run full local ``process_reel_to_vault()`` pipeline
     (01-originals storage + poster.jpg + faster-whisper + qwen3-vl:4b +
      7-section Lessons + GitHub Repo Auto-Extractor + 02-parsed/*.md)
  4. Index into ``icm_facts.db`` via ``extract_and_index_document()``
  5. POST <relay_url>/api/ack   (the relay then deletes its copy of the .mp4)
"""

from __future__ import annotations

from datetime import datetime, timezone
import ipaddress
import json
import os
from pathlib import Path
import re
import socket
import tempfile
import threading
from typing import Any, Callable
import urllib.error
import urllib.request
from urllib.parse import urlsplit

from analyst_engine import extract_and_index_document
from icm_vault import (
    ICMVault,
    _atomic_write_text,
    sanitize_filename,
    validate_slug,
)
from media_worker import (
    MediaWorkerError,
    process_reel_to_vault,
)


class CloudSyncError(Exception):
    """Metadata-only error for cloud relay config or sync failures."""


CLOUD_CONFIG_FILENAME = "_cloud_relay_config.json"
DEFAULT_CLOUD_WORKSPACE = "saved-reels"
MAX_CLOUD_REEL_BYTES = 100 * 1024 * 1024  # 100 MB cap
_CONFIG_LOCK = threading.Lock()


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def mask_bearer_token(token: str | None) -> str:
    """Return a safe masked preview such as ``****1234`` (never the full token)."""
    clean = str(token or "").strip()
    if not clean:
        return ""
    if len(clean) <= 4:
        return "****"
    return f"****{clean[-4:]}"


def validate_cloud_url(
    raw_url: str,
    *,
    label: str = "relay_url",
    allow_loopback: bool = False,
) -> str:
    """Validate an outbound cloud relay or signed-download URL safely."""
    if not isinstance(raw_url, str) or not raw_url.strip():
        raise CloudSyncError(f"{label} must be a non-empty URL")
    clean = raw_url.strip().rstrip("/")
    if any(ch.isspace() for ch in clean):
        raise CloudSyncError(f"{label} must not contain whitespace")

    parsed = urlsplit(clean)
    scheme = (parsed.scheme or "").lower()
    host = (parsed.hostname or "").lower().rstrip(".")
    if not host:
        raise CloudSyncError(f"{label} is missing a hostname")
    if parsed.username or parsed.password or "@" in parsed.netloc:
        raise CloudSyncError(f"{label} must not contain embedded credentials")

    is_loopback = False
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        if host == "localhost" or host.endswith(".localhost"):
            is_loopback = True
        elif host.endswith((".local", ".internal")) or "." not in host:
            raise CloudSyncError(f"{label} must target a public HTTPS host") from None
    else:
        target_ip = getattr(ip, "ipv4_mapped", None) or ip
        if target_ip.is_loopback:
            is_loopback = True
        elif target_ip.is_private or target_ip.is_link_local or target_ip.is_reserved:
            raise CloudSyncError(f"{label} must not target private or link-local IP addresses")

    if is_loopback:
        if not allow_loopback:
            raise CloudSyncError(f"{label} must not target loopback addresses")
        if scheme not in ("http", "https"):
            raise CloudSyncError(f"{label} must use http or https")
    else:
        if scheme != "https":
            raise CloudSyncError(f"{label} must use https://")

    return clean


def _is_loopback_url(url: str) -> bool:
    host = (urlsplit(url).hostname or "").lower().rstrip(".")
    if host == "localhost" or host.endswith(".localhost"):
        return True
    try:
        ip = ipaddress.ip_address(host)
        target_ip = getattr(ip, "ipv4_mapped", None) or ip
        return bool(target_ip.is_loopback)
    except ValueError:
        return False


def _config_path(vault: ICMVault) -> Path:
    return vault.vault_root / CLOUD_CONFIG_FILENAME


def _load_raw_config(vault: ICMVault) -> dict[str, Any]:
    path = _config_path(vault)
    if not path.exists():
        return {
            "enabled": False,
            "relay_url": "",
            "bearer_token": "",
            "target_workspace": DEFAULT_CLOUD_WORKSPACE,
            "auto_purge": True,
            "updated_at": None,
            "last_sync_at": None,
            "last_sync_summary": None,
        }
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        raise CloudSyncError("cloud relay configuration file is unreadable or corrupted") from None
    if not isinstance(data, dict):
        raise CloudSyncError("cloud relay configuration must be a JSON object")
    return {
        "enabled": bool(data.get("enabled", True)),
        "relay_url": str(data.get("relay_url") or "").strip(),
        "bearer_token": str(data.get("bearer_token") or "").strip(),
        "target_workspace": str(data.get("target_workspace") or DEFAULT_CLOUD_WORKSPACE).strip()
        or DEFAULT_CLOUD_WORKSPACE,
        "auto_purge": bool(data.get("auto_purge", True)),
        "updated_at": data.get("updated_at"),
        "last_sync_at": data.get("last_sync_at"),
        "last_sync_summary": data.get("last_sync_summary"),
    }


def _save_raw_config(vault: ICMVault, data: dict[str, Any]) -> None:
    path = _config_path(vault)
    _atomic_write_text(path, json.dumps(data, indent=2, ensure_ascii=False, sort_keys=True) + "\n")
    try:
        if os.name != "nt":
            os.chmod(path, 0o600)
    except OSError:
        pass


def _public_config_view(raw: dict[str, Any]) -> dict[str, Any]:
    relay_url = str(raw.get("relay_url") or "").strip()
    token = str(raw.get("bearer_token") or "").strip()
    return {
        "configured": bool(relay_url and token),
        "enabled": bool(raw.get("enabled", False)) if (relay_url and token) else False,
        "relay_url": relay_url or None,
        "token_preview": mask_bearer_token(token),
        "target_workspace": str(raw.get("target_workspace") or DEFAULT_CLOUD_WORKSPACE),
        "auto_purge": bool(raw.get("auto_purge", True)),
        "updated_at": raw.get("updated_at"),
        "last_sync_at": raw.get("last_sync_at"),
        "last_sync_summary": raw.get("last_sync_summary"),
    }


def get_cloud_config(vault: ICMVault) -> dict[str, Any]:
    """Return sanitized cloud relay configuration (never returns plaintext token)."""
    with _CONFIG_LOCK:
        raw = _load_raw_config(vault)
    return _public_config_view(raw)


def save_cloud_config(
    vault: ICMVault,
    *,
    relay_url: str | None = None,
    bearer_token: str | None = None,
    target_workspace: str | None = None,
    enabled: bool | None = None,
    auto_purge: bool | None = None,
    clear_token: bool = False,
    allow_loopback: bool = False,
) -> dict[str, Any]:
    """Validate and persist cloud relay configuration inside `<vault_root>/_cloud_relay_config.json`."""
    with _CONFIG_LOCK:
        cfg = _load_raw_config(vault)

        if relay_url is not None:
            clean_url_str = str(relay_url).strip()
            if clean_url_str == "":
                cfg["relay_url"] = ""
            else:
                cfg["relay_url"] = validate_cloud_url(
                    clean_url_str,
                    label="relay_url",
                    allow_loopback=allow_loopback,
                )

        if clear_token:
            cfg["bearer_token"] = ""
        elif bearer_token is not None:
            tok = str(bearer_token).strip()
            if tok and len(tok) < 8:
                raise CloudSyncError("bearer_token must be at least 8 characters")
            if tok and any(ch.isspace() for ch in tok):
                raise CloudSyncError("bearer_token must not contain whitespace")
            if tok:
                cfg["bearer_token"] = tok

        if target_workspace is not None:
            cfg["target_workspace"] = validate_slug(str(target_workspace))

        if auto_purge is not None:
            cfg["auto_purge"] = bool(auto_purge)

        if enabled is not None:
            cfg["enabled"] = bool(enabled)
        elif cfg["relay_url"] and cfg["bearer_token"]:
            cfg["enabled"] = True

        cfg["updated_at"] = _utc_now()
        _save_raw_config(vault, cfg)
        return _public_config_view(cfg)


def _open_url(req: urllib.request.Request, *, timeout_s: float) -> Any:
    if _is_loopback_url(req.full_url):
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        return opener.open(req, timeout=float(timeout_s))
    return urllib.request.urlopen(req, timeout=float(timeout_s))


def _relay_json_request(
    url: str,
    *,
    method: str,
    bearer_token: str,
    body: dict[str, Any] | None = None,
    timeout_s: float = 30.0,
) -> dict[str, Any]:
    headers = {
        "Authorization": f"Bearer {bearer_token}",
        "Accept": "application/json",
        "User-Agent": "Atlas-Cloud-Sync/0.1",
    }
    data_bytes = None
    if body is not None:
        headers["Content-Type"] = "application/json; charset=utf-8"
        data_bytes = json.dumps(body).encode("utf-8")

    req = urllib.request.Request(url, data=data_bytes, headers=headers, method=method)
    try:
        with _open_url(req, timeout_s=timeout_s) as resp:
            status = int(getattr(resp, "status", 200))
            raw = resp.read(4 * 1024 * 1024)
    except urllib.error.HTTPError as exc:
        detail = ""
        try:
            err_body = exc.read(4096).decode("utf-8", errors="replace").strip()
            parsed_err = json.loads(err_body)
            if isinstance(parsed_err, dict) and parsed_err.get("error"):
                detail = f": {parsed_err['error']}"
        except Exception:
            detail = ""
        raise CloudSyncError(f"Cloud relay {method} failed with HTTP {exc.code}{detail}") from None
    except (urllib.error.URLError, TimeoutError, socket.timeout, OSError) as exc:
        raise CloudSyncError(f"Cloud relay request failed: {type(exc).__name__}") from None

    if status < 200 or status >= 300:
        raise CloudSyncError(f"Cloud relay {method} returned HTTP {status}")

    try:
        parsed = json.loads(raw.decode("utf-8", errors="replace") or "{}")
    except json.JSONDecodeError:
        raise CloudSyncError("Cloud relay returned invalid JSON response") from None
    if not isinstance(parsed, dict):
        raise CloudSyncError("Cloud relay response must be a JSON object")
    return parsed


def _download_signed_reel(
    download_url: str,
    dest_path: Path,
    *,
    allow_loopback: bool = False,
    max_bytes: int = MAX_CLOUD_REEL_BYTES,
    timeout_s: float = 60.0,
) -> int:
    clean_url = validate_cloud_url(
        download_url,
        label="download_url",
        allow_loopback=allow_loopback,
    )
    req = urllib.request.Request(
        clean_url,
        headers={"User-Agent": "Atlas-Cloud-Sync/0.1"},
        method="GET",
    )
    try:
        with _open_url(req, timeout_s=timeout_s) as resp:
            status = int(getattr(resp, "status", 200))
            if status < 200 or status >= 300:
                raise CloudSyncError(f"Signed reel download returned HTTP {status}")
            cl_hdr = resp.headers.get("Content-Length")
            if cl_hdr:
                try:
                    if int(cl_hdr) > max_bytes:
                        raise CloudSyncError(
                            f"Queued reel exceeds maximum permitted size ({max_bytes} bytes)"
                        )
                except ValueError:
                    pass
            total = 0
            with dest_path.open("wb") as fh:
                while True:
                    chunk = resp.read(256 * 1024)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > max_bytes:
                        raise CloudSyncError(
                            f"Queued reel exceeds maximum permitted size ({max_bytes} bytes)"
                        )
                    fh.write(chunk)
    except CloudSyncError:
        dest_path.unlink(missing_ok=True)
        raise
    except urllib.error.HTTPError as exc:
        dest_path.unlink(missing_ok=True)
        raise CloudSyncError(f"Signed reel download failed with HTTP {exc.code}") from None
    except (urllib.error.URLError, TimeoutError, socket.timeout, OSError) as exc:
        dest_path.unlink(missing_ok=True)
        raise CloudSyncError(f"Signed reel download failed: {type(exc).__name__}") from None

    if total <= 0:
        dest_path.unlink(missing_ok=True)
        raise CloudSyncError("Downloaded reel file is empty")
    return total


def _build_reel_filename(item: dict[str, Any]) -> str:
    video_id = str(item.get("video_id") or "").strip()
    item_id = str(item.get("id") or "reel").strip()
    raw_token = video_id or item_id[:16]
    safe_token = re.sub(r"[^A-Za-z0-9._-]+", "-", raw_token).strip("-") or "reel"
    ctype = str(item.get("content_type") or "video/mp4").lower()
    ext = ".webm" if "webm" in ctype else ".mp4"
    return sanitize_filename(f"ig-reel-{safe_token[:64]}{ext}")


def _combine_caption_and_note(caption: str | None, user_note: str | None) -> str | None:
    cap = str(caption or "").strip()
    note = str(user_note or "").strip()
    if cap and note:
        return f"{cap}\n\nUser Note: {note}"
    return cap or note or None


def sync_cloud_inbox(
    vault: ICMVault,
    *,
    ollama_url: str | None = None,
    target_workspace: str | None = None,
    vision_model: str = "qwen3-vl:4b",
    summary_model: str = "qwen3:4b-instruct",
    stt_model: str = "tiny",
    enable_stt: bool = True,
    enrich_github: bool = True,
    create_repo_cards: bool = True,
    keep_alive: str = "2m",
    purge: bool | None = None,
    allow_loopback: bool = False,
    timeout_s: float = 60.0,
    max_reel_bytes: int = MAX_CLOUD_REEL_BYTES,
    reel_processor: Callable[..., dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Pull queued Instagram Reels from the cloud relay, ingest locally, and ack/purge cloud copies."""
    with _CONFIG_LOCK:
        cfg = _load_raw_config(vault)

    relay_url = str(cfg.get("relay_url") or "").strip()
    bearer_token = str(cfg.get("bearer_token") or "").strip()
    if not relay_url or not bearer_token:
        raise CloudSyncError(
            "Cloud relay is not configured; set relay_url and bearer_token via POST /inbox/cloud-config"
        )

    clean_relay = validate_cloud_url(
        relay_url,
        label="relay_url",
        allow_loopback=allow_loopback,
    )
    ws_slug = validate_slug(
        str(target_workspace or cfg.get("target_workspace") or DEFAULT_CLOUD_WORKSPACE)
    )
    effective_purge = cfg.get("auto_purge", True) if purge is None else bool(purge)

    if not (vault.workspaces_dir / ws_slug).is_dir():
        vault.create_workspace(
            ws_slug,
            description="Saved Instagram Reels synced from ephemeral cloud mailbox",
        )

    queue_resp = _relay_json_request(
        f"{clean_relay}/api/queue",
        method="GET",
        bearer_token=bearer_token,
        timeout_s=timeout_s,
    )
    raw_items = queue_resp.get("items")
    if not isinstance(raw_items, list):
        raise CloudSyncError("Cloud relay /api/queue response missing 'items' list")

    processor = reel_processor or process_reel_to_vault
    synced_count = 0
    failed_count = 0
    item_results: list[dict[str, Any]] = []

    with tempfile.TemporaryDirectory(prefix="atlas_cloud_sync_") as tmp_dir_str:
        tmp_dir = Path(tmp_dir_str)

        for raw_item in raw_items:
            if not isinstance(raw_item, dict):
                continue
            item_id = str(raw_item.get("id") or "").strip()
            download_url = str(raw_item.get("download_url") or "").strip()
            if not item_id or not download_url:
                failed_count += 1
                item_results.append(
                    {
                        "queue_id": item_id or None,
                        "workspace": ws_slug,
                        "status": "failed",
                        "acked": False,
                        "deleted_storage": False,
                        "error": "Queue item missing id or download_url",
                    }
                )
                continue

            filename = _build_reel_filename(raw_item)
            staged_path = tmp_dir / filename

            try:
                byte_size = _download_signed_reel(
                    download_url,
                    staged_path,
                    allow_loopback=allow_loopback,
                    max_bytes=max_reel_bytes,
                    timeout_s=timeout_s,
                )
                combined_caption = _combine_caption_and_note(
                    raw_item.get("caption"),
                    raw_item.get("user_note"),
                )
                reel_res = processor(
                    vault,
                    ws_slug,
                    file_path=staged_path,
                    allow_network=False,
                    ollama_url=ollama_url,
                    vision_model=vision_model,
                    summary_model=summary_model,
                    stt_model=stt_model,
                    enable_stt=enable_stt,
                    enrich_github=enrich_github,
                    create_repo_cards=create_repo_cards,
                    keep_alive=keep_alive,
                    caption=combined_caption,
                )

                extract_and_index_document(
                    vault,
                    reel_res["workspace"],
                    reel_res["original_filename"],
                    reel_res["markdown"],
                    metadata={
                        "source_id": reel_res["source_id"],
                        "source_type": "saved_reel",
                        "original_filename": reel_res["original_filename"],
                        "parsed_filename": f"{reel_res['source_id']}.md",
                    },
                )

                # Local vault storage + parsing + icm_facts.db indexing succeeded:
                # now acknowledge, so that the relay deletes its copy of the MP4
                ack_resp = _relay_json_request(
                    f"{clean_relay}/api/ack",
                    method="POST",
                    bearer_token=bearer_token,
                    body={"id": item_id, "purge": effective_purge},
                    timeout_s=timeout_s,
                )
                acked = bool(ack_resp.get("ok", False))
                deleted_storage = bool(ack_resp.get("deleted_storage", False))

                synced_count += 1
                item_results.append(
                    {
                        "queue_id": item_id,
                        "video_id": raw_item.get("video_id"),
                        "workspace": reel_res["workspace"],
                        "source_id": reel_res["source_id"],
                        "sha256": reel_res.get("sha256"),
                        "byte_size": byte_size,
                        "deduplicated": bool(reel_res.get("deduplicated", False)),
                        "original_filename": reel_res["original_filename"],
                        "stored_filename": reel_res["stored_filename"],
                        "original_url": reel_res.get("original_url"),
                        "thumbnail_filename": reel_res.get("thumbnail_filename"),
                        "thumbnail_url": reel_res.get("thumbnail_url"),
                        "parsed_filename": f"{reel_res['source_id']}.md",
                        "relative_parsed_path": reel_res.get("relative_parsed_path"),
                        "parser_used": f"media_worker:{reel_res.get('extraction_mode', 'scene_change')}",
                        "doc_type": "video",
                        "silent_clip": bool(reel_res.get("silent_clip", False)),
                        "stt_status": reel_res.get("stt_status"),
                        "vision_status": reel_res.get("vision_status"),
                        "lessons_status": reel_res.get("lessons_status"),
                        "locators": reel_res.get("locators") or [],
                        "github_repos": reel_res.get("github_repos") or [],
                        "repo_cards": reel_res.get("repo_cards") or [],
                        "markdown": reel_res.get("markdown") or "",
                        "acked": acked,
                        "deleted_storage": deleted_storage,
                        "status": "synced",
                    }
                )
            except (CloudSyncError, MediaWorkerError, Exception) as exc:
                failed_count += 1
                item_results.append(
                    {
                        "queue_id": item_id,
                        "video_id": raw_item.get("video_id"),
                        "workspace": ws_slug,
                        "status": "failed",
                        "acked": False,
                        "deleted_storage": False,
                        "error": str(exc),
                    }
                )
            finally:
                staged_path.unlink(missing_ok=True)

    synced_at = _utc_now()
    summary = {
        "queued_found": len(raw_items),
        "synced": synced_count,
        "failed": failed_count,
        "workspace": ws_slug,
    }
    with _CONFIG_LOCK:
        latest = _load_raw_config(vault)
        latest["last_sync_at"] = synced_at
        latest["last_sync_summary"] = summary
        _save_raw_config(vault, latest)

    return {
        "workspace": ws_slug,
        "queued_found": len(raw_items),
        "synced": synced_count,
        "failed": failed_count,
        "synced_at": synced_at,
        "items": item_results,
    }
