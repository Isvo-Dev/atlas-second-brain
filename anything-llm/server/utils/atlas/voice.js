const { getAudioFileInfo } = require("../TextToSpeech/audioFormat");
const { isOnlineAiOn, whyRefused } = require("./onlineAi");

const LONGEST_SENTENCE = 1000;
// An online voice can cost money for each sentence. The page speaks at most 12 for an answer.
const ONLINE_SENTENCES_A_MINUTE = 60;
let onlineTimes = [];
const LOCAL_HOSTS = ["127.0.0.1", "localhost", "[::1]"];
const NAMES = {
  elevenlabs: "ElevenLabs",
  openai: "OpenAI",
  "generic-openai": "The voice service",
  kokoro: "Kokoro",
};
// The setting each voice service cannot work without.
const NEEDS = {
  elevenlabs: "TTS_ELEVEN_LABS_KEY",
  openai: "TTS_OPEN_AI_KEY",
  "generic-openai": "TTS_OPEN_AI_COMPATIBLE_ENDPOINT",
  kokoro: "TTS_KOKORO_ENDPOINT",
};

// An address that cannot be read counts as online: Atlas never calls an unknown service local.
function isOnline(voice, env) {
  if (voice === "elevenlabs" || voice === "openai") return true;
  try {
    return !LOCAL_HOSTS.includes(new URL(env[NEEDS[voice]]).hostname);
  } catch {
    return true;
  }
}

/**
 * How the dictation button may listen. The browser can send the sound to its maker, so it only listens while online AI is on.
 * A service that may not be used now gives way to the listening on this computer.
 * @returns {"browser" | "local" | "service"}
 */
function dictationWay({ env = process.env, on = isOnlineAiOn() } = {}) {
  const provider = env.STT_PROVIDER || "native";
  if (provider === "native") return on ? "browser" : "local";
  return whyRefused("dictation", { provider }, { on, env })
    ? "local"
    : "service";
}

/**
 * Which voice reads answers, and whether text leaves this computer for it. Holds no key.
 * @returns {{voice: string, name?: string, online: boolean, ready: boolean, voiceId?: string|null}}
 */
function voiceStatus(env = process.env) {
  const chosen = env.TTS_PROVIDER || "native";
  if (chosen === "piper_local")
    return {
      voice: "piper",
      online: false,
      ready: true,
      voiceId: env.TTS_PIPER_VOICE_MODEL || null,
    };
  if (!NAMES[chosen]) return { voice: "browser", online: false, ready: true };
  return {
    voice: chosen,
    name: NAMES[chosen],
    online: isOnline(chosen, env),
    // The OpenAI voice also takes the key of the Keys page, as its own code does.
    ready: !!(env[NEEDS[chosen]] || (chosen === "openai" && env.OPEN_AI_KEY)),
  };
}

/** Counts a sentence for an online voice. False when this minute already had enough of them. */
function mayGoOnline(now) {
  onlineTimes = onlineTimes.filter((time) => now - time < 60_000);
  if (onlineTimes.length >= ONLINE_SENTENCES_A_MINUTE) return false;
  onlineTimes.push(now);
  return true;
}

function defaultVoice() {
  return require("../TextToSpeech").getTTSProvider();
}

/**
 * What voice, dictation and "Listen" may use now. refused says why the voice chosen in Settings may not speak, or is null.
 * @returns {{onlineAi: boolean, dictation: "browser" | "local" | "service", refused: string | null}}
 */
function voiceRules({ env = process.env, on = isOnlineAiOn() } = {}) {
  const { voice, name } = voiceStatus(env);
  return {
    onlineAi: on,
    dictation: dictationWay({ env, on }),
    refused: name
      ? whyRefused("voice", { provider: voice }, { on, env }) || null
      : null,
  };
}

/**
 * Speaks one sentence with the service chosen in Settings. Never throws, and never logs or returns the sentence or the key.
 * shown is the voice that the page names. Another one gets no text, because the person does not know about it yet.
 * @returns {Promise<{ok: true, audio: Buffer, mime: string} | {ok: false, status: number, message: string}>}
 */
async function speakSentence(
  sentence,
  {
    shown,
    env = process.env,
    now = Date.now,
    makeVoice = defaultVoice,
    timeoutMs = 20_000,
    on = isOnlineAiOn(),
  } = {}
) {
  const problem = (status, message) => ({ ok: false, status, message });
  const text = typeof sentence === "string" ? sentence.trim() : "";
  if (!text || text.length > LONGEST_SENTENCE)
    return problem(400, "This text cannot be spoken in one piece.");

  const { voice, online, ready } = voiceStatus(env);
  const name = NAMES[voice];
  if (!name) return problem(409, "This voice is made in the browser.");
  if (shown && (shown.voice !== voice || shown.online !== online))
    return problem(
      409,
      "Another voice was chosen in Settings. Turn voice off and on again to use it."
    );
  if (!ready)
    return problem(
      409,
      `${name} has no ${NEEDS[voice].endsWith("KEY") ? "key" : "address"} yet. Add it in the voice settings.`
    );
  if (online && !mayGoOnline(now()))
    return problem(
      429,
      `${name} already got ${ONLINE_SENTENCES_A_MINUTE} sentences in this minute. The written answer is in the chat.`
    );

  const refused = whyRefused("voice", { provider: voice }, { on, env });
  if (refused) return problem(409, refused);

  let timer;
  try {
    const audio = await Promise.race([
      makeVoice().ttsBuffer(text),
      new Promise((resolve) => (timer = setTimeout(resolve, timeoutMs, null))),
    ]);
    if (audio?.length)
      return { ok: true, audio, mime: getAudioFileInfo(audio).mime };
  } catch {
    // The error can hold the text or the key, so it is not passed on.
  } finally {
    clearTimeout(timer);
  }
  return problem(
    502,
    `${name} did not answer. The written answer is in the chat.`
  );
}

module.exports = { voiceRules, voiceStatus, speakSentence };
