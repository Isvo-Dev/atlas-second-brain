"""Cross-platform local reel, speech, vision & lesson-synthesis worker for Atlas ICM Vault Sidecar.

Upgraded pipeline:
  - Poster Thumbnail (``<stem>-poster.jpg``) extracted via ``ffmpeg`` into ``01-originals/``.
  - Scene-change keyframe extraction (``select='eq(n,0)+gt(scene,0.3)'``) with uniform fallback.
  - Local speech transcription via ``faster-whisper`` (MIT, CPU ``int8``, MacBook Air safe)
    with graceful fallback if unavailable and strict **MEDIA-04 silent-clip honesty**.
  - Loopback-only Ollama ``qwen3-vl:4b`` visual + OCR inspection (``think: False``,
    ``num_predict: 768``, ``keep_alive: "2m"``) capturing on-screen text, GitHub repos, tools,
    and key visual steps.
  - Structured lesson synthesis pass via local Ollama ``qwen3:4b-instruct`` (with clean
    deterministic fallback when Ollama is offline).
  - Automatic GitHub repository extraction & README card generation via ``github_extractor.py``.
"""

from __future__ import annotations

import base64
from datetime import datetime, timezone
import hashlib
import inspect
import ipaddress
import json
import math
import os
from pathlib import Path
import re
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
from typing import Any, Callable
import urllib.error
from urllib.parse import urlsplit
import urllib.request
import wave

from github_extractor import enrich_github_repos, write_repo_cards_to_vault
from icm_vault import ICMVault, ICMVaultError, _confine_path, sanitize_filename, validate_slug


class MediaWorkerError(Exception):
    """Metadata-only error for local media processing or confinement failures."""


VIDEO_EXTS: frozenset[str] = frozenset({".mp4", ".mov", ".mkv", ".webm", ".m4v", ".avi"})
AUDIO_EXTS: frozenset[str] = frozenset({".mp3", ".m4a", ".wav", ".ogg", ".flac"})
_ALLOWED_LOOPBACK_HOSTS: frozenset[str] = frozenset({"127.0.0.1", "localhost"})
_FORBIDDEN_YTDLP_FLAGS: frozenset[str] = frozenset(
    {
        "--cookies",
        "--cookies-from-browser",
        "--username",
        "--password",
        "--no-check-certificates",
        "--netrc",
        "--ap-username",
        "--ap-password",
    }
)
_INCOMPLETE_SUFFIXES: frozenset[str] = frozenset({".part", ".ytdl", ".tmp"})
_GENERATED_FRAME_RE = re.compile(r"frame_\d{4}\.jpg\Z")
_SHOWINFO_PTS_RE = re.compile(r"pts_time:\s*([0-9]+(?:\.[0-9]+)?)")
_URL_EXTRACT_RE = re.compile(r"https?://[^\s<>)\]}\"'`]+", re.IGNORECASE)
_MAX_FRAME_BYTES: int = 20 * 1024 * 1024
_DEFAULT_VISION_MODEL = "qwen3-vl:4b"
_DEFAULT_SUMMARY_MODEL = "qwen3:4b-instruct"
_DEFAULT_STT_MODEL = "tiny"
_DEFAULT_KEEP_ALIVE = "2m"
_LOCAL_VISION_FAMILIES: tuple[str, ...] = (
    "qwen3-vl",
    "qwen2.5vl",
    "qwen2-vl",
    "llava",
    "minicpm-v",
    "llama3.2-vision",
    "moondream",
    "gemma3",
)

_WHISPER_LOCK = threading.Lock()
_WHISPER_MODEL_CACHE: dict[tuple[str, str, str], Any] = {}
try:
    from faster_whisper import WhisperModel as _WhisperModelClass  # type: ignore[import-not-found]
    _FASTER_WHISPER_AVAILABLE = True
except Exception:
    _WhisperModelClass = None
    _FASTER_WHISPER_AVAILABLE = False


def is_faster_whisper_available() -> bool:
    """Return True when ``faster-whisper`` is importable in this Python environment."""
    return bool(_FASTER_WHISPER_AVAILABLE and _WhisperModelClass is not None)


def _default_whisper_download_root() -> str | None:
    env_dir = os.environ.get("ATLAS_WHISPER_MODELS_DIR")
    if env_dir and env_dir.strip():
        return str(Path(env_dir.strip()).resolve(strict=False))
    repo_root = Path(__file__).resolve().parents[2]
    local_dir = repo_root / ".local" / "whisper-models"
    if local_dir.is_dir():
        return str(local_dir.resolve(strict=True))
    return None


def _get_whisper_model(
    model_size: str = _DEFAULT_STT_MODEL,
    *,
    device: str = "cpu",
    compute_type: str = "int8",
) -> Any:
    if not is_faster_whisper_available():
        return None
    key = (str(model_size), str(device), str(compute_type))
    with _WHISPER_LOCK:
        cached = _WHISPER_MODEL_CACHE.get(key)
        if cached is not None:
            return cached
        os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
        download_root = _default_whisper_download_root()
        kwargs: dict[str, Any] = {
            "device": device,
            "compute_type": compute_type,
        }
        if download_root:
            kwargs["download_root"] = download_root
        try:
            model = _WhisperModelClass(model_size, local_files_only=True, **kwargs)
        except Exception:
            model = _WhisperModelClass(model_size, **kwargs)
        _WHISPER_MODEL_CACHE[key] = model
        return model


def transcribe_audio_with_faster_whisper(
    file_path: Path | str,
    *,
    model_size: str = _DEFAULT_STT_MODEL,
    device: str = "cpu",
    compute_type: str = "int8",
    ffmpeg_bin: str | None = None,
    timeout_s: float = 120.0,
) -> dict[str, Any]:
    """Transcribe an audio-bearing media file locally using CPU int8 ``faster-whisper``.

    Callers MUST check ``probe["has_audio"]`` first (MEDIA-04 silent-clip honesty).
    Gracefully degrades when ``faster-whisper`` is unavailable.
    """
    if not is_faster_whisper_available():
        return {
            "status": "stt_unavailable",
            "segments": [],
            "language": None,
            "model": model_size,
        }

    resolved = _validate_existing_file(file_path, "file_path")
    ffmpeg = find_media_binaries(ffmpeg_bin=ffmpeg_bin)["ffmpeg"]
    tmp_wav_dir = None
    audio_input = str(resolved)

    try:
        if ffmpeg is not None:
            tmp_wav_dir = tempfile.TemporaryDirectory(prefix="atlas_stt_wav_")
            wav_path = Path(tmp_wav_dir.name) / "audio_16k.wav"
            cmd = [
                ffmpeg,
                "-hide_banner",
                "-loglevel",
                "error",
                "-nostdin",
                "-i",
                str(resolved),
                "-vn",
                "-ac",
                "1",
                "-ar",
                "16000",
                "-f",
                "wav",
                "-y",
                str(wav_path),
            ]
            proc = subprocess.run(cmd, **_subprocess_kwargs(min(timeout_s, 45.0)))
            if proc.returncode == 0 and wav_path.is_file() and wav_path.stat().st_size > 44:
                audio_input = str(wav_path)

        model = _get_whisper_model(model_size=model_size, device=device, compute_type=compute_type)
        if model is None:
            return {
                "status": "stt_unavailable",
                "segments": [],
                "language": None,
                "model": model_size,
            }

        try:
            raw_segments, info = model.transcribe(
                audio_input,
                beam_size=1,
                vad_filter=True,
                condition_on_previous_text=False,
            )
            seg_list = list(raw_segments)
        except Exception:
            # Retry once without VAD if onnxruntime silero VAD encounters an edge-case clip
            raw_segments, info = model.transcribe(
                audio_input,
                beam_size=1,
                vad_filter=False,
                condition_on_previous_text=False,
            )
            seg_list = list(raw_segments)

        segments: list[dict[str, Any]] = []
        for seg in seg_list:
            text = str(getattr(seg, "text", "") or "").strip()
            if not text:
                continue
            # Filter out high no_speech_prob hallucinations on music/tone clips
            no_speech_prob = float(getattr(seg, "no_speech_prob", 0.0) or 0.0)
            if no_speech_prob >= 0.85 and len(text.split()) <= 3:
                continue
            segments.append(
                {
                    "start_s": round(float(getattr(seg, "start", 0.0) or 0.0), 2),
                    "end_s": round(float(getattr(seg, "end", 0.0) or 0.0), 2),
                    "text": text,
                }
            )

        lang = getattr(info, "language", None) if info is not None else None
        status = "transcribed" if segments else "no_speech_detected"
        return {
            "status": status,
            "segments": segments,
            "language": str(lang) if lang else None,
            "model": model_size,
        }
    except Exception:
        return {
            "status": "stt_error",
            "segments": [],
            "language": None,
            "model": model_size,
        }
    finally:
        if tmp_wav_dir is not None:
            tmp_wav_dir.cleanup()


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _subprocess_kwargs(timeout_s: float) -> dict[str, Any]:
    kwargs: dict[str, Any] = {
        "capture_output": True,
        "text": True,
        "encoding": "utf-8",
        "errors": "replace",
        "timeout": float(timeout_s),
        "check": False,
        "stdin": subprocess.DEVNULL,
    }
    if sys.platform == "win32" and hasattr(subprocess, "CREATE_NO_WINDOW"):
        kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
    return kwargs


def _hash_file(path: Path) -> tuple[str, int]:
    digest = hashlib.sha256()
    total = 0
    with path.open("rb") as fh:
        while chunk := fh.read(1024 * 1024):
            digest.update(chunk)
            total += len(chunk)
    return digest.hexdigest(), total


def _validate_existing_file(file_path: Path | str, label: str = "file_path") -> Path:
    raw = Path(file_path)
    if "\x00" in str(raw):
        raise MediaWorkerError(f"{label} contains null byte")
    if raw.is_symlink():
        raise MediaWorkerError(f"{label} must not be a symlink")
    if not raw.is_file():
        raise MediaWorkerError(f"{label} does not exist or is not a regular file")
    return raw.resolve(strict=True)


def validate_loopback_ollama_url(ollama_url: str | None) -> str | None:
    if ollama_url is None:
        return None
    if not isinstance(ollama_url, str) or not ollama_url.strip():
        raise MediaWorkerError("ollama_url must be None or a non-empty loopback URL")
    parsed = urlsplit(ollama_url.strip())
    if parsed.scheme.lower() not in ("http", "https"):
        raise MediaWorkerError("ollama_url must use http or https scheme")
    hostname = (parsed.hostname or "").lower()
    if hostname not in _ALLOWED_LOOPBACK_HOSTS:
        raise MediaWorkerError("ollama_url must target loopback (127.0.0.1 or localhost) only")
    return ollama_url.strip().rstrip("/")


def find_media_binaries(
    *,
    ffmpeg_bin: str | None = None,
    ffprobe_bin: str | None = None,
    ytdlp_bin: str | None = None,
) -> dict[str, str | None]:
    def _resolve(explicit: str | None, name: str) -> str | None:
        if explicit:
            p = Path(explicit)
            if p.is_file() and not p.is_symlink():
                return str(p.resolve(strict=True))
            return shutil.which(explicit)
        return shutil.which(name)

    ffmpeg = _resolve(ffmpeg_bin, "ffmpeg")
    ffprobe = _resolve(ffprobe_bin, "ffprobe")
    if ffprobe is None and ffmpeg is not None:
        sib = Path(ffmpeg).with_name(f"ffprobe{Path(ffmpeg).suffix}")
        if sib.is_file() and not sib.is_symlink():
            ffprobe = str(sib.resolve(strict=True))
    if ffmpeg is None and ffprobe is not None:
        sib = Path(ffprobe).with_name(f"ffmpeg{Path(ffprobe).suffix}")
        if sib.is_file() and not sib.is_symlink():
            ffmpeg = str(sib.resolve(strict=True))
    ytdlp = _resolve(ytdlp_bin, "yt-dlp")
    return {"ffmpeg": ffmpeg, "ffprobe": ffprobe, "yt-dlp": ytdlp}


