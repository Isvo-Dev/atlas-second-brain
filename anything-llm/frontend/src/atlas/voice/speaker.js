import { giveVoice, localVoice } from "./browserVoices.js";

/**
 * Speaks sentences in order. While one is heard the next is prepared, never more, so that little is wasted when a person cuts in.
 * A voice has prepare(text, signal), which gives a sound with play() and stop(). onPlay(text) comes when a sentence starts.
 */
export function createSpeaker({
  voice,
  onPlay = () => {},
  onSpoken,
  onProblem,
}) {
  let waiting = [];
  let ahead = null;
  let aheadText = "";
  let playing = null;
  let run = new AbortController();
  let preparing = false;

  function stop() {
    run.abort();
    run = new AbortController();
    playing?.stop();
    ahead?.stop();
    waiting = [];
    ahead = playing = null;
    preparing = false;
  }

  function fail(mine, error) {
    if (mine.signal.aborted) return;
    stop();
    onProblem(error);
  }

  async function prepare() {
    if (preparing || ahead || !waiting.length) return;
    preparing = true;
    const mine = run;
    try {
      const text = waiting.shift();
      const sound = await voice.prepare(text, mine.signal);
      if (mine.signal.aborted) return sound.stop();
      preparing = false;
      ahead = sound;
      aheadText = text;
      play();
    } catch (error) {
      fail(mine, error);
    }
  }

  async function play() {
    if (playing || !ahead) return;
    const mine = run;
    playing = ahead;
    ahead = null;
    try {
      const heard = playing.play();
      onPlay(aheadText);
      prepare();
      await heard;
      if (mine.signal.aborted) return;
      playing = null;
      onSpoken();
      if (!mine.signal.aborted) play();
    } catch (error) {
      fail(mine, error);
    }
  }

  function say(text) {
    waiting.push(text);
    prepare();
  }

  return { say, stop };
}

/** The browser's own speech, with a voice on this computer only. Null when there is none. */
export function createBrowserVoice({
  synth = window.speechSynthesis,
  Utterance = window.SpeechSynthesisUtterance,
  language = () => "en",
} = {}) {
  if (!localVoice(synth.getVoices(), language())) return null;
  return {
    async prepare(text) {
      const speech = new Utterance(text);
      // In a conversation always a voice of this computer, also while online AI is on.
      if (!giveVoice(speech, synth.getVoices(), { language: language() }))
        throw new Error("No voice of this computer.");
      return {
        play: () =>
          new Promise((resolve, reject) => {
            speech.onend = resolve;
            speech.onerror = reject;
            synth.speak(speech);
          }),
        stop: () => synth.cancel(),
      };
    },
  };
}

function playInPage(url) {
  const audio = new Audio(url);
  const done = new Promise((resolve, reject) => {
    audio.onended = resolve;
    audio.onerror = reject;
    audio.play().catch(reject);
  });
  return { done, stop: () => audio.pause() };
}

/** A voice that makes sound files first. sounds(text, signal) gives their addresses in order. */
export function createSoundVoice(
  sounds,
  { playUrl = playInPage, release = (url) => URL.revokeObjectURL(url) } = {}
) {
  return {
    async prepare(text, signal) {
      let urls = await sounds(text, signal);
      let current = null;
      let stopped = false;
      const free = () => {
        urls.forEach(release);
        urls = [];
      };
      return {
        async play() {
          try {
            for (const url of urls) {
              if (stopped) return;
              current = playUrl(url);
              await current.done;
            }
          } finally {
            free();
          }
        },
        stop() {
          stopped = true;
          current?.stop();
          free();
        },
      };
    },
  };
}

/** Piper on this computer. The client is PiperTTSClient. */
export function piperSounds(client, voiceId = null) {
  return (text, signal) =>
    new Promise((resolve, reject) => {
      const urls = [];
      const abort = client.streamAudioForText(text, voiceId, {
        onChunk: (url) => urls.push(url),
        onEnd: () => resolve(urls),
        onError: reject,
      });
      signal.addEventListener("abort", () => {
        abort();
        urls.forEach((url) => URL.revokeObjectURL(url));
        reject(signal.reason);
      });
    });
}
