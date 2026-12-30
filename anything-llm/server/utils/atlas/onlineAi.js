const os = require("os");

/**
 * Online AI is off until a person turns it on in Settings.
 * Every place that picks an answer model, a search model, a
 * picture maker, a voice or a transcriber asks here first. Anything that is
 * not known to run on this computer counts as online.
 */

const IN_ATLAS = true; // runs inside Atlas or as its own local program

/**
 * What can run on this computer. A name is the setting that holds the address
 * of the program, and the address decides. LiteLLM and Privatemode are left out
 * on purpose: they run here, but pass the text on to an online service.
 */
const LOCAL = {
  chat: {
    embedded_lemonade: IN_ATLAS,
    ollama: "OLLAMA_BASE_PATH",
    lmstudio: "LMSTUDIO_BASE_PATH",
    localai: "LOCAL_AI_BASE_PATH",
    koboldcpp: "KOBOLD_CPP_BASE_PATH",
    textgenwebui: "TEXT_GEN_WEB_UI_BASE_PATH",
    "generic-openai": "GENERIC_OPEN_AI_BASE_PATH",
    "nvidia-nim": "NVIDIA_NIM_LLM_BASE_PATH",
    foundry: "FOUNDRY_BASE_PATH",
    lemonade: "LEMONADE_LLM_BASE_PATH",
    omlx: "OMLX_LLM_BASE_PATH",
    llmman: "LLMMAN_BASE_PATH",
  },
  search: {
    native: IN_ATLAS,
    ollama: "EMBEDDING_BASE_PATH",
    lmstudio: "EMBEDDING_BASE_PATH",
    localai: "EMBEDDING_BASE_PATH",
    lemonade: "EMBEDDING_BASE_PATH",
    "generic-openai": "EMBEDDING_BASE_PATH",
  },
  pictures: {
    ollama: "IMAGE_GEN_OLLAMA_BASE_PATH",
    lemonade: "IMAGE_GEN_LEMONADE_BASE_PATH",
    localai: "IMAGE_GEN_LOCALAI_BASE_PATH",
    llmman: "IMAGE_GEN_LLMMAN_BASE_PATH",
  },
  voice: {
    kokoro: "TTS_KOKORO_ENDPOINT",
    "generic-openai": "TTS_OPEN_AI_COMPATIBLE_ENDPOINT",
  },
  dictation: {
    lemonade: "STT_LEMONADE_BASE_PATH",
    "generic-openai": "STT_OPEN_AI_COMPATIBLE_ENDPOINT",
  },
  transcription: {
    local: IN_ATLAS,
    "generic-openai": "WHISPER_GENERIC_OPEN_AI_BASE_URL",
  },
};

const NAMES = {
  chat: "answer model",
  search: "search model",
  pictures: "image model",
  voice: "voice",
  dictation: "speech to text service",
  transcription: "speech to text service",
};

const PLACES = { chat: "Settings > Models", other: "Settings > Advanced" };

/** This service may not be used now. The message is for the person. */
class OnlineAiOffError extends Error {
  constructor(message) {
    super(message);
    this.name = "OnlineAiOffError";
  }
}

/** True when the address is this computer. Other computers at home or work are not. */
function isThisComputer(address) {
  const text = String(address ?? "").trim();
  if (!text) return false;
  let host;
  try {
    host = new URL(text.includes("://") ? text : `http://${text}`).hostname;
  } catch {
    return false;
  }
  host = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (["localhost", "::1", "0.0.0.0", "host.docker.internal"].includes(host))
    return true;
  if (/^127\.\d+\.\d+\.\d+$/.test(host)) return true;
  return Object.values(os.networkInterfaces())
    .flat()
    .some((own) => own?.address.toLowerCase() === host);
}

/** Ollama passes models with such a name on to its online service. */
const isCloudModel = (model) => /[-:]cloud$/i.test(String(model ?? "").trim());

/**
 * Whether the text for this service leaves the computer.
 * @param {keyof LOCAL} kind
 * @param {{provider: string, model?: string|null, address?: string|null}} choice -
 *   `address` replaces the saved one, for a service that is only being set up.
 */
function isOnline(kind, { provider, model = null, address = null }, env) {
  const known = LOCAL[kind];
  const place = Object.hasOwn(known, provider) ? known[provider] : null;
  if (place === IN_ATLAS) return false;
  if (!place || isCloudModel(model)) return true;
  return !isThisComputer(address || env[place]);
}

/** The person's choice. Read each time, so turning it off works at once. */
function isOnlineAiOn() {
  try {
    return require("./config").readAtlasConfig().onlineAi === true;
  } catch {
    return false;
  }
}

