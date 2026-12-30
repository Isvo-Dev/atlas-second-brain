"""Cross-platform local hardware telemetry for Atlas ICM Sidecar.

Pure Python 3.11+ standard library. Zero CUDA-only or Windows-only hard dependencies.
Supports:
  - Windows: ``ctypes`` GlobalMemoryStatusEx / GetSystemTimes + optional ``nvidia-smi``
  - macOS Apple Silicon (M1-M4, 8GB/16GB+ unified RAM): ``sysctl`` + ``vm_stat`` + ``os.getloadavg``
  - Linux fallback: ``/proc/meminfo`` + ``/proc/stat`` + optional ``nvidia-smi``
  - Loopback-only Ollama ``/api/ps`` inspection (``127.0.0.1`` / ``localhost`` only)
  - Recommended hardware profile: ``"air-compact"`` vs ``"desktop-gpu"``
"""

from __future__ import annotations

import ctypes
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import threading
import time
from typing import Any
import urllib.error
from urllib.parse import urlsplit
import urllib.request

_ALLOWED_LOOPBACK_HOSTS: frozenset[str] = frozenset({"127.0.0.1", "localhost"})
_CPU_LOCK = threading.Lock()
_LAST_WIN_CPU_TIMES: tuple[int, int, int] | None = None
_LAST_LINUX_CPU_TIMES: tuple[int, int] | None = None


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _clamp_percent(value: float) -> float:
    return round(max(0.0, min(100.0, float(value))), 1)


def validate_loopback_ollama_url(ollama_url: str | None) -> str | None:
    if ollama_url is None:
        return None
    if not isinstance(ollama_url, str) or not ollama_url.strip():
        raise ValueError("ollama_url must be None or a non-empty loopback URL")
    parsed = urlsplit(ollama_url.strip())
    if parsed.scheme.lower() not in ("http", "https"):
        raise ValueError("ollama_url must use http or https scheme")
    hostname = (parsed.hostname or "").lower()
    if hostname not in _ALLOWED_LOOPBACK_HOSTS:
        raise ValueError("ollama_url must target loopback (127.0.0.1 or localhost) only")
    return ollama_url.strip().rstrip("/")


def _run_short_cmd(cmd: list[str], timeout_s: float = 1.5) -> str | None:
    kwargs: dict[str, Any] = {
        "capture_output": True,
        "text": True,
        "encoding": "utf-8",
        "errors": "replace",
        "timeout": min(float(timeout_s), 2.0),
        "check": False,
        "stdin": subprocess.DEVNULL,
    }
    if sys.platform == "win32" and hasattr(subprocess, "CREATE_NO_WINDOW"):
        kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
    try:
        proc = subprocess.run(cmd, **kwargs)
    except (OSError, subprocess.SubprocessError):
        return None
    if proc.returncode != 0:
        return None
    return proc.stdout


# ----------------------------------------------------------------------
# Parsers (pure functions so macOS / Windows / Linux can all be unit-tested)
# ----------------------------------------------------------------------


def parse_nvidia_smi_csv(stdout: str) -> dict[str, Any] | None:
    """Parse ``nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu``."""
    if not isinstance(stdout, str) or not stdout.strip():
        return None
    first_line = stdout.strip().splitlines()[0]
    parts = [p.strip() for p in first_line.split(",")]
    if len(parts) < 5:
        return None
    name = parts[0]
    try:
        gpu_util = _clamp_percent(float(parts[1]))
        vram_used = float(parts[2])
        vram_total = float(parts[3])
        temp_c = float(parts[4])
    except ValueError:
        return None
    vram_pct = _clamp_percent((vram_used / vram_total) * 100.0) if vram_total > 0 else 0.0
    return {
        "gpu_available": True,
        "gpu_backend": "nvidia-cuda",
        "gpu_name": name,
        "gpu_util_percent": gpu_util,
        "vram_used_mib": round(vram_used, 1),
        "vram_total_mib": round(vram_total, 1),
        "vram_percent": vram_pct,
        "gpu_temp_c": round(temp_c, 1),
        "unified_memory": False,
    }


