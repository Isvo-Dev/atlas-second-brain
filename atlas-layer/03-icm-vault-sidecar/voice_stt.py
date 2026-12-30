"""Turns one short voice recording into text with Whisper on this computer.

The recording stays in memory: it is never written to disk, logged or sent on. A model is only used when it is already installed;
nothing is downloaded from here.
"""

from __future__ import annotations

import base64
import binascii
from functools import lru_cache
import io
import os
import threading
from typing import Any, Callable
import wave

RATE = 16_000
MAX_SECONDS = 60
_MAX_BASE64 = (RATE * 2 * MAX_SECONDS + 4096) * 4 // 3
_USE = threading.Lock()  # one recording at a time, so that voice cannot take the whole processor


def _model_class() -> Any:
    try:
        from faster_whisper import WhisperModel
    except Exception:
        return None
    return WhisperModel


@lru_cache(maxsize=1)
def _load(name: str) -> Any:
    # The folder rule is shared with the reel pipeline.
    from media_worker import _default_whisper_download_root

    make = _model_class()
    if make is None:
        raise LookupError("faster-whisper is not installed")
    return make(name, device="cpu", compute_type="int8", local_files_only=True,
                download_root=_default_whisper_download_root())


def load_model() -> Any:
    """The installed model, or None. A failure is not remembered, so installing a model later works."""
    try:
        return _load(os.environ.get("ATLAS_VOICE_STT_MODEL", "").strip() or "tiny")
    except Exception:
        return None


def _warm_up() -> None:
    # The part that finds speech takes seconds to load, and only does so when it is first used.
    with _USE:
        try:
            import numpy as np
            from faster_whisper.vad import get_speech_timestamps

            get_speech_timestamps(np.zeros(RATE, dtype="float32"))
        except Exception:
            pass  # the first question then loads it


def is_ready() -> bool:
    """Also loads what the first question needs, so that it does not wait."""
    with _USE:
        ready = load_model() is not None
    if ready:
        threading.Thread(target=_warm_up, daemon=True).start()
    return ready


def _recording(audio_base64: Any) -> io.BytesIO:
    if not isinstance(audio_base64, str) or not audio_base64 or len(audio_base64) > _MAX_BASE64:
        raise ValueError("audio_base64 must be a recording of at most 60 seconds")
    try:
        data = base64.b64decode(audio_base64, validate=True)
        with wave.open(io.BytesIO(data)) as wav:
            if (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) != (RATE, 1, 2):
                raise ValueError("the recording must be 16 kHz, mono, 16 bit")
            if wav.getnframes() > RATE * MAX_SECONDS:
                raise ValueError("the recording is longer than 60 seconds")
    except (binascii.Error, wave.Error, EOFError):
        raise ValueError("the recording is not a readable WAV file") from None
    return io.BytesIO(data)


def transcribe_recording(audio_base64: Any, *, load: Callable[[], Any] | None = None) -> dict[str, Any]:
    """status is transcribed, no_speech_detected, stt_unavailable or stt_error. A wrong recording raises ValueError."""
    recording = _recording(audio_base64)

    def reply(status: str, text: str = "", language: str | None = None) -> dict[str, Any]:
        return {"status": status, "text": text, "language": language}

    with _USE:
        model = (load or load_model)()
        if model is None:
            return reply("stt_unavailable")
        try:
            segments, info = model.transcribe(recording, beam_size=1, vad_filter=True, condition_on_previous_text=False)
            # Whisper invents short phrases such as "Thank you" in silence; it marks them as probably no speech.
            words = [s.text.strip() for s in segments if not (s.no_speech_prob >= 0.85 and len(s.text.split()) <= 3)]
        except Exception:
            return reply("stt_error")
    text = " ".join(w for w in words if w)
    return reply("transcribed", text, info.language) if text else reply("no_speech_detected")
