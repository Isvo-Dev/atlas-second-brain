// The one place that decides which voice of the browser may speak. Some browsers have online voices, which get the text.

export const NO_LOCAL_VOICE =
  "Atlas cannot read this aloud while online AI is off, because this browser has no voice that runs on this computer.";

const LIST_WAIT_MS = 1000;

/** Chrome loads its list of voices late. */
export async function browserVoicesReady(synth = window.speechSynthesis) {
  if (!synth || synth.getVoices().length) return;
  await new Promise((resolve) => {
    synth.addEventListener("voiceschanged", resolve, { once: true });
    setTimeout(resolve, LIST_WAIT_MS);
  });
}

/**
 * A voice that the browser marks as running on this computer, or undefined. Without a language, the usual one of the computer.
 * @param {SpeechSynthesisVoice[]} voices
 * @param {string} [language]
 */
export function localVoice(voices, language) {
  const local = voices.filter((v) => v.localService === true);
  const speaks = local.filter(
    (v) => language && v.lang.toLowerCase().startsWith(language)
  );
  const usual = (some) => some.find((v) => v.default) ?? some[0];
  return usual(speaks) ?? usual(local);
}

/**
 * Gives the speech its voice. Only while online AI is on may the browser choose one by itself, for the language when it is known.
 * @returns {boolean} false when no voice may speak
 */
export function giveVoice(speech, voices, { onlineAi, language } = {}) {
  if (onlineAi === true) {
    if (language) speech.lang = language;
    return true;
  }
  const voice = localVoice(voices, language);
  if (!voice) return false;
  speech.voice = voice;
  speech.lang = voice.lang;
  return true;
}