def parse_vm_stat_output(vm_stat_stdout: str, total_mem_bytes: int) -> tuple[float, float, float]:
    """Parse macOS ``vm_stat`` output + ``sysctl -n hw.memsize`` into (used_gb, total_gb, percent)."""
    if total_mem_bytes <= 0:
        return 0.0, 0.0, 0.0
    page_size = 16384  # Apple Silicon default 16 KB pages
    m_page = re.search(r"page size of\s+(\d+)\s+bytes", vm_stat_stdout or "", re.IGNORECASE)
    if m_page:
        page_size = int(m_page.group(1))

    counts: dict[str, int] = {}
    for line in (vm_stat_stdout or "").splitlines():
        if ":" not in line:
            continue
        key, val = line.split(":", 1)
        digits = re.sub(r"[^0-9]", "", val)
        if digits:
            counts[key.strip().lower()] = int(digits)

    active = counts.get("pages active", 0)
    wired = counts.get("pages wired down", 0)
    compressed = counts.get("pages occupied by compressor", 0)
    speculative = counts.get("pages speculative", 0)
    free_pages = counts.get("pages free", 0)
    inactive = counts.get("pages inactive", 0)

    if active or wired or compressed:
        used_bytes = (active + wired + compressed) * page_size
    elif free_pages or inactive or speculative:
        avail_bytes = (free_pages + inactive + speculative) * page_size
        used_bytes = max(0, total_mem_bytes - avail_bytes)
    else:
        used_bytes = 0

    used_bytes = min(used_bytes, total_mem_bytes)
    gb = float(1024 ** 3)
    return (
        round(used_bytes / gb, 2),
        round(total_mem_bytes / gb, 2),
        _clamp_percent((used_bytes / total_mem_bytes) * 100.0),
    )


def parse_proc_meminfo(meminfo_text: str) -> tuple[float, float, float]:
    values_kb: dict[str, int] = {}
    for line in (meminfo_text or "").splitlines():
        if ":" not in line:
            continue
        key, rest = line.split(":", 1)
        parts = rest.strip().split()
        if parts and parts[0].isdigit():
            values_kb[key.strip()] = int(parts[0])
    total_kb = values_kb.get("MemTotal", 0)
    if total_kb <= 0:
        return 0.0, 0.0, 0.0
    avail_kb = values_kb.get("MemAvailable")
    if avail_kb is None:
        avail_kb = (
            values_kb.get("MemFree", 0)
            + values_kb.get("Buffers", 0)
            + values_kb.get("Cached", 0)
        )
    used_kb = max(0, total_kb - avail_kb)
    kb_per_gb = float(1024 ** 2)
    return (
        round(used_kb / kb_per_gb, 2),
        round(total_kb / kb_per_gb, 2),
        _clamp_percent((used_kb / total_kb) * 100.0),
    )


def recommend_hardware_profile(
    *,
    platform_os: str,
    arch: str,
    ram_total_gb: float,
    gpu_available: bool,
    gpu_backend: str | None = None,
    vram_total_mib: float | None = None,
    unified_memory: bool = False,
) -> dict[str, Any]:
    """Recommend ``'air-compact'`` vs ``'desktop-gpu'`` profile with safe runtime defaults."""
    is_desktop_gpu = False
    reason = ""

    if gpu_available and gpu_backend == "nvidia-cuda" and (vram_total_mib or 0.0) >= 6000.0:
        is_desktop_gpu = True
        reason = f"Discrete NVIDIA GPU detected ({round((vram_total_mib or 0)/1024.0, 1)} GB VRAM)"
    elif unified_memory and ram_total_gb >= 24.0:
        is_desktop_gpu = True
        reason = f"Apple Silicon high-memory host ({ram_total_gb:.0f} GB unified RAM)"
    elif unified_memory:
        is_desktop_gpu = False
        reason = f"Apple Silicon unified memory ({ram_total_gb:.0f} GB RAM) — fanless/compact budget"
    else:
        is_desktop_gpu = False
        reason = f"CPU-first or compact host ({platform_os}/{arch}, {ram_total_gb:.0f} GB RAM)"

    if is_desktop_gpu:
        return {
            "profile": "desktop-gpu",
            "reason": reason,
            "recommended_settings": {
                "ollama_keep_alive": "5m",
                "vision_model": "qwen3-vl:4b",
                "chat_model": "qwen3:4b-instruct",
                "embed_model": "bge-m3:latest",
                "ocr_threads": 4,
                "max_vision_frames": 12,
                "docling_device": "auto",
            },
        }
    return {
        "profile": "air-compact",
        "reason": reason,
        "recommended_settings": {
            "ollama_keep_alive": "2m",
            "vision_model": "qwen3-vl:4b",
            "chat_model": "qwen3:4b-instruct",
            "embed_model": "bge-m3:latest",
            "ocr_threads": 2 if ram_total_gb <= 8.5 else 4,
            "max_vision_frames": 8,
            "docling_device": "cpu" if not unified_memory else "mps",
        },
    }