def probe_media(
    file_path: Path | str,
    *,
    ffprobe_bin: str | None = None,
    timeout_s: float = 15.0,
) -> dict[str, Any]:
    """Inspect a local video/audio file with ``ffprobe``."""
    resolved = _validate_existing_file(file_path, "file_path")
    bins = find_media_binaries(ffprobe_bin=ffprobe_bin)
    ffprobe = bins["ffprobe"]
    if ffprobe is None:
        raise MediaWorkerError("ffprobe binary is unavailable")

    cmd = [
        ffprobe,
        "-v",
        "quiet",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        str(resolved),
    ]
    try:
        proc = subprocess.run(cmd, **_subprocess_kwargs(timeout_s))
    except subprocess.TimeoutExpired:
        raise MediaWorkerError("ffprobe timed out") from None
    except OSError:
        raise MediaWorkerError("ffprobe failed to execute") from None

    if proc.returncode != 0:
        raise MediaWorkerError("ffprobe reported unreadable or invalid media")

    try:
        payload = json.loads(proc.stdout or "")
    except json.JSONDecodeError:
        raise MediaWorkerError("ffprobe returned invalid JSON") from None

    raw_streams = payload.get("streams") if isinstance(payload, dict) else None
    raw_format = payload.get("format") if isinstance(payload, dict) else None
    if not isinstance(raw_streams, list) or not raw_streams or not isinstance(raw_format, dict):
        raise MediaWorkerError("media file contains no playable streams")

    video_stream = None
    audio_stream = None
    for s in raw_streams:
        if not isinstance(s, dict):
            continue
        ctype = s.get("codec_type")
        if ctype == "video" and video_stream is None:
            disp = s.get("disposition")
            if not (isinstance(disp, dict) and disp.get("attached_pic") == 1):
                video_stream = s
        elif ctype == "audio" and audio_stream is None:
            audio_stream = s

    has_video = video_stream is not None
    has_audio = audio_stream is not None
    if not has_video and not has_audio:
        raise MediaWorkerError("media file has neither video nor audio streams")

    duration_s = 0.0
    for candidate in [raw_format.get("duration")] + [
        s.get("duration") for s in raw_streams if isinstance(s, dict)
    ]:
        if candidate is None or isinstance(candidate, bool):
            continue
        try:
            val = float(candidate)
            if math.isfinite(val) and val >= 0.0:
                duration_s = round(val, 6)
                break
        except (TypeError, ValueError):
            continue

    raw_tags = raw_format.get("tags") if isinstance(raw_format.get("tags"), dict) else {}
    format_tags = {
        str(k).lower(): str(v).strip()
        for k, v in raw_tags.items()
        if isinstance(k, str) and isinstance(v, (str, int, float)) and str(v).strip()
    }

    return {
        "duration_s": duration_s,
        "has_video": has_video,
        "has_audio": has_audio,
        "audio_present": has_audio,
        "silent_clip": not has_audio,
        "width": video_stream.get("width") if video_stream else None,
        "height": video_stream.get("height") if video_stream else None,
        "codec_video": video_stream.get("codec_name") if video_stream else None,
        "codec_audio": audio_stream.get("codec_name") if audio_stream else None,
        "streams": len(raw_streams),
        "format_tags": format_tags,
    }


def extract_poster_thumbnail(
    file_path: Path | str,
    out_path: Path | str,
    *,
    duration_s: float | None = None,
    preferred_timestamp_s: float | None = None,
    ffmpeg_bin: str | None = None,
    timeout_s: float = 20.0,
) -> dict[str, Any] | None:
    """Extract a crisp JPEG poster keyframe (``<stem>-poster.jpg``) via ``ffmpeg``."""
    resolved = _validate_existing_file(file_path, "file_path")
    ffmpeg = find_media_binaries(ffmpeg_bin=ffmpeg_bin)["ffmpeg"]
    if ffmpeg is None:
        return None

    target = Path(out_path)
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.is_symlink():
        raise MediaWorkerError("poster thumbnail target must not be a symlink")

    seek_ts = 0.0
    if preferred_timestamp_s is not None and math.isfinite(preferred_timestamp_s) and preferred_timestamp_s >= 0.0:
        seek_ts = float(preferred_timestamp_s)
    elif duration_s is not None and math.isfinite(duration_s) and duration_s > 0.6:
        seek_ts = min(1.5, round(float(duration_s) * 0.2, 3))

    scale_vf = "scale='min(720,iw)':-2"
    attempts: list[list[str]] = []
    if seek_ts > 0.0:
        attempts.append(
            [
                ffmpeg,
                "-hide_banner",
                "-loglevel",
                "error",
                "-nostdin",
                "-ss",
                f"{seek_ts:.3f}",
                "-i",
                str(resolved),
                "-frames:v",
                "1",
                "-vf",
                scale_vf,
                "-q:v",
                "3",
                "-y",
                str(target),
            ]
        )
    attempts.append(
        [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostdin",
            "-i",
            str(resolved),
            "-vf",
            f"thumbnail=n=24,{scale_vf}",
            "-frames:v",
            "1",
            "-q:v",
            "3",
            "-y",
            str(target),
        ]
    )
    attempts.append(
        [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostdin",
            "-ss",
            "0.000",
            "-i",
            str(resolved),
            "-frames:v",
            "1",
            "-vf",
            scale_vf,
            "-q:v",
            "3",
            "-y",
            str(target),
        ]
    )

    for cmd in attempts:
        try:
            proc = subprocess.run(cmd, **_subprocess_kwargs(timeout_s))
        except (subprocess.TimeoutExpired, OSError):
            continue
        if proc.returncode == 0 and target.is_file():
            sha, size = _hash_file(target)
            if size > 0:
                return {
                    "filename": target.name,
                    "path": str(target.resolve(strict=True)),
                    "sha256": sha,
                    "bytes": size,
                    "timestamp_s": round(seek_ts, 3),
                }
            target.unlink(missing_ok=True)
    return None


def _clean_generated_frames(out_dir: Path) -> None:
    for item in list(out_dir.iterdir()):
        if _GENERATED_FRAME_RE.fullmatch(item.name) and item.is_file() and not item.is_symlink():
            item.unlink(missing_ok=True)


def _extract_scene_change_frames(
    resolved_file: Path,
    out_dir: Path,
    *,
    ffmpeg: str,
    scene_threshold: float,
    max_frames: int,
    timeout_s: float,
) -> list[dict[str, Any]]:
    """Run single-pass ffmpeg scene-change detection (``select='eq(n,0)+gt(scene,T)'``)."""
    _clean_generated_frames(out_dir)
    pattern = str(out_dir / "frame_%04d.jpg")
    vf = f"select='eq(n,0)+gt(scene,{scene_threshold:.3f})',showinfo"
    cmd = [
        ffmpeg,
        "-hide_banner",
        "-loglevel",
        "info",
        "-nostdin",
        "-i",
        str(resolved_file),
        "-vf",
        vf,
        "-vsync",
        "vfr",
        "-frames:v",
        str(max_frames),
        "-q:v",
        "3",
        "-y",
        pattern,
    ]
    try:
        proc = subprocess.run(cmd, **_subprocess_kwargs(timeout_s))
    except subprocess.TimeoutExpired:
        raise MediaWorkerError("ffmpeg timed out during scene-change extraction") from None
    except OSError:
        raise MediaWorkerError("ffmpeg failed to execute") from None

    if proc.returncode != 0:
        return []

    pts_list = [round(float(m.group(1)), 3) for m in _SHOWINFO_PTS_RE.finditer(proc.stderr or "")]
    frame_files = sorted(
        p for p in out_dir.iterdir() if _GENERATED_FRAME_RE.fullmatch(p.name) and p.is_file()
    )
    frames: list[dict[str, Any]] = []
    for idx, fpath in enumerate(frame_files, start=1):
        sha, size = _hash_file(fpath)
        if size <= 0:
            fpath.unlink(missing_ok=True)
            continue
        ts = pts_list[idx - 1] if (idx - 1) < len(pts_list) else round(float(idx - 1), 3)
        frames.append(
            {
                "index": idx,
                "filename": fpath.name,
                "path": str(fpath.resolve(strict=True)),
                "timestamp_s": ts,
                "sha256": sha,
                "bytes": size,
                "trigger": "first_frame" if idx == 1 else "scene_cut",
            }
        )
    return frames


def _extract_uniform_frames(
    resolved_file: Path,
    out_dir: Path,
    *,
    ffmpeg: str,
    duration_s: float,
    interval_s: float,
    max_frames: int,
    timeout_s: float,
) -> list[dict[str, Any]]:
    """Fallback uniform-interval keyframe extraction when a clip has few/no scene cuts."""
    _clean_generated_frames(out_dir)
    timestamps: list[float] = []
    if duration_s <= 0.0:
        timestamps = [0.0]
    else:
        effective_interval = interval_s
        if duration_s / effective_interval > max_frames:
            effective_interval = max(interval_s, duration_s / max_frames)
        idx = 0
        while idx < max_frames:
            ts = round(idx * effective_interval, 3)
            if idx > 0 and ts >= duration_s - 0.05:
                break
            timestamps.append(ts)
            idx += 1

    deadline = time.monotonic() + timeout_s
    frames: list[dict[str, Any]] = []
    for frame_idx, ts in enumerate(timestamps, start=1):
        remaining = deadline - time.monotonic()
        if remaining <= 0.0:
            raise MediaWorkerError("ffmpeg timed out during uniform fallback extraction")
        target = out_dir / f"frame_{frame_idx:04d}.jpg"
        cmd = [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostdin",
            "-ss",
            f"{ts:.3f}",
            "-i",
            str(resolved_file),
            "-frames:v",
            "1",
            "-q:v",
            "3",
            "-y",
            str(target),
        ]
        proc = subprocess.run(cmd, **_subprocess_kwargs(remaining))
        if proc.returncode != 0 or not target.is_file():
            if frame_idx == 1:
                raise MediaWorkerError("ffmpeg failed to extract uniform keyframes")
            break
        sha, size = _hash_file(target)
        if size <= 0:
            target.unlink(missing_ok=True)
            continue
        frames.append(
            {
                "index": frame_idx,
                "filename": target.name,
                "path": str(target.resolve(strict=True)),
                "timestamp_s": ts,
                "sha256": sha,
                "bytes": size,
                "trigger": "uniform_interval",
            }
        )
    return frames


