import { createHearing, encodeWav, loudness } from "./hearing.mjs";

const BEFORE_VOICE_S = 1;

/**
 * Cuts the microphone's sound into one recording per question. It lives in memory only.
 * mode() says what Atlas does now: "listening", "speaking" (only talking over counts) or "off".
 */
export function createRecorder({
  rate,
  mode,
  onTalk,
  onTalkOver,
  onRecording,
  onLevel,
}) {
  const hearing = createHearing();
  let pieces = [];
  let recording = false;
  let samples = 0;
  let before = "off";

  function forget() {
    hearing.reset();
    pieces = [];
    recording = false;
  }

  /** Ends the question now, without waiting for a pause. */
  function finish() {
    if (!recording) return;
    const wav = encodeWav(pieces, rate);
    forget();
    onRecording(wav);
  }

  function add(piece) {
    const now = mode();
    if (now === "off" || (now !== before && !recording)) forget();
    before = now;
    samples += piece.length;
    if (now === "off") return;

    const level = loudness(piece);
    onLevel?.(level);
    pieces.push(piece);
    if (!recording)
      while ((pieces.length - 1) * piece.length > BEFORE_VOICE_S * rate)
        pieces.shift();

    const event = hearing.hear(
      level,
      (samples / rate) * 1000,
      now === "speaking"
    );
    if (event === "ended") {
      finish();
    } else if (event) {
      recording = true;
      if (event === "talkover") onTalkOver();
      onTalk?.();
    }
  }

  return { add, finish };
}

// Runs beside the page, so that a busy page does not lose sound.
const WORKLET = `registerProcessor("atlas-microphone", class extends AudioWorkletProcessor {
  constructor() { super(); this.piece = new Float32Array(1024); this.at = 0; }
  process([[sound]]) {
    if (!sound) return true;
    this.piece.set(sound, this.at);
    this.at += sound.length;
    if (this.at === this.piece.length) { this.port.postMessage(this.piece); this.at = 0; }
    return true;
  }
});`;

/**
 * Opens the microphone. finish() sends the question now, close() releases the microphone.
 * options.signal ends the opening: the microphone is released at once, or as soon as the browser hands it over.
 */
export async function openMicrophone(
  options,
  {
    media = navigator.mediaDevices,
    Context = window.AudioContext,
    Worklet = window.AudioWorkletNode,
    waitMs = 8000,
  } = {}
) {
  const stream = await media.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
    },
  });
  let context = null;
  let recorder = null;
  let open = true;
  // Only when it is unplugged or taken away, not when Atlas closes it.
  stream.getTracks().forEach((track) => {
    track.onended = () => open && options.onLost?.();
  });
  async function close() {
    if (!open) return;
    open = false;
    stream.getTracks().forEach((track) => track.stop());
    await context?.close();
  }

  const { signal } = options;
  // A step that hangs would keep the microphone on, so each one ends after a while, and at once when it is not wanted any more.
  function within(step, message) {
    let timer;
    let stop;
    const end = new Promise((_, reject) => {
      timer = setTimeout(reject, waitMs, new Error(message));
      stop = () => reject(signal.reason);
      signal?.addEventListener("abort", stop);
    });
    return Promise.race([step, end]).finally(() => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
    });
  }
  try {
    if (signal?.aborted) throw signal.reason;
    context = new Context();
    const address = URL.createObjectURL(
      new Blob([WORKLET], { type: "text/javascript" })
    );
    await within(
      context.audioWorklet.addModule(address),
      "The sound module did not load."
    ).finally(() => URL.revokeObjectURL(address));
    recorder = createRecorder({ ...options, rate: context.sampleRate });
    const node = new Worklet(context, "atlas-microphone");
    // Open means that sound arrives. Before that, the first words would be lost.
    const sound = new Promise((resolve) => {
      node.port.onmessage = ({ data }) => {
        resolve();
        if (open) recorder.add(data);
      };
      context.createMediaStreamSource(stream).connect(node);
      context.resume?.();
    });
    await within(sound, "No sound arrived.");
  } catch (error) {
    // The microphone itself is released at once. Closing the rest can hang too, so nobody waits for it.
    close().catch(() => {});
    throw error;
  }
  return { close, finish: recorder.finish };
}
