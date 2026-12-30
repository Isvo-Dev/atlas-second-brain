export const LONGEST_RECORDING_MS = 60_000;
export const RECORDING_RATE = 16_000;

/**
 * Decides from loudness when a person starts and stops talking.
 * hear() takes one reading and returns "started", "ended", "talkover" or null. The room's own noise is
 * the quietest moment of the last two seconds: speech has gaps, a fan has none.
 * While Atlas speaks the bar is higher, so that its own voice from a loudspeaker does not interrupt it.
 */
export function createHearing({
  pauseMs = 1100,
  startMs = 120,
  talkOverMs = 330,
  gapMs = 150,
  quietest = 0.015,
  aboveNoise = 3,
  loudestNoise = 0.05,
  whileSpeaking = 4,
} = {}) {
  let quietMoments = []; // [half second, quietest level in it]
  let talking = false;
  let loudSince = null;
  let lastLoud = null;
  let startedAt = 0;

  function reset() {
    talking = false;
    loudSince = null;
    lastLoud = null;
  }

  function roomNoise(level, at) {
    const half = Math.floor(at / 500);
    const now = quietMoments.at(-1);
    if (now?.[0] === half) now[1] = Math.min(now[1], level);
    else quietMoments.push([half, level]);
    quietMoments = quietMoments.filter(([h]) => h > half - 4);
    return Math.min(loudestNoise, ...quietMoments.map(([, l]) => l));
  }

  function hear(level, at, speaking = false) {
    const bar =
      Math.max(quietest, roomNoise(level, at) * aboveNoise) *
      (speaking && !talking ? whileSpeaking : 1);
    const loud = level >= bar;

    if (loud) {
      loudSince ??= at;
      lastLoud = at;
    } else if (!talking && at - lastLoud > gapMs) {
      loudSince = null;
    }

    if (talking) {
      const paused = at - lastLoud >= pauseMs;
      if (!paused && at - startedAt < LONGEST_RECORDING_MS - pauseMs)
        return null;
      reset();
      return "ended";
    }

    const needed = speaking ? talkOverMs : startMs;
    if (!loud || at - loudSince < needed) return null;
    talking = true;
    startedAt = loudSince;
    return speaking ? "talkover" : "started";
  }

  return { hear, reset };
}

export function loudness(samples) {
  let sum = 0;
  for (const s of samples) sum += s * s;
  return samples.length ? Math.sqrt(sum / samples.length) : 0;
}

/** Joins recorded pieces into one 16 kHz, mono, 16-bit WAV. */
export function encodeWav(pieces, rate) {
  const length = pieces.reduce((n, p) => n + p.length, 0);
  const all = new Float32Array(length);
  let at = 0;
  for (const piece of pieces) {
    all.set(piece, at);
    at += piece.length;
  }

  const step = rate / RECORDING_RATE;
  const count = Math.floor(length / step);
  const wav = new Uint8Array(44 + count * 2);
  const view = new DataView(wav.buffer);
  const text = (offset, value) =>
    [...value].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + count * 2, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, RECORDING_RATE, true);
  view.setUint32(28, RECORDING_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, count * 2, true);

  // Averaging the samples in each step keeps high tones from turning into noise.
  for (let i = 0; i < count; i += 1) {
    const from = Math.floor(i * step);
    const to = Math.max(from + 1, Math.floor((i + 1) * step));
    let sum = 0;
    for (let j = from; j < to; j += 1) sum += all[j];
    const value = Math.max(-1, Math.min(1, sum / (to - from)));
    view.setInt16(44 + i * 2, Math.round(value * 32767), true);
  }
  return wav;
}