def extract_keyframes(
    file_path: Path | str,
    out_dir: Path | str,
    *,
    scene_threshold: float = 0.3,
    min_scene_frames: int = 2,
    interval_s: float = 2.0,
    max_frames: int = 12,
    mode: str = "scene",
    ffmpeg_bin: str | None = None,
    ffprobe_bin: str | None = None,
    timeout_s: float = 45.0,
) -> dict[str, Any]:
    """Extract bounded JPEG keyframes using scene-change detection with uniform fallback."""
    resolved_file = _validate_existing_file(file_path, "file_path")
    out_path = Path(out_dir)
    out_path.mkdir(parents=True, exist_ok=True)
    resolved_out = out_path.resolve(strict=True)

    bins = find_media_binaries(ffmpeg_bin=ffmpeg_bin, ffprobe_bin=ffprobe_bin)
    ffmpeg = bins["ffmpeg"]
    if ffmpeg is None:
        raise MediaWorkerError("ffmpeg binary is unavailable")

    probe = probe_media(resolved_file, ffprobe_bin=bins["ffprobe"], timeout_s=min(timeout_s, 15.0))
    duration_s = float(probe["duration_s"])
    if not probe["has_video"]:
        return {
            "frames": [],
            "extraction_mode": "no_video_stream",
            "scene_threshold": scene_threshold,
            "scene_cuts_detected": 0,
            "coverage": {
                "frames_sampled": 0,
                "duration_s": duration_s,
                "full_clip_checked": False,
                "gaps_possible": True,
            },
            "probe": probe,
        }

    if mode not in ("scene", "uniform"):
        raise MediaWorkerError("mode must be 'scene' or 'uniform'")

    scene_cuts_detected = 0
    if mode == "scene":
        scene_frames = _extract_scene_change_frames(
            resolved_file,
            resolved_out,
            ffmpeg=ffmpeg,
            scene_threshold=scene_threshold,
            max_frames=max_frames,
            timeout_s=timeout_s,
        )
        scene_cuts_detected = max(0, len(scene_frames) - 1)
        # Use scene frames if we found enough cuts (or clip is very short <= interval_s)
        if len(scene_frames) >= min_scene_frames or (len(scene_frames) >= 1 and duration_s <= interval_s):
            frames = scene_frames
            extraction_mode = "scene_change"
        else:
            frames = _extract_uniform_frames(
                resolved_file,
                resolved_out,
                ffmpeg=ffmpeg,
                duration_s=duration_s,
                interval_s=interval_s,
                max_frames=max_frames,
                timeout_s=timeout_s,
            )
            extraction_mode = "uniform_fallback"
    else:
        frames = _extract_uniform_frames(
            resolved_file,
            resolved_out,
            ffmpeg=ffmpeg,
            duration_s=duration_s,
            interval_s=interval_s,
            max_frames=max_frames,
            timeout_s=timeout_s,
        )
        extraction_mode = "uniform"

    last_ts = float(frames[-1]["timestamp_s"]) if frames else 0.0
    covered_end_s = round(min(duration_s, last_ts + interval_s), 3) if frames else 0.0
    coverage_ratio = round(min(1.0, covered_end_s / duration_s), 4) if duration_s > 0 else (1.0 if frames else 0.0)
    full_clip_checked = bool(frames and (extraction_mode == "scene_change" or (last_ts + interval_s + 0.1) >= duration_s))

    return {
        "frames": frames,
        "extraction_mode": extraction_mode,
        "scene_threshold": scene_threshold,
        "scene_cuts_detected": scene_cuts_detected,
        "coverage": {
            "frames_sampled": len(frames),
            "duration_s": round(duration_s, 3),
            "covered_end_s": covered_end_s,
            "coverage_ratio": coverage_ratio,
            "full_clip_checked": full_clip_checked,
            "gaps_possible": True,
        },
        "probe": probe,
    }