# ----------------------------------------------------------------------
# Platform-specific samplers
# ----------------------------------------------------------------------


class _MEMORYSTATUSEX(ctypes.Structure):
    _fields_ = [
        ("dwLength", ctypes.c_ulong),
        ("dwMemoryLoad", ctypes.c_ulong),
        ("ullTotalPhys", ctypes.c_ulonglong),
        ("ullAvailPhys", ctypes.c_ulonglong),
        ("ullTotalPageFile", ctypes.c_ulonglong),
        ("ullAvailPageFile", ctypes.c_ulonglong),
        ("ullTotalVirtual", ctypes.c_ulonglong),
        ("ullAvailVirtual", ctypes.c_ulonglong),
        ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
    ]


class _FILETIME(ctypes.Structure):
    _fields_ = [
        ("dwLowDateTime", ctypes.c_uint32),
        ("dwHighDateTime", ctypes.c_uint32),
    ]


def _filetime_to_int(ft: _FILETIME) -> int:
    return (int(ft.dwHighDateTime) << 32) | int(ft.dwLowDateTime)


def _sample_windows_ram() -> tuple[float, float, float]:
    status = _MEMORYSTATUSEX()
    status.dwLength = ctypes.sizeof(_MEMORYSTATUSEX)
    ok = ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status))
    if not ok or status.ullTotalPhys == 0:
        return 0.0, 0.0, 0.0
    total = float(status.ullTotalPhys)
    used = max(0.0, total - float(status.ullAvailPhys))
    gb = float(1024 ** 3)
    return round(used / gb, 2), round(total / gb, 2), _clamp_percent((used / total) * 100.0)


def _read_windows_system_times() -> tuple[int, int, int] | None:
    idle, kernel, user = _FILETIME(), _FILETIME(), _FILETIME()
    ok = ctypes.windll.kernel32.GetSystemTimes(
        ctypes.byref(idle), ctypes.byref(kernel), ctypes.byref(user)
    )
    if not ok:
        return None
    return _filetime_to_int(idle), _filetime_to_int(kernel), _filetime_to_int(user)


def _sample_windows_cpu() -> float:
    global _LAST_WIN_CPU_TIMES
    with _CPU_LOCK:
        first = _LAST_WIN_CPU_TIMES
        if first is None:
            first = _read_windows_system_times()
            if first is None:
                return 0.0
            time.sleep(0.05)
        second = _read_windows_system_times()
        if second is None:
            return 0.0
        _LAST_WIN_CPU_TIMES = second
    d_idle = second[0] - first[0]
    d_total = (second[1] - first[1]) + (second[2] - first[2])
    if d_total <= 0:
        return 0.0
    busy = max(0, d_total - d_idle)
    return _clamp_percent((busy / d_total) * 100.0)


def _sample_macos_ram() -> tuple[float, float, float]:
    mem_str = _run_short_cmd(["sysctl", "-n", "hw.memsize"])
    if not mem_str or not mem_str.strip().isdigit():
        return 0.0, 0.0, 0.0
    total_bytes = int(mem_str.strip())
    vm_out = _run_short_cmd(["vm_stat"]) or ""
    return parse_vm_stat_output(vm_out, total_bytes)


def _sample_macos_gpu(ram_total_gb: float, ram_used_gb: float, ram_percent: float) -> dict[str, Any]:
    brand = (_run_short_cmd(["sysctl", "-n", "machdep.cpu.brand_string"]) or "").strip()
    is_apple_silicon = platform.machine().lower() in ("arm64", "aarch64") or "apple" in brand.lower()
    if is_apple_silicon:
        return {
            "gpu_available": True,
            "gpu_backend": "apple-mps",
            "gpu_name": brand or "Apple Silicon Unified GPU",
            "gpu_util_percent": None,
            "vram_used_mib": round(ram_used_gb * 1024.0, 1),
            "vram_total_mib": round(ram_total_gb * 1024.0, 1),
            "vram_percent": ram_percent,
            "gpu_temp_c": None,
            "unified_memory": True,
        }
    return _unavailable_gpu()


