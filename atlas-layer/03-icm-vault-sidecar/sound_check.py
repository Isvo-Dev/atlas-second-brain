"""Can this installation open sound? Setup runs it after the packages are installed, and stops when the answer is no.

Dictate, Talk and podcasts open every recording through PyAV, in two places: faster-whisper's own reader, and the podcast
reader of Atlas. A PyAV that refuses one of these calls installs without any complaint, and sound is then dead until a
person tries it. So both calls are made here once, on a second of generated tone. No microphone, no model, no network.

    python sound_check.py        prints what is wrong and ends with 1, or prints one line and ends with 0
"""
from __future__ import annotations

import math
import struct
import sys
import tempfile
import wave
from pathlib import Path

RATE = 16_000


def _tone(path: Path) -> None:
    """One second of a quiet tone, as a WAV file."""
    with wave.open(str(path), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(RATE)
        out.writeframes(b"".join(struct.pack("<h", int(3000 * math.sin(2 * math.pi * 440 * i / RATE))) for i in range(RATE)))


def problems() -> list[str]:
    """One sentence for each way of opening sound that does not work."""
    found = []
    with tempfile.TemporaryDirectory() as folder:
        tone = Path(folder) / "tone.wav"
        _tone(tone)
        try:
            from faster_whisper.audio import decode_audio

            if len(decode_audio(str(tone), sampling_rate=RATE)) < RATE // 2:
                found.append("The reader for dictation opened a second of sound and got almost nothing.")
        except Exception as error:  # every failure here means dead sound, whatever its kind
            found.append(f"The reader for dictation cannot open sound ({type(error).__name__}: {error}).")
        try:
            import podcast_audio

            if not 0.5 < podcast_audio.probe(tone)["duration_s"] < 1.5:
                found.append("The reader for podcasts opened a second of sound and measured another length.")
        except Exception as error:
            found.append(f"The reader for podcasts cannot open sound ({type(error).__name__}: {error}).")
    return found


def main() -> int:
    found = problems()
    for sentence in found:
        print(f"  [!] {sentence}")
    if found:
        try:
            import av

            print(f"      The sound library PyAV is version {av.__version__}. Atlas was tested with 18.1.1.")
        except Exception:
            pass
        return 1
    print("Sound can be opened: dictation and podcasts.")
    return 0


if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    sys.exit(main())