/** The sentence for the person when this service may not be used, or null. */
function whyRefused(kind, choice, { on, env = process.env } = {}) {
  // Upstream takes OpenAI when nothing is chosen, for example with a damaged
  // settings file. Atlas never picks an online service by itself.
  if (!choice.provider)
    return `No ${NAMES[kind]} is chosen, so Atlas sent nothing. Choose one in ${PLACES[kind] ?? PLACES.other}.`;
  if (!isOnline(kind, choice, env)) return null;
  if (on ?? isOnlineAiOn()) return null;
  return `Online AI is off, so Atlas sent nothing. Your ${NAMES[kind]} (${choice.provider}) does not run on this computer. Turn on online AI in Settings > Privacy and backup, or choose one on this computer.`;
}

/** Stops with a plain sentence when this service may not be used. */
function assertAiAllowed(kind, choice) {
  const reason = whyRefused(kind, choice);
  if (reason) throw new OnlineAiOffError(reason);
}

/** What a client does with text or sound, by the kind of service. */
const USES = {
  // The last one is LangChain's, which sums up a long text in many steps.
  chat: ["getChatCompletion", "streamGetChatCompletion", "_generate"],
  search: ["embedTextInput", "embedChunks"],
  pictures: ["generateImage", "editImage"],
  voice: ["ttsBuffer", "ttsStream"],
  dictation: ["transcribe"],
};

/**
 * Online AI can be turned off while a client works, for example on the parts of
 * a large source. So an online client asks again at each use, and the program
 * of the service inside it before each request, also when it tries again.
 */
function askAgain(kind, choice, client) {
  for (const use of USES[kind]) {
    const run = client?.[use];
    if (typeof run !== "function") continue;
    client[use] =
      run.constructor.name === "AsyncFunction"
        ? async (...args) => {
            assertAiAllowed(kind, choice);
            return run.apply(client, args);
          }
        : (...args) => {
            assertAiAllowed(kind, choice);
            return run.apply(client, args);
          };
  }
  for (const program of Object.values(client ?? {})) {
    if (typeof program?.fetch !== "function") continue;
    const send = program.fetch;
    program.fetch = async (...args) => {
      const reason = whyRefused(kind, choice);
      if (!reason) return send.apply(undefined, args);
      // These programs try again after an error, but not after this answer.
      if ("maxRetries" in program)
        return Response.json({ error: { message: reason } }, { status: 403 });
      throw new OnlineAiOffError(reason);
    };
  }
}

/**
 * Builds the client of a service only when it may be used. The model is checked
 * again afterwards, because the client can take it from the settings.
 */
function buildAllowed(kind, choice, build) {
  assertAiAllowed(kind, choice);
  const client = build();
  // The address of now stays with the client, also when another one is saved.
  const address = choice.address || process.env[LOCAL[kind][choice.provider]];
  const made = { ...choice, address, model: client?.model ?? choice.model };
  assertAiAllowed(kind, made);
  if (isOnline(kind, made, process.env)) askAgain(kind, made, client);
  return client;
}

/** The names in getCustomModels carry the kind of service at the end. */
const LIST_KINDS = {
  imggen: "pictures",
  embedder: "search",
  tts: "voice",
  stt: "dictation",
};

/** Asking a service for its models sends the key, so that is refused too. */
function whyListRefused(name, address) {
  const [, provider, suffix] =
    /^(.*?)(?:-(imggen|embedder|tts|stt|all))?$/.exec(name);
  return whyRefused(LIST_KINDS[suffix] ?? "chat", { provider, address });
}

/** The parts of Atlas that are set to an online service now. */
function onlineChoices(env = process.env) {
  return [
    ["chat", env.LLM_PROVIDER],
    ["search", env.EMBEDDING_ENGINE],
  ]
    .filter(([, provider]) => provider && provider !== "anythingllm-router")
    .map(([kind, provider]) => ({
      kind,
      provider,
      name: NAMES[kind],
      model:
        provider === "ollama"
          ? env[kind === "chat" ? "OLLAMA_MODEL_PREF" : "EMBEDDING_MODEL_PREF"]
          : null,
    }))
    .filter(({ kind, ...choice }) => isOnline(kind, choice, env));
}

module.exports = {
  LOCAL,
  OnlineAiOffError,
  assertAiAllowed,
  buildAllowed,
  isOnlineAiOn,
  isOnline,
  isThisComputer,
  onlineChoices,
  whyListRefused,
  whyRefused,
};