def analyze_frame_with_ollama(
    frame_path: Path | str,
    *,
    ollama_url: str,
    model: str = _DEFAULT_VISION_MODEL,
    timestamp_s: float = 0.0,
    keep_alive: str = _DEFAULT_KEEP_ALIVE,
    timeout_s: float = 45.0,
) -> str | None:
    """Describe one keyframe via loopback-only Ollama ``/api/chat`` (qwen3-vl:4b safe settings).

    Always sets ``think: False``, ``num_predict: 768``, and ``keep_alive: "2m"``
    for Apple Silicon MacBook Air unified memory safety. Never fabricates text.
    """
    base_url = validate_loopback_ollama_url(ollama_url)
    if base_url is None:
        raise MediaWorkerError("ollama_url is required for vision analysis")
    resolved = _validate_existing_file(frame_path, "frame_path")
    size = resolved.stat().st_size
    if size <= 0 or size > _MAX_FRAME_BYTES:
        raise MediaWorkerError("frame image size is outside permitted bounds")

    b64_image = base64.b64encode(resolved.read_bytes()).decode("ascii")
    payload = {
        "model": model.strip(),
        "stream": False,
        "think": False,
        "keep_alive": keep_alive,
        "options": {"num_predict": 768, "temperature": 0.1},
        "messages": [
            {
                "role": "user",
                "content": (
                    f"Grounded visual & OCR inspection at timestamp {float(timestamp_s):.2f}s. "
                    "Inspect strictly what is directly visible in this single video frame and report concisely:\n"
                    "1) Verbatim on-screen text / OCR (headings, captions, bullet points, terminal commands, code).\n"
                    "2) Any visible GitHub repository names or URLs (e.g. github.com/owner/repo or owner/repo), websites, apps, AI models, or tools shown.\n"
                    "3) Key visual step or observable action on screen.\n"
                    "Keep it compact (2-4 sentences). Do not invent speech, audio, or unseen prior/next steps."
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


def detect_local_vision_models(ollama_url: str | None, *, timeout_s: float = 2.0) -> dict[str, Any]:
    base_url = validate_loopback_ollama_url(ollama_url)
    if base_url is None:
        return {
            "ollama_configured": False,
            "ollama_reachable": False,
            "vision_models": [],
            "recommended_model": None,
            "qwen3_vl_ready": False,
        }
    req = urllib.request.Request(f"{base_url}/api/tags", method="GET")
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(req, timeout=float(timeout_s)) as resp:
            raw = resp.read(2 * 1024 * 1024)
        payload = json.loads(raw.decode("utf-8", errors="replace"))
    except (urllib.error.URLError, TimeoutError, socket.timeout, OSError, json.JSONDecodeError):
        return {
            "ollama_configured": True,
            "ollama_reachable": False,
            "vision_models": [],
            "recommended_model": None,
            "qwen3_vl_ready": False,
        }
    models = []
    for item in payload.get("models", []) if isinstance(payload, dict) else []:
        if isinstance(item, dict):
            name = item.get("name") or item.get("model")
            if isinstance(name, str) and name.strip():
                models.append(name.strip())
    vision = [m for m in models if any(fam in m.lower() for fam in _LOCAL_VISION_FAMILIES)]
    rec = next((m for m in vision if "qwen3-vl" in m.lower()), vision[0] if vision else None)
    return {
        "ollama_configured": True,
        "ollama_reachable": True,
        "vision_models": vision,
        "recommended_model": rec,
        "qwen3_vl_ready": any("qwen3-vl" in m.lower() for m in vision),
    }


def _validate_public_media_url(url: str, *, allow_loopback_for_test: bool = False) -> str:
    if not isinstance(url, str) or not url.strip():
        raise MediaWorkerError("url must be a non-empty string")
    clean = url.strip()
    if any(ch.isspace() for ch in clean):
        raise MediaWorkerError("media URL must not contain whitespace")
    parsed = urlsplit(clean)
    if parsed.scheme.lower() not in ("http", "https"):
        raise MediaWorkerError("media URL must use http or https scheme")
    if parsed.username or parsed.password or "@" in parsed.netloc:
        raise MediaWorkerError("media URL must not contain credentials")
    host = (parsed.hostname or "").lower()
    if not host:
        raise MediaWorkerError("media URL missing hostname")
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        host_norm = host.rstrip(".")
        if host_norm == "localhost" or host_norm.endswith(".localhost"):
            if not allow_loopback_for_test:
                raise MediaWorkerError("media URL must not target loopback hosts")
        elif host_norm.endswith((".local", ".internal")) or "." not in host_norm:
            raise MediaWorkerError("media URL must target a public hostname")
    else:
        target_ip = getattr(ip, "ipv4_mapped", None) or ip
        if target_ip.is_loopback:
            if not allow_loopback_for_test:
                raise MediaWorkerError("media URL must not target loopback hosts")
        elif target_ip.is_private or target_ip.is_link_local or target_ip.is_reserved:
            raise MediaWorkerError("media URL must not target private or non-public IPs")
    return clean


def build_cookie_free_ytdlp_args(
    url: str,
    out_template: Path | str,
    *,
    allow_loopback_for_test: bool = False,
) -> list[str]:
    clean_url = _validate_public_media_url(url, allow_loopback_for_test=allow_loopback_for_test)
    args = [
        "--no-playlist",
        "--max-filesize",
        "150M",
        "-f",
        "best[ext=mp4]/mp4",
        "-o",
        str(out_template),
        "--",
        clean_url,
    ]
    for tok in args[:-2]:
        low = tok.lower()
        if low in _FORBIDDEN_YTDLP_FLAGS or low.startswith(("--cookies", "--username", "--password", "--netrc")):
            raise MediaWorkerError("forbidden authentication or cookie flag detected")
    return args


def classify_acquisition_error(stderr: str) -> tuple[str, bool]:
    text = (stderr or "").lower()
    if any(m in text for m in ("login required", "sign in", "cookies", "401", "unauthorized", "age-restricted")):
        return ("login_or_auth_required", False)
    if any(m in text for m in ("403", "forbidden")):
        return ("http_403_forbidden", False)
    if any(m in text for m in ("404", "unavailable", "private video", "removed")):
        return ("media_unavailable_or_private", False)
    if any(m in text for m in ("timed out", "timeout", "429", "rate limit", "502", "503", "504")):
        return ("transient_network_error", True)
    return ("media_acquisition_failed", True)


def acquire_public_media(
    url: str,
    out_dir: Path | str,
    *,
    allow_network: bool = False,
    ytdlp_bin: str | None = None,
    timeout_s: float = 60.0,
    runner: Callable[..., Any] | None = None,
) -> dict[str, Any]:
    """Fail-closed cookie-free public media acquisition via ``yt-dlp``."""
    clean_url = _validate_public_media_url(url)
    if not allow_network:
        return {
            "acquired": False,
            "error_reason": "network_disabled",
            "retryable": False,
            "file_path": None,
        }
    out_path = Path(out_dir)
    out_path.mkdir(parents=True, exist_ok=True)
    resolved_out = out_path.resolve(strict=True)
    template = resolved_out / "reel_%(id)s.%(ext)s"
    args = build_cookie_free_ytdlp_args(clean_url, template)

    if runner is None:
        ytdlp = find_media_binaries(ytdlp_bin=ytdlp_bin)["yt-dlp"]
        if ytdlp is None:
            return {
                "acquired": False,
                "error_reason": "yt_dlp_unavailable",
                "retryable": False,
                "file_path": None,
            }
        cmd = [ytdlp, *args]
        try:
            proc = subprocess.run(cmd, **_subprocess_kwargs(timeout_s))
            rc, stderr = proc.returncode, proc.stderr or ""
        except subprocess.TimeoutExpired:
            return {"acquired": False, "error_reason": "transient_network_error", "retryable": True, "file_path": None}
    else:
        cmd = ["yt-dlp", *args]
        sig = inspect.signature(runner)
        outcome = runner(cmd, timeout=timeout_s) if "timeout" in sig.parameters else runner(cmd)
        if hasattr(outcome, "returncode"):
            rc, stderr = int(outcome.returncode), str(getattr(outcome, "stderr", "") or "")
        elif isinstance(outcome, tuple) and len(outcome) >= 2:
            rc, stderr = int(outcome[0]), str(outcome[1] or "")
        else:
            raise MediaWorkerError("unsupported runner result")

    if rc != 0:
        reason, retryable = classify_acquisition_error(stderr)
        return {"acquired": False, "error_reason": reason, "retryable": retryable, "file_path": None}

    candidates = [
        p
        for p in sorted(resolved_out.iterdir())
        if p.is_file() and not p.is_symlink() and p.suffix.lower() not in _INCOMPLETE_SUFFIXES
    ]
    if not candidates:
        return {"acquired": False, "error_reason": "media_acquisition_failed", "retryable": True, "file_path": None}

    best = max(candidates, key=lambda p: p.stat().st_size)
    return {
        "acquired": True,
        "error_reason": None,
        "retryable": False,
        "file_path": str(best.resolve(strict=True)),
    }


def _clean_str_list(raw: Any, *, max_items: int = 10) -> list[str]:
    if not isinstance(raw, list):
        return []
    out: list[str] = []
    seen: set[str] = set()
    for item in raw:
        text = str(item or "").strip().lstrip("-*• ").strip()
        if not text:
            continue
        key = text.lower()
        if key in seen:
            continue
        seen.add(key)
        out.append(text)
        if len(out) >= max_items:
            break
    return out


def _build_deterministic_lessons(
    *,
    title: str,
    caption: str | None,
    probe: dict[str, Any],
    visual_segments: list[dict[str, Any]],
    transcript_segments: list[dict[str, Any]],
    github_repos: list[dict[str, Any]],
) -> dict[str, Any]:
    """Deterministic local synthesis fallback when Ollama lesson model is offline or skipped."""
    silent = bool(probe.get("silent_clip"))
    transcript_text = " ".join(seg["text"] for seg in transcript_segments).strip()
    visual_texts = [seg["description"] for seg in visual_segments if seg.get("description")]
    combined = "\n".join(x for x in [caption or "", transcript_text, *visual_texts] if x).strip()

    if transcript_text:
        tldr = transcript_text[:280].rstrip() + ("…" if len(transcript_text) > 280 else "")
    elif visual_texts:
        first_vis = visual_texts[0]
        tldr = first_vis[:280].rstrip() + ("…" if len(first_vis) > 280 else "")
    elif caption:
        tldr = caption.strip()[:280]
    else:
        tldr = (
            f"Captured reel `{title}` ({probe.get('duration_s', 0.0):.1f}s, "
            f"{'silent visual clip' if silent else 'audio-bearing clip'})."
        )

    top_lessons: list[str] = []
    if transcript_segments:
        for seg in transcript_segments[:5]:
            top_lessons.append(f"[{seg['start_s']:.1f}s] {seg['text']}")
    elif visual_segments:
        for seg in visual_segments[:5]:
            first_sent = seg["description"].split(". ")[0].strip().rstrip(".")
            if first_sent:
                top_lessons.append(f"[{seg['timestamp_s']:.1f}s] {first_sent}.")
    if not top_lessons:
        top_lessons.append(
            "Inspect the extracted keyframes and original clip directly; no spoken transcript or vision descriptions were available."
        )

    actionable_tips: list[str] = []
    if github_repos:
        for repo in github_repos[:4]:
            actionable_tips.append(
                f"Evaluate `{repo['full_name']}` ({repo['repo_url']}): {repo.get('what_it_does') or 'Review repository README.'}"
            )
    if not actionable_tips:
        if visual_segments:
            actionable_tips.append(
                "Review the timestamped visual steps below and verify exact on-screen commands or UI details in the original reel."
            )
        else:
            actionable_tips.append("Re-run with local Ollama vision/STT enabled to extract detailed on-screen steps.")

    tools: list[str] = []
    for url_match in _URL_EXTRACT_RE.findall(combined):
        cleaned = url_match.rstrip(".,;:!?)\]}\"'`")
        if cleaned not in tools:
            tools.append(cleaned)
    for repo in github_repos:
        entry = f"{repo['full_name']} ({repo['repo_url']})"
        if entry not in tools:
            tools.append(entry)

    known_concepts = (
        "Claude", "Codex", "Cursor", "Ollama", "Docker", "Kubernetes", "Playwright",
        "Whisper", "MCP", "RAG", "LanceDB", "React", "Next.js", "Tailwind", "Figma",
        "Python", "TypeScript", "GitHub", "Agent", "Prompt", "OCR", "SQLite", "FastAPI",
    )
    low_combined = combined.lower()
    for term in known_concepts:
        if re.search(rf"\b{re.escape(term.lower())}\b", low_combined):
            if term not in tools:
                tools.append(term)

    tags: list[str] = []
    if silent:
        tags.append("silent-reel")
    else:
        tags.append("audio-reel")
    if github_repos:
        tags.append("github-repo")
    for term in known_concepts:
        if re.search(rf"\b{re.escape(term.lower())}\b", low_combined):
            slug_tag = re.sub(r"[^a-z0-9-]+", "-", term.lower()).strip("-")
            if slug_tag and slug_tag not in tags:
                tags.append(slug_tag)
        if len(tags) >= 8:
            break

    return {
        "tldr": tldr,
        "top_lessons": _clean_str_list(top_lessons, max_items=6),
        "actionable_tips": _clean_str_list(actionable_tips, max_items=6),
        "tools_websites_concepts": _clean_str_list(tools, max_items=10),
        "topic_tags": _clean_str_list(tags, max_items=8),
        "method": "deterministic",
    }


def synthesize_reel_lessons(
    *,
    title: str,
    caption: str | None,
    probe: dict[str, Any],
    visual_segments: list[dict[str, Any]],
    transcript_segments: list[dict[str, Any]],
    github_repos: list[dict[str, Any]],
    ollama_url: str | None = None,
    model: str = _DEFAULT_SUMMARY_MODEL,
    keep_alive: str = _DEFAULT_KEEP_ALIVE,
    timeout_s: float = 60.0,
    synthesizer: Callable[[dict[str, Any]], dict[str, Any] | None] | None = None,
) -> dict[str, Any]:
    """Synthesize caption + Whisper transcript + visual/OCR frames into structured lessons."""
    fallback = _build_deterministic_lessons(
        title=title,
        caption=caption,
        probe=probe,
        visual_segments=visual_segments,
        transcript_segments=transcript_segments,
        github_repos=github_repos,
    )

    has_signal = bool((caption or "").strip() or visual_segments or transcript_segments)
    if not has_signal:
        return fallback

    evidence_payload = {
        "title": title,
        "caption": caption or "",
        "silent_clip": bool(probe.get("silent_clip")),
        "duration_s": probe.get("duration_s", 0.0),
        "transcript_segments": transcript_segments,
        "visual_segments": visual_segments,
        "github_repos": [
            {
                "full_name": r.get("full_name"),
                "repo_url": r.get("repo_url"),
                "what_it_does": r.get("what_it_does"),
            }
            for r in github_repos
        ],
    }

    parsed_obj: dict[str, Any] | None = None
    if synthesizer is not None:
        try:
            res = synthesizer(evidence_payload)
            if isinstance(res, dict):
                parsed_obj = res
        except Exception:
            parsed_obj = None
    elif ollama_url:
        clean_ollama = validate_loopback_ollama_url(ollama_url)
        if clean_ollama:
            transcript_block = (
                "\n".join(
                    f"[{s['start_s']:.1f}s-{s['end_s']:.1f}s] {s['text']}"
                    for s in transcript_segments
                )[:4500]
                if transcript_segments and not probe.get("silent_clip")
                else "(No spoken audio transcript — silent clip or no speech detected.)"
            )
            visual_block = (
                "\n".join(
                    f"[visual {s['timestamp_s']:.1f}s] {s['description']}"
                    for s in visual_segments
                )[:4500]
                if visual_segments
                else "(No visual frame descriptions.)"
            )
            repo_block = (
                "\n".join(
                    f"- {r['full_name']} ({r['repo_url']}): {r.get('what_it_does', '')}"
                    for r in github_repos
                )
                if github_repos
                else "(None detected)"
            )
            prompt = (
                "You are distilling a saved short-form video/reel into a crisp, factual Second Brain study note. "
                "Use ONLY the grounded caption, speech transcript, and visual/OCR frame descriptions below — "
                "NEVER fabricate speech for silent clips or invent unseen facts.\n"
                "Return a single valid JSON object with exact keys:\n"
                '  "tldr": string (2-3 crisp sentences summarizing the core idea),\n'
                '  "top_lessons": array of 3-5 concise takeaway strings,\n'
                '  "actionable_tips": array of 2-5 concrete steps/tips a builder can apply,\n'
                '  "tools_websites_concepts": array of tools, models, websites, commands, or concepts mentioned or shown,\n'
                '  "topic_tags": array of 3-6 short lowercase hyphenated topic tags (e.g. "ai-agents", "prompt-engineering").\n\n'
                f"Reel filename: {title}\n"
                f"Caption/Metadata: {(caption or '(none)')[:600]}\n"
                f"Silent clip: {'true' if probe.get('silent_clip') else 'false'}\n\n"
                f"Speech Transcript:\n{transcript_block}\n\n"
                f"Visual & OCR Frame Descriptions:\n{visual_block}\n\n"
                f"Detected GitHub Repositories:\n{repo_block}\n"
            )
            payload = {
                "model": model.strip(),
                "stream": False,
                "think": False,
                "format": "json",
                "keep_alive": keep_alive,
                "options": {"num_predict": 1024, "temperature": 0.2},
                "messages": [{"role": "user", "content": prompt}],
            }
            req = urllib.request.Request(
                f"{clean_ollama}/api/chat",
                data=json.dumps(payload).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            try:
                with opener.open(req, timeout=float(timeout_s)) as resp:
                    if getattr(resp, "status", 200) == 200:
                        raw = resp.read(2 * 1024 * 1024)
                        data = json.loads(raw.decode("utf-8", errors="replace"))
                        msg = data.get("message") if isinstance(data, dict) else None
                        content = msg.get("content") if isinstance(msg, dict) else None
                        if isinstance(content, str) and content.strip():
                            candidate = json.loads(content.strip())
                            if isinstance(candidate, dict):
                                parsed_obj = candidate
            except Exception:
                parsed_obj = None

    if not parsed_obj:
        return fallback

    tldr = str(parsed_obj.get("tldr") or "").strip() or fallback["tldr"]
    top_lessons = _clean_str_list(parsed_obj.get("top_lessons"), max_items=6) or fallback["top_lessons"]
    actionable_tips = _clean_str_list(parsed_obj.get("actionable_tips"), max_items=6) or fallback["actionable_tips"]
    tools = _clean_str_list(parsed_obj.get("tools_websites_concepts"), max_items=12) or fallback["tools_websites_concepts"]
    raw_tags = _clean_str_list(parsed_obj.get("topic_tags"), max_items=8)
    clean_tags = [
        re.sub(r"[^a-z0-9-]+", "-", t.lower().lstrip("#")).strip("-")
        for t in raw_tags
    ]
    clean_tags = [t for t in clean_tags if t] or fallback["topic_tags"]

    return {
        "tldr": tldr,
        "top_lessons": top_lessons,
        "actionable_tips": actionable_tips,
        "tools_websites_concepts": tools,
        "topic_tags": clean_tags,
        "method": "synthesizer" if synthesizer is not None else "ollama",
    }


def render_reel_markdown(
    *,
    title: str,
    probe: dict[str, Any],
    extraction_mode: str,
    scene_threshold: float,
    scene_cuts_detected: int,
    frames: list[dict[str, Any]],
    visual_segments: list[dict[str, Any]],
    transcript_segments: list[dict[str, Any]],
    vision_model_used: str | None,
    vision_status: str,
    stt_status: str,
    canonical_url: str | None = None,
    caption: str | None = None,
    lessons: dict[str, Any] | None = None,
    github_repos: list[dict[str, Any]] | None = None,
    thumbnail_url: str | None = None,
    transcript_language: str | None = None,
) -> str:
    """Format structured lessons + timestamped evidence Markdown for ICM ``02-parsed/``."""
    silent = bool(probe.get("silent_clip"))
    repos = list(github_repos or [])
    lesson_data = lessons or _build_deterministic_lessons(
        title=title,
        caption=caption,
        probe=probe,
        visual_segments=visual_segments,
        transcript_segments=transcript_segments,
        github_repos=repos,
    )

    lines = [
        f"# Media Reel: {title}",
        "",
        "## TL;DR",
        str(lesson_data.get("tldr") or "").strip(),
        "",
        "## Top Lessons & Takeaways",
        "Key takeaways and top lessons distilled from this saved reel:",
    ]
    for item in lesson_data.get("top_lessons") or []:
        lines.append(f"- {item}")

    lines.extend(["", "## Actionable Tips & Steps"])
    for item in lesson_data.get("actionable_tips") or []:
        lines.append(f"- {item}")

    lines.extend(["", "## Tools, Websites & Concepts"])
    tools_list = lesson_data.get("tools_websites_concepts") or []
    if tools_list:
        for item in tools_list:
            lines.append(f"- {item}")
    else:
        lines.append("- *(none explicitly identified)*")

    lines.extend(["", "## Mentioned GitHub Repositories"])
    if repos:
        for repo in repos:
            lines.append(repo.get("summary_markdown") or f"- [{repo['full_name']}]({repo['repo_url']})")
            lines.append("")
    else:
        lines.append("- *(no GitHub repositories detected in this reel)*")

    tags = lesson_data.get("topic_tags") or []
    lines.extend(
        [
            "",
            "## Topic Tags",
            " ".join(f"`#{t}`" for t in tags) if tags else "`#reel`",
            "",
            "## Media Metadata",
            f"- **Duration**: `{probe.get('duration_s', 0.0):.2f}s`",
            f"- **Video**: `{'yes' if probe.get('has_video') else 'no'}` ({probe.get('width') or '?'}x{probe.get('height') or '?'}, `{probe.get('codec_video') or 'n/a'}`)",
            f"- **Audio**: `{'present' if probe.get('has_audio') else 'absent (silent_clip: true)'}`",
            f"- **Keyframe Extraction**: `{extraction_mode}` (threshold `{scene_threshold}`, scene cuts `{scene_cuts_detected}`, frames `{len(frames)}`)",
            f"- **Vision Status**: `{vision_status}` (`{vision_model_used or 'none'}`)",
            f"- **Transcript Status**: `{stt_status}`" + (f" (`{transcript_language}`)" if transcript_language else ""),
            f"- **Lesson Synthesis**: `{lesson_data.get('method', 'deterministic')}`",
        ]
    )
    if thumbnail_url:
        lines.append(f"- **Poster Thumbnail**: `{thumbnail_url}`")
    if canonical_url:
        lines.append(f"- **Source URL**: {canonical_url}")
    if caption and caption.strip():
        lines.append(f"- **Caption / Embedded Metadata**: {caption.strip()}")

    lines.extend(["", "## Timestamped Transcript & Visual Evidence"])
    if silent:
        lines.extend(
            [
                "",
                "> **MEDIA-04 Silent-Clip Disclosure**: No audio stream was detected in this clip (`silent_clip: true`). No speech transcript was generated or fabricated.",
            ]
        )
    elif stt_status == "no_speech_detected":
        lines.extend(
            [
                "",
                "> **MEDIA-04 Audio Disclosure**: An audio stream is present, but local speech recognition detected no spoken words (`no_speech_detected`; likely music, ambient sound, or silence). No transcript was fabricated.",
            ]
        )

    if transcript_segments and not silent:
        lines.extend(["", "### Audio Transcript"])
        for seg in transcript_segments:
            start_s = float(seg.get("start_s", 0.0))
            end_s = float(seg.get("end_s", start_s))
            lines.append(f"- [audio {start_s:.1f}s-{end_s:.1f}s]: {seg['text']}")

    lines.extend(["", "### Visual Timeline"])
    if visual_segments:
        for seg in visual_segments:
            ts = float(seg["timestamp_s"])
            label = f"[visual {ts:.1f}s]"
            lines.append(f"- {label} ({seg.get('trigger', 'frame')}): {seg['description']}")
    elif frames:
        for fr in frames:
            ts = float(fr["timestamp_s"])
            label = f"[visual {ts:.1f}s]"
            lines.append(
                f"- {label} ({fr.get('trigger', 'frame')}): Keyframe `{fr['filename']}` extracted; local vision description unavailable."
            )
    else:
        lines.append("- *(no video frames extracted)*")

    lines.append("")
    return "\n".join(lines)


def process_reel(
    file_path: Path | str,
    *,
    frames_out_dir: Path | str | None = None,
    poster_out_path: Path | str | None = None,
    thumbnail_url: str | None = None,
    scene_threshold: float = 0.3,
    min_scene_frames: int = 2,
    interval_s: float = 2.0,
    max_frames: int = 12,
    ollama_url: str | None = None,
    vision_model: str = _DEFAULT_VISION_MODEL,
    summary_model: str = _DEFAULT_SUMMARY_MODEL,
    stt_model: str = _DEFAULT_STT_MODEL,
    enable_stt: bool = True,
    enrich_github: bool = True,
    keep_alive: str = _DEFAULT_KEEP_ALIVE,
    caption: str | None = None,
    supplied_transcript: list[dict[str, Any]] | None = None,
    frame_analyzer: Callable[..., str | None] | None = None,
    transcriber: Callable[..., dict[str, Any]] | None = None,
    lesson_synthesizer: Callable[[dict[str, Any]], dict[str, Any] | None] | None = None,
    github_fetcher: Callable[[str, float], tuple[int, dict[str, Any] | None]] | None = None,
    canonical_url: str | None = None,
    ffmpeg_bin: str | None = None,
    ffprobe_bin: str | None = None,
) -> dict[str, Any]:
    """Run full local reel pipeline: poster + keyframes + Whisper STT + vision OCR + GitHub repos + lesson synthesis."""
    resolved = _validate_existing_file(file_path, "file_path")
    clean_ollama = validate_loopback_ollama_url(ollama_url)

    temp_dir_obj = None
    if frames_out_dir is None:
        temp_dir_obj = tempfile.TemporaryDirectory(prefix="atlas_reel_frames_")
        work_frames_dir = Path(temp_dir_obj.name)
    else:
        work_frames_dir = Path(frames_out_dir)
        work_frames_dir.mkdir(parents=True, exist_ok=True)

    try:
        kf_res = extract_keyframes(
            resolved,
            work_frames_dir,
            scene_threshold=scene_threshold,
            min_scene_frames=min_scene_frames,
            interval_s=interval_s,
            max_frames=max_frames,
            ffmpeg_bin=ffmpeg_bin,
            ffprobe_bin=ffprobe_bin,
        )
        probe = kf_res["probe"]
        frames = kf_res["frames"]
        silent_clip = bool(probe["silent_clip"])

        # Extract poster thumbnail if requested and video stream exists
        poster_info: dict[str, Any] | None = None
        if poster_out_path is not None and probe.get("has_video"):
            preferred_ts = None
            if len(frames) >= 2 and float(frames[1]["timestamp_s"]) > 0.0:
                preferred_ts = float(frames[1]["timestamp_s"])
            elif float(probe.get("duration_s", 0.0)) > 0.8:
                preferred_ts = min(1.5, float(probe["duration_s"]) * 0.25)
            poster_info = extract_poster_thumbnail(
                resolved,
                poster_out_path,
                duration_s=float(probe.get("duration_s", 0.0)),
                preferred_timestamp_s=preferred_ts,
                ffmpeg_bin=ffmpeg_bin,
            )

        # Merge explicit caption with embedded MP4 format tags (if any)
        format_tags = probe.get("format_tags") or {}
        tag_bits = [
            format_tags[k]
            for k in ("title", "description", "comment", "synopsis")
            if k in format_tags and format_tags[k]
        ]
        effective_caption = "\n".join(
            part for part in [str(caption or "").strip(), *tag_bits] if part
        ).strip() or None

        # MEDIA-04 silent-clip honesty: NEVER accept or fabricate transcript on silent clips!
        ignored_transcript_on_silent = False
        transcript_segments: list[dict[str, Any]] = []
        transcript_language: str | None = None
        if silent_clip:
            stt_status = "silent_clip"
            if supplied_transcript:
                ignored_transcript_on_silent = True
        else:
            if supplied_transcript:
                for seg in supplied_transcript:
                    if isinstance(seg, dict) and str(seg.get("text") or "").strip():
                        transcript_segments.append(
                            {
                                "start_s": float(seg.get("start_s", 0.0)),
                                "end_s": float(seg.get("end_s", seg.get("start_s", 0.0))),
                                "text": str(seg["text"]).strip(),
                            }
                        )
                stt_status = "transcribed" if transcript_segments else "no_speech_detected"
            elif enable_stt:
                if transcriber is not None:
                    stt_res = transcriber(resolved, model_size=stt_model)
                else:
                    stt_res = transcribe_audio_with_faster_whisper(
                        resolved,
                        model_size=stt_model,
                        device="cpu",
                        compute_type="int8",
                        ffmpeg_bin=ffmpeg_bin,
                    )
                stt_status = str(stt_res.get("status") or "no_speech_detected")
                transcript_language = stt_res.get("language")
                for seg in stt_res.get("segments") or []:
                    if isinstance(seg, dict) and str(seg.get("text") or "").strip():
                        transcript_segments.append(
                            {
                                "start_s": float(seg.get("start_s", 0.0)),
                                "end_s": float(seg.get("end_s", seg.get("start_s", 0.0))),
                                "text": str(seg["text"]).strip(),
                            }
                        )
                if not transcript_segments and stt_status == "transcribed":
                    stt_status = "no_speech_detected"
            else:
                stt_status = "not_run"

        visual_segments: list[dict[str, Any]] = []
        vision_model_used: str | None = None
        if frames and (frame_analyzer is not None or clean_ollama is not None):
            for fr in frames:
                if frame_analyzer is not None:
                    desc = frame_analyzer(
                        Path(fr["path"]),
                        timestamp_s=float(fr["timestamp_s"]),
                        model=vision_model,
                        keep_alive=keep_alive,
                    )
                else:
                    desc = analyze_frame_with_ollama(
                        Path(fr["path"]),
                        ollama_url=clean_ollama,  # type: ignore[arg-type]
                        model=vision_model,
                        timestamp_s=float(fr["timestamp_s"]),
                        keep_alive=keep_alive,
                    )
                if isinstance(desc, str) and desc.strip():
                    visual_segments.append(
                        {
                            "locator": f"[visual {float(fr['timestamp_s']):.1f}s]",
                            "timestamp_s": float(fr["timestamp_s"]),
                            "filename": fr["filename"],
                            "trigger": fr.get("trigger", "frame"),
                            "description": desc.strip(),
                        }
                    )
            if visual_segments:
                vision_model_used = vision_model
                vision_status = "described"
            else:
                vision_status = "unavailable"
        else:
            vision_status = "skipped" if not clean_ollama else "no_frames"

        # Scan combined caption + transcript + visual OCR text for GitHub repositories
        combined_scan_text = "\n".join(
            [
                effective_caption or "",
                canonical_url or "",
                *(seg["text"] for seg in transcript_segments),
                *(seg["description"] for seg in visual_segments),
            ]
        )
        github_repos = enrich_github_repos(
            combined_scan_text,
            enrich_github=enrich_github,
            ollama_url=clean_ollama,
            summary_model=summary_model,
            keep_alive=keep_alive,
            fetcher=github_fetcher,
        )

        # Structured Lesson Synthesis pass (local qwen3:4b-instruct with deterministic fallback)
        lessons = synthesize_reel_lessons(
            title=resolved.name,
            caption=effective_caption,
            probe=probe,
            visual_segments=visual_segments,
            transcript_segments=transcript_segments,
            github_repos=github_repos,
            ollama_url=clean_ollama,
            model=summary_model,
            keep_alive=keep_alive,
            synthesizer=lesson_synthesizer,
        )

        locators: list[dict[str, Any]] = [
            {"locator": f"visual {float(fr['timestamp_s']):.1f}s"} for fr in frames
        ]
        for tseg in transcript_segments:
            locators.append({"locator": f"audio {float(tseg['start_s']):.1f}s"})

        resolved_thumb_url = thumbnail_url if poster_info is not None else None
        markdown = render_reel_markdown(
            title=resolved.name,
            probe=probe,
            extraction_mode=kf_res["extraction_mode"],
            scene_threshold=scene_threshold,
            scene_cuts_detected=kf_res["scene_cuts_detected"],
            frames=frames,
            visual_segments=visual_segments,
            transcript_segments=transcript_segments,
            vision_model_used=vision_model_used,
            vision_status=vision_status,
            stt_status=stt_status,
            canonical_url=canonical_url,
            caption=effective_caption,
            lessons=lessons,
            github_repos=github_repos,
            thumbnail_url=resolved_thumb_url,
            transcript_language=transcript_language,
        )

        return {
            "filename": resolved.name,
            "probe": probe,
            "silent_clip": silent_clip,
            "audio_present": bool(probe["audio_present"]),
            "ignored_transcript_on_silent": ignored_transcript_on_silent,
            "stt_status": stt_status,
            "transcript_language": transcript_language,
            "extraction_mode": kf_res["extraction_mode"],
            "scene_threshold": scene_threshold,
            "scene_cuts_detected": kf_res["scene_cuts_detected"],
            "coverage": kf_res["coverage"],
            "frames": frames,
            "visual_segments": visual_segments,
            "transcript_segments": transcript_segments,
            "vision_model_used": vision_model_used,
            "vision_status": vision_status,
            "lessons_status": lessons.get("method", "deterministic"),
            "lessons": lessons,
            "github_repos": github_repos,
            "thumbnail_filename": poster_info["filename"] if poster_info else None,
            "thumbnail_url": resolved_thumb_url,
            "poster": poster_info,
            "keep_alive": keep_alive,
            "locators": locators,
            "markdown": markdown,
            "processed_at": _utc_now(),
        }
    finally:
        if temp_dir_obj is not None:
            temp_dir_obj.cleanup()


def process_reel_to_vault(
    vault: ICMVault,
    workspace: str,
    *,
    file_path: Path | str | None = None,
    url: str | None = None,
    allow_network: bool = False,
    scene_threshold: float = 0.3,
    min_scene_frames: int = 2,
    interval_s: float = 2.0,
    max_frames: int = 12,
    ollama_url: str | None = None,
    vision_model: str = _DEFAULT_VISION_MODEL,
    summary_model: str = _DEFAULT_SUMMARY_MODEL,
    stt_model: str = _DEFAULT_STT_MODEL,
    enable_stt: bool = True,
    enrich_github: bool = True,
    create_repo_cards: bool = True,
    keep_alive: str = _DEFAULT_KEEP_ALIVE,
    caption: str | None = None,
    supplied_transcript: list[dict[str, Any]] | None = None,
    frame_analyzer: Callable[..., str | None] | None = None,
    transcriber: Callable[..., dict[str, Any]] | None = None,
    lesson_synthesizer: Callable[[dict[str, Any]], dict[str, Any] | None] | None = None,
    github_fetcher: Callable[[str, float], tuple[int, dict[str, Any] | None]] | None = None,
    ytdlp_runner: Callable[..., Any] | None = None,
) -> dict[str, Any]:
    """Ingest a local video or opt-in public URL into an ICM workspace's 01-originals & 02-parsed."""
    clean_ws = validate_slug(workspace)
    if file_path is None and url is None:
        raise MediaWorkerError("either file_path or url must be provided")

    acquired_tmp = None
    canonical_url = url
    try:
        if file_path is not None:
            media_path = _validate_existing_file(file_path, "file_path")
        else:
            acquired_tmp = tempfile.TemporaryDirectory(prefix="atlas_acquire_")
            acq = acquire_public_media(
                str(url),
                Path(acquired_tmp.name),
                allow_network=allow_network,
                runner=ytdlp_runner,
            )
            if not acq["acquired"] or not acq["file_path"]:
                raise MediaWorkerError(f"media acquisition failed: {acq['error_reason']}")
            media_path = Path(acq["file_path"])

        stored = vault.store_original(
            clean_ws,
            filename=sanitize_filename(media_path.name),
            source_path=media_path,
            canonical_url=canonical_url,
        )
        source_id = stored["source"]["source_id"]
        stored_filename = stored["source"]["stored_filename"]
        stored_stem = Path(stored_filename).stem
        poster_filename = sanitize_filename(f"{stored_stem}-poster.jpg")
        originals_dir = _confine_path(
            vault.vault_root / "workspaces" / clean_ws / "01-originals",
            vault.vault_root,
        )
        poster_path = _confine_path(originals_dir / poster_filename, vault.vault_root)
        poster_url = f"/originals/{clean_ws}/{poster_filename}"

        frames_dir = (
            vault.vault_root
            / "workspaces"
            / clean_ws
            / "02-parsed"
            / f"{source_id}_frames"
        )
        reel_res = process_reel(
            stored["original_path"],
            frames_out_dir=frames_dir,
            poster_out_path=poster_path,
            thumbnail_url=poster_url,
            scene_threshold=scene_threshold,
            min_scene_frames=min_scene_frames,
            interval_s=interval_s,
            max_frames=max_frames,
            ollama_url=ollama_url,
            vision_model=vision_model,
            summary_model=summary_model,
            stt_model=stt_model,
            enable_stt=enable_stt,
            enrich_github=enrich_github,
            keep_alive=keep_alive,
            caption=caption,
            supplied_transcript=supplied_transcript,
            frame_analyzer=frame_analyzer,
            transcriber=transcriber,
            lesson_synthesizer=lesson_synthesizer,
            github_fetcher=github_fetcher,
            canonical_url=canonical_url,
        )

        repo_cards: list[dict[str, Any]] = []
        if create_repo_cards and reel_res.get("github_repos"):
            repo_cards = write_repo_cards_to_vault(
                vault,
                clean_ws,
                reel_res["github_repos"],
                source_reel_filename=stored_filename,
                source_reel_id=source_id,
            )

        parsed = vault.save_parsed_markdown(
            clean_ws,
            source_id=source_id,
            markdown=reel_res["markdown"],
            parser_used=f"media_worker:{reel_res['extraction_mode']}",
            parser_tier="media",
            fallback_used=(reel_res["extraction_mode"] == "uniform_fallback"),
            fallback_reason=(
                "fewer scene cuts than threshold; fell back to uniform interval"
                if reel_res["extraction_mode"] == "uniform_fallback"
                else None
            ),
            locators=reel_res["locators"],
            thumbnail_filename=reel_res.get("thumbnail_filename"),
            thumbnail_url=reel_res.get("thumbnail_url"),
            extra_frontmatter={
                "silent_clip": reel_res["silent_clip"],
                "extraction_mode": reel_res["extraction_mode"],
                "scene_cuts_detected": reel_res["scene_cuts_detected"],
                "vision_status": reel_res["vision_status"],
                "vision_model_used": reel_res["vision_model_used"],
                "stt_status": reel_res["stt_status"],
                "lessons_status": reel_res["lessons_status"],
                "github_repos": [r["full_name"] for r in (reel_res.get("github_repos") or [])],
            },
        )
        return {
            "source_id": source_id,
            "workspace": clean_ws,
            "sha256": stored["source"]["sha256"],
            "deduplicated": stored["deduplicated"],
            "original_filename": stored["source"]["original_filename"],
            "stored_filename": stored_filename,
            "original_url": stored["original_url"],
            "relative_parsed_path": parsed["relative_parsed_path"],
            "repo_cards": repo_cards,
            **reel_res,
            "markdown": parsed["markdown"],
        }
    finally:
        if acquired_tmp is not None:
            acquired_tmp.cleanup()


def generate_synthetic_test_clip(
    out_path: Path | str,
    *,
    kind: str = "silent",
    duration_s: float = 3.0,
    ffmpeg_bin: str | None = None,
) -> Path:
    """Generate a deterministic local test MP4 via ffmpeg ('silent', 'speech', 'mixed', 'scene_cuts')."""
    if kind not in ("silent", "speech", "mixed", "scene_cuts"):
        raise MediaWorkerError("kind must be 'silent', 'speech', 'mixed', or 'scene_cuts'")
    target = Path(out_path)
    target.parent.mkdir(parents=True, exist_ok=True)
    ffmpeg = find_media_binaries(ffmpeg_bin=ffmpeg_bin)["ffmpeg"]
    if ffmpeg is None:
        raise MediaWorkerError("ffmpeg binary is unavailable")

    dur = f"{float(duration_s):.3f}"
    if kind == "silent":
        cmd = [
            ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin",
            "-f", "lavfi", "-i", f"color=c=0x1e293b:size=320x180:rate=10:duration={dur}",
            "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
            "-f", "mp4", "-y", str(target),
        ]
    elif kind == "scene_cuts":
        # 4 distinct high-contrast scenes concatenated cleanly (silent, guaranteed scene > 0.3 cuts!)
        seg = max(0.8, float(duration_s) / 4.0)
        cmd = [
            ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin",
            "-f", "lavfi", "-i", f"color=c=red:size=320x180:rate=10:duration={seg:.2f}",
            "-f", "lavfi", "-i", f"testsrc2=size=320x180:rate=10:duration={seg:.2f}",
            "-f", "lavfi", "-i", f"color=c=blue:size=320x180:rate=10:duration={seg:.2f}",
            "-f", "lavfi", "-i", f"color=c=yellow:size=320x180:rate=10:duration={seg:.2f}",
            "-filter_complex", "[0:v][1:v][2:v][3:v]concat=n=4:v=1:a=0[v]",
            "-map", "[v]", "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p",
            "-movflags", "+faststart", "-f", "mp4", "-y", str(target),
        ]
    elif kind == "speech":
        cmd = [
            ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin",
            "-f", "lavfi", "-i", f"color=c=0x1e293b:size=320x180:rate=10:duration={dur}",
            "-f", "lavfi", "-i", f"sine=frequency=440:sample_rate=16000:duration={dur}",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "64k",
            "-shortest", "-movflags", "+faststart", "-f", "mp4", "-y", str(target),
        ]
    else:  # mixed
        cmd = [
            ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin",
            "-f", "lavfi", "-i", f"testsrc2=size=320x180:rate=10:duration={dur}",
            "-f", "lavfi", "-i", f"sine=frequency=660:sample_rate=16000:duration={dur}",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "64k",
            "-shortest", "-movflags", "+faststart", "-f", "mp4", "-y", str(target),
        ]

    proc = subprocess.run(cmd, **_subprocess_kwargs(30.0))
    if proc.returncode != 0 or not target.is_file() or target.stat().st_size <= 0:
        raise MediaWorkerError("ffmpeg failed to generate synthetic test clip")
    return target.resolve(strict=True)


# ----------------------------------------------------------------------
# Universal Audio / Podcast Pipeline (zero video frames, [MM:SS] chunks)
# ----------------------------------------------------------------------


def _format_mmss(seconds: float) -> str:
    total = max(0, int(round(float(seconds))))
    mins, secs = divmod(total, 60)
    return f"{mins:02d}:{secs:02d}"


def _probe_audio_safe(
    file_path: Path,
    *,
    ffprobe_bin: str | None = None,
    timeout_s: float = 15.0,
) -> dict[str, Any]:
    """Probe audio metadata via ffprobe with pure-stdlib ``wave`` fallback for ``.wav``."""
    bins = find_media_binaries(ffprobe_bin=ffprobe_bin)
    if bins["ffprobe"] is not None:
        try:
            return probe_media(file_path, ffprobe_bin=bins["ffprobe"], timeout_s=timeout_s)
        except MediaWorkerError:
            if file_path.suffix.lower() != ".wav":
                raise

    duration_s = 0.0
    codec_audio = file_path.suffix.lower().lstrip(".") or "audio"
    if file_path.suffix.lower() == ".wav":
        try:
            with wave.open(str(file_path), "rb") as wf:
                frames = wf.getnframes()
                rate = wf.getframerate() or 16000
                duration_s = round(frames / float(rate), 3)
                codec_audio = "pcm_s16le"
        except Exception as exc:
            raise MediaWorkerError(f"unreadable wav audio file: {type(exc).__name__}") from None

    return {
        "duration_s": duration_s,
        "has_video": False,
        "has_audio": True,
        "audio_present": True,
        "silent_clip": False,
        "width": None,
        "height": None,
        "codec_video": None,
        "codec_audio": codec_audio,
        "streams": 1,
        "format_tags": {},
    }


def _chunk_transcript_segments(
    segments: list[dict[str, Any]],
    *,
    chunk_window_s: float = 45.0,
    max_chunk_chars: int = 600,
) -> list[dict[str, Any]]:
    """Group dense raw Whisper segments into readable ``[MM:SS]`` timestamped chunks."""
    cleaned: list[dict[str, Any]] = []
    for seg in segments:
        text = str(seg.get("text") or "").strip()
        if not text:
            continue
        start_s = round(max(0.0, float(seg.get("start_s", 0.0))), 2)
        end_s = round(max(start_s, float(seg.get("end_s", start_s))), 2)
        cleaned.append({"start_s": start_s, "end_s": end_s, "text": text})

    if not cleaned:
        return []

    # Preserve crisp per-segment lines when already concise (e.g., short clips or pre-chunked transcripts)
    if len(cleaned) <= 12 or chunk_window_s <= 0.0:
        return [
            {
                **seg,
                "timestamp_label": f"[{_format_mmss(seg['start_s'])}]",
            }
            for seg in cleaned
        ]

    chunks: list[dict[str, Any]] = []
    cur_start = cleaned[0]["start_s"]
    cur_end = cleaned[0]["end_s"]
    cur_texts: list[str] = [cleaned[0]["text"]]

    for seg in cleaned[1:]:
        joined_len = sum(len(t) for t in cur_texts) + len(seg["text"]) + len(cur_texts)
        if (seg["end_s"] - cur_start) <= chunk_window_s and joined_len <= max_chunk_chars:
            cur_end = max(cur_end, seg["end_s"])
            cur_texts.append(seg["text"])
        else:
            chunks.append(
                {
                    "start_s": cur_start,
                    "end_s": cur_end,
                    "timestamp_label": f"[{_format_mmss(cur_start)}]",
                    "text": " ".join(cur_texts).strip(),
                }
            )
            cur_start = seg["start_s"]
            cur_end = seg["end_s"]
            cur_texts = [seg["text"]]

    chunks.append(
        {
            "start_s": cur_start,
            "end_s": cur_end,
            "timestamp_label": f"[{_format_mmss(cur_start)}]",
            "text": " ".join(cur_texts).strip(),
        }
    )
    return chunks


_PODCAST_TECHNIQUE_PATTERNS: tuple[tuple[str, str], ...] = (
    ("SIM-Swap", r"\bsim[\s-]?swap(?:ping)?\b|\bport[- ]?out\s+attack\b"),
    ("AiTM-Phishing", r"\baitm(?:[\s-]?phishing)?\b|\badversary[- ]in[- ]the[- ]middle\b|\bevilginx\b"),
    ("OTP-Bypass", r"\botp[\s-]?bypass\b|\botp[\s-]?bot\b|\bmfa[\s-]?bypass\b|\b2fa[\s-]?bypass\b"),
    ("Credential-Stuffing", r"\bcredential[\s-]?stuffing\b|\bpassword\s+spraying\b"),
    ("ISP-Account-Takeover", r"\b(?:comcast|xfinity|isp|telecom|carrier)[\s-]+(?:account[\s-]+)?takeover\b"),
    ("Account-Takeover", r"\baccount[\s-]?takeover\b"),
    ("MFA-Fatigue", r"\bmfa[\s-]?fatigue\b|\bpush[\s-]?bombing\b"),
    ("Infostealer", r"\binfostealer\b|\bstealer\s+logs?\b|\blumma\b|\bredline\b"),
    ("Vishing", r"\bvishing\b|\bvoice\s+phishing\b|\bhelpdesk\s+social\s+engineering\b"),
    ("Deepfake-Voice", r"\bdeepfake[\s-]?voice\b|\bvoice[\s-]?cloning\b"),
    ("Session-Hijacking", r"\bsession[\s-]?hijack(?:ing)?\b|\bcookie[\s-]?replay\b|\btoken[\s-]?theft\b"),
    ("Ransomware", r"\bransomware\b"),
    ("BEC", r"\bbusiness\s+email\s+compromise\b"),
    ("SS7-Interception", r"\bss7[\s-]?(?:interception|attack|exploit)\b"),
    ("Residential-Proxy-Abuse", r"\bresidential[\s-]?prox(?:y|ies)\b"),
)

_PODCAST_ENTITY_RE = re.compile(
    r"\b([A-Z][A-Za-z0-9&.-]+(?:\s+[A-Z][A-Za-z0-9&.-]+){0,3}\s+"
    r"(?:Bank|Telecom|Corp|Corporation|Financial|Security|Labs|Networks|Wireless|Systems|Group|Inc|LLC|Cloud))\b"
)
_PODCAST_KNOWN_ENTITIES: tuple[str, ...] = (
    "Comcast", "Xfinity", "Verizon", "T-Mobile", "AT&T", "Okta", "Microsoft",
    "Google", "Cloudflare", "Telegram", "Evilginx", "FIDO2", "WebAuthn",
    "NIST", "CISA", "MITRE", "Ollama", "Whisper", "AnythingLLM",
)
_PODCAST_DOMAIN_RE = re.compile(
    r"\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.|\[\.\]))+(?:com|net|org|io|co|gov|edu|ai|dev|app|xyz|info|biz|ru|uk|de|il|me|gg|to)\b",
    re.IGNORECASE,
)


def _build_deterministic_podcast_synthesis(
    *,
    title: str,
    caption: str | None,
    probe: dict[str, Any],
    chunks: list[dict[str, Any]],
) -> dict[str, Any]:
    """Deterministic structured synthesis fallback for audio/podcast transcripts."""
    full_text = " ".join(c["text"] for c in chunks).strip()
    combined = "\n".join(x for x in [caption or "", full_text] if x).strip()

    if full_text:
        tldr = full_text[:320].rstrip() + ("…" if len(full_text) > 320 else "")
    elif caption:
        tldr = caption.strip()[:320]
    else:
        tldr = (
            f"Captured audio recording `{title}` ({probe.get('duration_s', 0.0):.1f}s). "
            "No spoken transcript was detected."
        )

    techniques_and_trends: list[str] = []
    seen_tech: set[str] = set()
    for label, pattern in _PODCAST_TECHNIQUE_PATTERNS:
        m = re.search(pattern, combined, re.IGNORECASE)
        if m and label.lower() not in seen_tech:
            seen_tech.add(label.lower())
            # Attach the timestamped chunk where it first appears
            ts_prefix = ""
            for ch in chunks:
                if re.search(pattern, ch["text"], re.IGNORECASE):
                    ts_prefix = f"{ch['timestamp_label']} "
                    snippet = ch["text"][:180].rstrip()
                    techniques_and_trends.append(f"{ts_prefix}**{label}**: {snippet}")
                    break
            else:
                techniques_and_trends.append(f"**{label}** (mentioned in metadata/caption)")

    if not techniques_and_trends and chunks:
        for ch in chunks[:4]:
            techniques_and_trends.append(f"{ch['timestamp_label']} {ch['text'][:180]}")
    if not techniques_and_trends:
        techniques_and_trends.append("No explicit techniques or trends extracted; inspect raw audio.")

    entities: list[str] = []
    seen_ent: set[str] = set()
    for ent in _PODCAST_KNOWN_ENTITIES:
        if re.search(rf"\b{re.escape(ent)}\b", combined, re.IGNORECASE):
            if ent.lower() not in seen_ent:
                seen_ent.add(ent.lower())
                entities.append(ent)
    for m in _PODCAST_ENTITY_RE.finditer(combined):
        val = m.group(1).strip()
        if val.lower() not in seen_ent:
            seen_ent.add(val.lower())
            entities.append(val)
    for m in _PODCAST_DOMAIN_RE.finditer(combined):
        dom = m.group(0).replace("[.]", ".").lower()
        if dom not in seen_ent:
            seen_ent.add(dom)
            entities.append(dom)
    for url_match in _URL_EXTRACT_RE.findall(combined):
        cleaned = url_match.rstrip(".,;:!?)\]}\"'`")
        if cleaned.lower() not in seen_ent:
            seen_ent.add(cleaned.lower())
            entities.append(cleaned)

    actionable: list[str] = []
    action_cue_re = re.compile(
        r"\b(should|must|recommend|deploy|enforce|migrate|enable|require|audit|block|monitor|rotate|implement|adopt)\b",
        re.IGNORECASE,
    )
    for ch in chunks:
        if action_cue_re.search(ch["text"]):
            actionable.append(f"{ch['timestamp_label']} {ch['text'][:220]}")
            if len(actionable) >= 5:
                break
    if not actionable:
        if techniques_and_trends and chunks:
            actionable.append(
                f"Cross-check the highlighted techniques against existing client calls and threat notes ({chunks[0]['timestamp_label']})."
            )
        else:
            actionable.append("Review the timestamped transcript below and tag follow-up actions.")

    tags: list[str] = ["podcast"]
    for label, pattern in _PODCAST_TECHNIQUE_PATTERNS:
        if re.search(pattern, combined, re.IGNORECASE):
            slug = re.sub(r"[^a-z0-9-]+", "-", label.lower()).strip("-")
            if slug and slug not in tags:
                tags.append(slug)
        if len(tags) >= 8:
            break

    return {
        "tldr": tldr,
        "key_techniques_and_trends": _clean_str_list(techniques_and_trends, max_items=8),
        "entities_and_references": _clean_str_list(entities, max_items=15),
        "actionable_takeaways": _clean_str_list(actionable, max_items=6),
        "topic_tags": _clean_str_list(tags, max_items=8),
        "method": "deterministic",
    }


def synthesize_podcast_notes(
    *,
    title: str,
    caption: str | None,
    probe: dict[str, Any],
    chunks: list[dict[str, Any]],
    ollama_url: str | None = None,
    model: str = _DEFAULT_SUMMARY_MODEL,
    keep_alive: str = _DEFAULT_KEEP_ALIVE,
    timeout_s: float = 60.0,
    synthesizer: Callable[[dict[str, Any]], dict[str, Any] | None] | None = None,
) -> dict[str, Any]:
    """Synthesize a podcast/audio transcript into structured analyst sections."""
    fallback = _build_deterministic_podcast_synthesis(
        title=title,
        caption=caption,
        probe=probe,
        chunks=chunks,
    )
    if not chunks and not (caption or "").strip():
        return fallback

    evidence_payload = {
        "title": title,
        "caption": caption or "",
        "duration_s": probe.get("duration_s", 0.0),
        "transcript_chunks": chunks,
    }

    parsed_obj: dict[str, Any] | None = None
    if synthesizer is not None:
        try:
            res = synthesizer(evidence_payload)
            if isinstance(res, dict):
                parsed_obj = res
        except Exception:
            parsed_obj = None
    elif ollama_url:
        clean_ollama = validate_loopback_ollama_url(ollama_url)
        if clean_ollama:
            transcript_block = "\n".join(
                f"{ch['timestamp_label']} {ch['text']}" for ch in chunks
            )[:9000]
            prompt = (
                "You are summarizing an audio/podcast transcript into structured research notes. "
                "Use ONLY the grounded transcript below — never invent facts or quotes.\n"
                "Return a single valid JSON object with exact keys:\n"
                '  "tldr": string (2-3 crisp sentences),\n'
                '  "key_techniques_and_trends": array of 3-8 concise technique/trend strings with [MM:SS] timestamps,\n'
                '  "entities_and_references": array of organizations, vendors, tools, domains, or references mentioned,\n'
                '  "actionable_takeaways": array of 2-5 concrete actionable takeaways,\n'
                '  "topic_tags": array of 3-6 short lowercase hyphenated tags.\n\n'
                f"Audio filename: {title}\n"
                f"Caption/Notes: {(caption or '(none)')[:600]}\n\n"
                f"Timestamped Transcript:\n{transcript_block}\n"
            )
            payload = {
                "model": model.strip(),
                "stream": False,
                "think": False,
                "format": "json",
                "keep_alive": keep_alive,
                "options": {"num_predict": 1024, "temperature": 0.2},
                "messages": [{"role": "user", "content": prompt}],
            }
            req = urllib.request.Request(
                f"{clean_ollama}/api/chat",
                data=json.dumps(payload).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            try:
                with opener.open(req, timeout=float(timeout_s)) as resp:
                    if getattr(resp, "status", 200) == 200:
                        raw = resp.read(2 * 1024 * 1024)
                        data = json.loads(raw.decode("utf-8", errors="replace"))
                        msg = data.get("message") if isinstance(data, dict) else None
                        content = msg.get("content") if isinstance(msg, dict) else None
                        if isinstance(content, str) and content.strip():
                            candidate = json.loads(content.strip())
                            if isinstance(candidate, dict):
                                parsed_obj = candidate
            except Exception:
                parsed_obj = None

    if not parsed_obj:
        return fallback

    tldr = str(parsed_obj.get("tldr") or "").strip() or fallback["tldr"]
    key_tech = _clean_str_list(parsed_obj.get("key_techniques_and_trends"), max_items=10) or fallback["key_techniques_and_trends"]
    entities = _clean_str_list(parsed_obj.get("entities_and_references"), max_items=15) or fallback["entities_and_references"]
    takeaways = _clean_str_list(parsed_obj.get("actionable_takeaways"), max_items=8) or fallback["actionable_takeaways"]
    raw_tags = _clean_str_list(parsed_obj.get("topic_tags"), max_items=8)
    clean_tags = [re.sub(r"[^a-z0-9-]+", "-", t.lower().lstrip("#")).strip("-") for t in raw_tags]
    clean_tags = [t for t in clean_tags if t] or fallback["topic_tags"]

    return {
        "tldr": tldr,
        "key_techniques_and_trends": key_tech,
        "entities_and_references": entities,
        "actionable_takeaways": takeaways,
        "topic_tags": clean_tags,
        "method": "synthesizer" if synthesizer is not None else "ollama",
    }


def render_podcast_markdown(
    *,
    title: str,
    probe: dict[str, Any],
    chunks: list[dict[str, Any]],
    stt_status: str,
    synthesis: dict[str, Any],
    canonical_url: str | None = None,
    caption: str | None = None,
    transcript_language: str | None = None,
) -> str:
    """Render structured audio/podcast notes + ``[MM:SS]`` transcript into Markdown."""
    lines = [
        f"# Podcast / Audio: {title}",
        "",
        "## TL;DR",
        str(synthesis.get("tldr") or "").strip(),
        "",
        "## Key Techniques & Trends",
    ]
    for item in synthesis.get("key_techniques_and_trends") or []:
        lines.append(f"- {item}")

    lines.extend(["", "## Entities & References"])
    entities = synthesis.get("entities_and_references") or []
    if entities:
        for ent in entities:
            lines.append(f"- {ent}")
    else:
        lines.append("- *(none explicitly identified)*")

    lines.extend(["", "## Actionable Takeaways"])
    for item in synthesis.get("actionable_takeaways") or []:
        lines.append(f"- {item}")

    tags = synthesis.get("topic_tags") or ["podcast"]
    lines.extend(
        [
            "",
            "## Topic Tags",
            " ".join(f"`#{t}`" for t in tags),
            "",
            "## Media Metadata",
            f"- **Duration**: `{probe.get('duration_s', 0.0):.2f}s`",
            f"- **Audio Codec**: `{probe.get('codec_audio') or 'unknown'}`",
            "- **Video Frames Extracted**: `0` (`audio_only`)",
            f"- **Transcript Status**: `{stt_status}`" + (f" (`{transcript_language}`)" if transcript_language else ""),
            f"- **Synthesis**: `{synthesis.get('method', 'deterministic')}`",
        ]
    )
    if canonical_url:
        lines.append(f"- **Source URL**: {canonical_url}")
    if caption and caption.strip():
        lines.append(f"- **Caption / Notes**: {caption.strip()}")

    lines.extend(["", "## Timestamped Transcript"])
    if chunks:
        for ch in chunks:
            lines.append(f"- {ch['timestamp_label']} {ch['text']}")
    else:
        lines.append("- *(no spoken words detected in audio recording)*")

    lines.append("")
    return "\n".join(lines)


def process_audio_podcast(
    file_path: Path | str,
    *,
    stt_model: str = _DEFAULT_STT_MODEL,
    enable_stt: bool = True,
    chunk_window_s: float = 45.0,
    ollama_url: str | None = None,
    summary_model: str = _DEFAULT_SUMMARY_MODEL,
    keep_alive: str = _DEFAULT_KEEP_ALIVE,
    caption: str | None = None,
    canonical_url: str | None = None,
    supplied_transcript: list[dict[str, Any]] | None = None,
    transcriber: Callable[..., dict[str, Any]] | None = None,
    synthesizer: Callable[[dict[str, Any]], dict[str, Any] | None] | None = None,
    ffmpeg_bin: str | None = None,
    ffprobe_bin: str | None = None,
) -> dict[str, Any]:
    """Process an audio/podcast file (`.mp3`, `.m4a`, `.wav`, `.ogg`, `.flac`) with zero video frames."""
    resolved = _validate_existing_file(file_path, "file_path")
    ext = resolved.suffix.lower()
    if ext not in AUDIO_EXTS:
        raise MediaWorkerError(
            f"unsupported audio extension '{ext}'; expected one of {sorted(AUDIO_EXTS)}"
        )
    clean_ollama = validate_loopback_ollama_url(ollama_url)
    probe = _probe_audio_safe(resolved, ffprobe_bin=ffprobe_bin)

    format_tags = probe.get("format_tags") or {}
    tag_bits = [
        format_tags[k]
        for k in ("title", "artist", "album", "description", "comment")
        if k in format_tags and format_tags[k]
    ]
    effective_caption = "\n".join(
        part for part in [str(caption or "").strip(), *tag_bits] if part
    ).strip() or None

    raw_segments: list[dict[str, Any]] = []
    transcript_language: str | None = None
    if not probe.get("has_audio", True):
        stt_status = "silent_clip"
    elif supplied_transcript is not None:
        for seg in supplied_transcript:
            if isinstance(seg, dict) and str(seg.get("text") or "").strip():
                raw_segments.append(
                    {
                        "start_s": float(seg.get("start_s", 0.0)),
                        "end_s": float(seg.get("end_s", seg.get("start_s", 0.0))),
                        "text": str(seg["text"]).strip(),
                    }
                )
        stt_status = "transcribed" if raw_segments else "no_speech_detected"
    elif enable_stt:
        if transcriber is not None:
            stt_res = transcriber(resolved, model_size=stt_model)
        else:
            stt_res = transcribe_audio_with_faster_whisper(
                resolved,
                model_size=stt_model,
                device="cpu",
                compute_type="int8",
                ffmpeg_bin=ffmpeg_bin,
                timeout_s=600.0,
            )
        stt_status = str(stt_res.get("status") or "no_speech_detected")
        transcript_language = stt_res.get("language")
        for seg in stt_res.get("segments") or []:
            if isinstance(seg, dict) and str(seg.get("text") or "").strip():
                raw_segments.append(
                    {
                        "start_s": float(seg.get("start_s", 0.0)),
                        "end_s": float(seg.get("end_s", seg.get("start_s", 0.0))),
                        "text": str(seg["text"]).strip(),
                    }
                )
        if not raw_segments and stt_status == "transcribed":
            stt_status = "no_speech_detected"
    else:
        stt_status = "not_run"

    chunks = _chunk_transcript_segments(raw_segments, chunk_window_s=chunk_window_s)
    synthesis = synthesize_podcast_notes(
        title=resolved.name,
        caption=effective_caption,
        probe=probe,
        chunks=chunks,
        ollama_url=clean_ollama,
        model=summary_model,
        keep_alive=keep_alive,
        synthesizer=synthesizer,
    )
    markdown = render_podcast_markdown(
        title=resolved.name,
        probe=probe,
        chunks=chunks,
        stt_status=stt_status,
        synthesis=synthesis,
        canonical_url=canonical_url,
        caption=effective_caption,
        transcript_language=transcript_language,
    )
    locators = [{"locator": ch["timestamp_label"]} for ch in chunks] or [{"locator": "full text"}]

    return {
        "filename": resolved.name,
        "doc_type": "podcast",
        "source_type": "podcast",
        "extraction_mode": "audio_only",
        "frames": [],
        "probe": probe,
        "stt_status": stt_status,
        "transcript_language": transcript_language,
        "transcript_segments": raw_segments,
        "transcript_chunks": chunks,
        "synthesis": synthesis,
        "synthesis_status": synthesis.get("method", "deterministic"),
        "locators": locators,
        "markdown": markdown,
        "processed_at": _utc_now(),
    }


def process_audio_podcast_to_vault(
    vault: ICMVault,
    workspace: str,
    *,
    file_path: Path | str,
    source_type: str = "podcast",
    doc_date: str | None = None,
    client_or_entity: str | None = None,
    stt_model: str = _DEFAULT_STT_MODEL,
    enable_stt: bool = True,
    chunk_window_s: float = 45.0,
    ollama_url: str | None = None,
    summary_model: str = _DEFAULT_SUMMARY_MODEL,
    keep_alive: str = _DEFAULT_KEEP_ALIVE,
    caption: str | None = None,
    canonical_url: str | None = None,
    supplied_transcript: list[dict[str, Any]] | None = None,
    transcriber: Callable[..., dict[str, Any]] | None = None,
    synthesizer: Callable[[dict[str, Any]], dict[str, Any] | None] | None = None,
    ffmpeg_bin: str | None = None,
    ffprobe_bin: str | None = None,
) -> dict[str, Any]:
    """Ingest a local audio/podcast file into an ICM workspace's 01-originals & 02-parsed."""
    clean_ws = validate_slug(workspace)
    media_path = _validate_existing_file(file_path, "file_path")

    stored = vault.store_original(
        clean_ws,
        filename=sanitize_filename(media_path.name),
        source_path=media_path,
        canonical_url=canonical_url,
    )
    source_id = stored["source"]["source_id"]
    stored_filename = stored["source"]["stored_filename"]

    pod_res = process_audio_podcast(
        stored["original_path"],
        stt_model=stt_model,
        enable_stt=enable_stt,
        chunk_window_s=chunk_window_s,
        ollama_url=ollama_url,
        summary_model=summary_model,
        keep_alive=keep_alive,
        caption=caption,
        canonical_url=canonical_url,
        supplied_transcript=supplied_transcript,
        transcriber=transcriber,
        synthesizer=synthesizer,
        ffmpeg_bin=ffmpeg_bin,
        ffprobe_bin=ffprobe_bin,
    )

    resolved_source_type = str(source_type or "podcast").strip() or "podcast"
    extra_fm: dict[str, Any] = {
        "doc_type": "podcast",
        "source_type": resolved_source_type,
        "extraction_mode": "audio_only",
        "stt_status": pod_res["stt_status"],
        "synthesis_status": pod_res["synthesis_status"],
        "duration_s": pod_res["probe"].get("duration_s", 0.0),
    }
    if pod_res.get("transcript_language"):
        extra_fm["transcript_language"] = pod_res["transcript_language"]
    if doc_date:
        extra_fm["doc_date"] = str(doc_date).strip()
    if client_or_entity:
        extra_fm["client_or_entity"] = str(client_or_entity).strip()

    parsed = vault.save_parsed_markdown(
        clean_ws,
        source_id=source_id,
        markdown=pod_res["markdown"],
        parser_used="media_worker:audio_podcast",
        parser_tier="media",
        fallback_used=False,
        locators=pod_res["locators"],
        extra_frontmatter=extra_fm,
    )
    return {
        "source_id": source_id,
        "workspace": clean_ws,
        "sha256": stored["source"]["sha256"],
        "deduplicated": stored["deduplicated"],
        "original_filename": stored["source"]["original_filename"],
        "stored_filename": stored_filename,
        "original_url": stored["original_url"],
        "parsed_filename": parsed["parsed_filename"],
        "relative_parsed_path": parsed["relative_parsed_path"],
        **pod_res,
        "source_type": resolved_source_type,
        "markdown": parsed["markdown"],
    }


def generate_synthetic_test_audio(
    out_path: Path | str,
    *,
    duration_s: float = 2.0,
    sample_rate: int = 16000,
    frequency_hz: float = 440.0,
) -> Path:
    """Generate a deterministic local synthetic mono WAV file (pure stdlib, zero ffmpeg required)."""
    target = Path(out_path)
    target.parent.mkdir(parents=True, exist_ok=True)
    num_frames = max(1, int(round(float(duration_s) * int(sample_rate))))
    amplitude = 8000
    samples = bytearray()
    two_pi_f = 2.0 * math.pi * float(frequency_hz) / float(sample_rate)
    for i in range(num_frames):
        val = int(amplitude * math.sin(two_pi_f * i))
        samples.extend(struct.pack("<h", val))
    with wave.open(str(target), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(int(sample_rate))
        wf.writeframes(bytes(samples))
    return target.resolve(strict=True)
