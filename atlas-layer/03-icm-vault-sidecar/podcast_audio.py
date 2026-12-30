"""Turns a podcast episode into text with times, with Whisper on this computer.

The sound is read in pieces of a few minutes, so that a long episode needs little memory, shows how far it is, and can be stopped.
Nothing is downloaded from here, and nothing is written to disk.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Callable, Iterator

RATE = 16_000
MAX_SECONDS = 4 * 60 * 60
PIECE_S = 300
# A piece ends at the quietest moment of its last seconds, so that no word is cut in two.
QUIET_WITHIN_S = 20
# One line of text has one time. A line stays short, so that its time is close to every word in it.
MAX_LINE_S = 8


class PodcastError(ValueError):
    """The recording cannot be used. The text is shown to the user."""


def sound_kind(path: Path) -> str:
    """mp3, m4a or wav, by its content. The reader gets this kind and never guesses, because a playlist could name other files."""
    with path.open("rb") as file:
        head = file.read(12)
    if head[:4] == b"RIFF" and head[8:12] == b"WAVE":
        return "wav"
    if head[4:8] == b"ftyp":
        return "m4a"
    if head[:3] == b"ID3" or (len(head) > 1 and head[0] == 0xFF and head[1] & 0xE0 == 0xE0 and head[1] & 0x06):
        return "mp3"
    raise PodcastError("This is not a sound file that Atlas can read. It reads mp3, m4a and wav.")


def _open(path: Path) -> Any:
    try:
        import av
    except ImportError:
        raise PodcastError("The part of Atlas that reads sound is not installed.") from None
    kind = sound_kind(path)
    try:
        container = av.open(str(path), format={"m4a": "mp4"}.get(kind, kind), metadata_errors="ignore")
    except (av.error.FFmpegError, OSError):
        raise PodcastError("This sound file is damaged and cannot be read.") from None
    if not container.streams.audio:
        container.close()
        raise PodcastError("There is no sound in this file.")
    return container


def probe(path: Path | str) -> dict[str, Any]:
    """The kind, the length and the title that the file itself states."""
    path = Path(path)
    kind = sound_kind(path)
    with _open(path) as container:
        length = container.duration / 1_000_000 if container.duration else 0.0
        tags = {key.lower(): value for key, value in container.metadata.items()}
    if length > MAX_SECONDS:
        raise PodcastError("This episode is longer than 4 hours. That is more than Atlas can read.")
    return {"kind": kind, "duration_s": round(length, 1), "title": tags.get("title", "").strip(), "show": tags.get("album", "").strip()}


def _samples(path: Path) -> Iterator[Any]:
    import av

    with _open(path) as container:
        resampler = av.AudioResampler(format="s16", layout="mono", rate=RATE)
        frames = container.decode(audio=0)
        while True:
            try:
                frame = next(frames)
            except StopIteration:
                break
            except av.error.InvalidDataError:
                continue  # one bad moment in the file
            frame.pts = None
            for part in resampler.resample(frame):
                yield part.to_ndarray().reshape(-1)
        for part in resampler.resample(None):
            yield part.to_ndarray().reshape(-1)


def _quiet_cut(sound: Any) -> int:
    import numpy as np

    step = RATE // 10
    tail = sound[-QUIET_WITHIN_S * RATE:]
    tail = tail[: len(tail) // step * step].astype("float32").reshape(-1, step)
    # The mean of three steps, so that the cut is in the middle of a pause.
    loud = np.convolve((tail**2).mean(axis=1), np.ones(3), mode="valid")
    return len(sound) - min(len(sound), QUIET_WITHIN_S * RATE) + (int(loud.argmin()) + 1) * step + step // 2


def pieces(path: Path | str) -> Iterator[tuple[float, Any]]:
    """The sound in pieces of a few minutes, each with the second at which it starts."""
    import numpy as np

    waiting: list[Any] = []
    size, start = 0, 0
    for part in _samples(Path(path)):
        waiting.append(part)
        size += len(part)
        if start + size > MAX_SECONDS * RATE:
            raise PodcastError("This episode is longer than 4 hours. That is more than Atlas can read.")
        if size >= PIECE_S * RATE:
            sound = np.concatenate(waiting)
            cut = _quiet_cut(sound)
            yield start / RATE, sound[:cut]
            waiting, size, start = [sound[cut:]], len(sound) - cut, start + cut
    if size:
        yield start / RATE, np.concatenate(waiting)


def _lines(segment: Any) -> Iterator[tuple[float, float, str]]:
    """A segment as lines of a few seconds. A new line starts after a sentence, or when the line gets long."""
    line: list[Any] = []
    for word in segment.words or []:
        if line and (word.end - line[0].start > MAX_LINE_S or line[-1].word.rstrip().endswith((".", "?", "!", "。"))):
            yield line[0].start, line[-1].end, "".join(w.word for w in line)
            line = []
        line.append(word)
    if line:
        yield line[0].start, line[-1].end, "".join(w.word for w in line)
    elif not segment.words:
        yield segment.start, segment.end, segment.text


NO_SPEECH_MODEL = ("Atlas cannot turn speech into text yet, because its speech model is not installed. "
                   "Run Setup Atlas again and say yes when it asks about the speech model.")


def need_speech_model(load: Callable[[], Any] | None = None) -> None:
    """Says at the first look at an episode that the model is missing, not after the whole download and wait."""
    if load is None:
        from voice_stt import load_model as load
    if load() is None:
        raise PodcastError(NO_SPEECH_MODEL)


def transcribe(path: Path | str, *, load: Callable[[], Any] | None = None) -> Iterator[dict[str, Any]]:
    """Yields {"at": seconds} while it works, {"start", "end", "text"} for each line, and {"done": True, "language", "duration_s"} last."""
    if load is None:
        # The same model as for dictation. It is not locked for the whole episode, so dictation only waits a moment.
        from voice_stt import load_model as load
    model = load()
    if model is None:
        raise PodcastError(NO_SPEECH_MODEL)
    language, end = None, 0.0
    for start, sound in pieces(path):
        yield {"at": round(start, 1)}
        segments, info = model.transcribe(sound.astype("float32") / 32768.0, language=language, beam_size=5, vad_filter=True,
                                          condition_on_previous_text=False, word_timestamps=True)
        for segment in segments:
            # Whisper invents short phrases such as "Thank you" in silence; it marks them as probably no speech.
            if segment.no_speech_prob >= 0.85 and len(segment.text.split()) <= 3:
                continue
            language = language or info.language
            for first, last, text in _lines(segment):
                if text.strip():
                    yield {"start": round(start + float(first), 1), "end": round(start + float(last), 1), "text": text.strip()}
        end = start + len(sound) / RATE
        yield {"at": round(end, 1)}
    yield {"done": True, "language": language, "duration_s": round(end, 1)}