def _sample_posix_cpu() -> float:
    global _LAST_LINUX_CPU_TIMES
    stat_path = Path("/proc/stat")
    if stat_path.is_file():
        def _read_linux() -> tuple[int, int] | None:
            try:
                first_line = stat_path.read_text(encoding="utf-8", errors="ignore").splitlines()[0]
                nums = [int(x) for x in first_line.split()[1:]]
                if len(nums) >= 4:
                    idle = nums[3] + (nums[4] if len(nums) > 4 else 0)
                    return idle, sum(nums)
            except (OSError, ValueError, IndexError):
                return None
            return None

        with _CPU_LOCK:
            first = _LAST_LINUX_CPU_TIMES
            if first is None:
                first = _read_linux()
                if first is None:
                    return 0.0
                time.sleep(0.05)
            second = _read_linux()
            if second is None:
                return 0.0
            _LAST_LINUX_CPU_TIMES = second
        d_idle = second[0] - first[0]
        d_total = second[1] - first[1]
        if d_total > 0:
            return _clamp_percent(((d_total - d_idle) / d_total) * 100.0)

    if hasattr(os, "getloadavg"):
        try:
            load1, _, _ = os.getloadavg()
            cpus = max(1, os.cpu_count() or 1)
            return _clamp_percent((load1 / cpus) * 100.0)
        except OSError:
            pass
    return 0.0


def _unavailable_gpu() -> dict[str, Any]:
    return {
        "gpu_available": False,
        "gpu_backend": None,
        "gpu_name": None,
        "gpu_util_percent": None,
        "vram_used_mib": None,
        "vram_total_mib": None,
        "vram_percent": None,
        "gpu_temp_c": None,
        "unified_memory": False,
    }


def _probe_nvidia_gpu(timeout_s: float = 1.5) -> dict[str, Any]:
    binary = shutil.which("nvidia-smi")
    if not binary:
        return _unavailable_gpu()
    out = _run_short_cmd(
        [
            binary,
            "--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu",
            "--format=csv,noheader,nounits",
        ],
        timeout_s=timeout_s,
    )
    if not out:
        return _unavailable_gpu()
    parsed = parse_nvidia_smi_csv(out)
    return parsed if parsed is not None else _unavailable_gpu()


def _probe_ollama(ollama_url: str | None, timeout_s: float = 1.5) -> dict[str, Any]:
    clean_url = validate_loopback_ollama_url(ollama_url)
    if clean_url is None:
        return {
            "ollama_configured": False,
            "ollama_reachable": False,
            "ollama_models_loaded": [],
        }

    req = urllib.request.Request(f"{clean_url}/api/ps", method="GET")
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(req, timeout=min(float(timeout_s), 1.5)) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
        parsed = json.loads(raw)
        loaded: list[str] = []
        models = parsed.get("models") if isinstance(parsed, dict) else None
        if isinstance(models, list):
            for item in models:
                if isinstance(item, dict):
                    name = item.get("name") or item.get("model")
                    if isinstance(name, str) and name.strip():
                        loaded.append(name.strip())
        return {
            "ollama_configured": True,
            "ollama_reachable": True,
            "ollama_models_loaded": loaded,
        }
    except (urllib.error.URLError, OSError, TimeoutError, ValueError):
        return {
            "ollama_configured": True,
            "ollama_reachable": False,
            "ollama_models_loaded": [],
        }


def compute_load_level(
    *,
    cpu_percent: float | None = None,
    ram_percent: float | None = None,
    gpu_util_percent: float | None = None,
    vram_percent: float | None = None,
) -> str:
    metrics = [
        float(val)
        for val in (cpu_percent, ram_percent, gpu_util_percent, vram_percent)
        if val is not None
    ]
    peak = max(metrics) if metrics else 0.0
    if peak >= 85.0:
        return "high"
    if peak >= 65.0:
        return "moderate"
    return "low"


def format_hardware_summary(sample: dict[str, Any]) -> str:
    cpu = round(float(sample.get("cpu_percent") or 0.0))
    ram = round(float(sample.get("ram_percent") or 0.0))
    parts = [f"CPU {cpu}%", f"RAM {ram}%"]
    if sample.get("unified_memory"):
        used = sample.get("ram_used_gb") or 0.0
        total = sample.get("ram_total_gb") or 0.0
        parts = [f"CPU {cpu}%", f"Unified {used:.1f}/{total:.0f} GB ({ram}%)"]
    elif sample.get("gpu_available"):
        gpu_util = sample.get("gpu_util_percent")
        vram_used = sample.get("vram_used_mib")
        vram_total = sample.get("vram_total_mib")
        gpu_part = f"GPU {round(float(gpu_util))}%" if gpu_util is not None else "GPU"
        if vram_used is not None and vram_total is not None and float(vram_total) > 0:
            gpu_part = f"{gpu_part} ({float(vram_used)/1024.0:.1f}/{float(vram_total)/1024.0:.1f} GB)"
        parts.append(gpu_part)
    profile = sample.get("recommended_profile")
    if profile:
        parts.append(profile)
    return " · ".join(parts)


def sample_hardware_load(
    *,
    ollama_url: str | None = None,
    include_gpu: bool = True,
) -> dict[str, Any]:
    """Sample local CPU, RAM/unified memory, GPU, loopback Ollama, and recommended profile."""
    clean_ollama = validate_loopback_ollama_url(ollama_url)
    plat = sys.platform
    arch = platform.machine().lower() or "unknown"

    if plat == "win32":
        ram_used_gb, ram_total_gb, ram_percent = _sample_windows_ram()
        cpu_percent = _sample_windows_cpu()
        gpu_info = _probe_nvidia_gpu() if include_gpu else _unavailable_gpu()
    elif plat == "darwin":
        ram_used_gb, ram_total_gb, ram_percent = _sample_macos_ram()
        cpu_percent = _sample_posix_cpu()
        gpu_info = (
            _sample_macos_gpu(ram_total_gb, ram_used_gb, ram_percent)
            if include_gpu
            else _unavailable_gpu()
        )
    else:
        meminfo = Path("/proc/meminfo")
        if meminfo.is_file():
            ram_used_gb, ram_total_gb, ram_percent = parse_proc_meminfo(
                meminfo.read_text(encoding="utf-8", errors="ignore")
            )
        else:
            ram_used_gb, ram_total_gb, ram_percent = 0.0, 0.0, 0.0
        cpu_percent = _sample_posix_cpu()
        gpu_info = _probe_nvidia_gpu() if include_gpu else _unavailable_gpu()

    ollama_info = _probe_ollama(clean_ollama)
    profile_info = recommend_hardware_profile(
        platform_os=plat,
        arch=arch,
        ram_total_gb=ram_total_gb,
        gpu_available=bool(gpu_info["gpu_available"]),
        gpu_backend=gpu_info.get("gpu_backend"),
        vram_total_mib=gpu_info.get("vram_total_mib"),
        unified_memory=bool(gpu_info.get("unified_memory")),
    )

    load_level = compute_load_level(
        cpu_percent=cpu_percent,
        ram_percent=ram_percent,
        gpu_util_percent=gpu_info.get("gpu_util_percent"),
        vram_percent=gpu_info.get("vram_percent"),
    )

    sample: dict[str, Any] = {
        "platform": plat,
        "arch": arch,
        "cpu_count": os.cpu_count() or 1,
        "cpu_percent": cpu_percent,
        "ram_used_gb": ram_used_gb,
        "ram_total_gb": ram_total_gb,
        "ram_percent": ram_percent,
        "unified_memory": bool(gpu_info.get("unified_memory")),
        "gpu_available": bool(gpu_info["gpu_available"]),
        "gpu_backend": gpu_info.get("gpu_backend"),
        "gpu_name": gpu_info["gpu_name"],
        "gpu_util_percent": gpu_info["gpu_util_percent"],
        "vram_used_mib": gpu_info["vram_used_mib"],
        "vram_total_mib": gpu_info["vram_total_mib"],
        "vram_percent": gpu_info["vram_percent"],
        "gpu_temp_c": gpu_info["gpu_temp_c"],
        "ollama_configured": bool(ollama_info["ollama_configured"]),
        "ollama_reachable": bool(ollama_info["ollama_reachable"]),
        "ollama_models_loaded": list(ollama_info["ollama_models_loaded"]),
        "recommended_profile": profile_info["profile"],
        "profile_reason": profile_info["reason"],
        "recommended_settings": profile_info["recommended_settings"],
        "load_level": load_level,
        "sampled_at": _utc_now(),
    }
    sample["summary"] = format_hardware_summary(sample)
    return sample
