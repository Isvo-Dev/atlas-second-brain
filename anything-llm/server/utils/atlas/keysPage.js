const fs = require("fs");
const path = require("path");
const { keyStore } = require("./keyStore");
const { isOnlineAiOn } = require("./onlineAi");

const SETTINGS_FILE = path.resolve(__dirname, "../../.env");

/**
 * The page "Keys and logins". A key goes in and never comes out: the page
 * learns only whether one is saved. Saving one switches nothing on. Each use of
 * it has its own switch, and those need online AI.
 */
const SERVICES = {
  openai: {
    env: "OPEN_AI_KEY",
    field: "OpenAiKey",
    starts: "sk-",
    // Older fields that asked for the same key again.
    also: ["IMAGE_GEN_OPENAI_KEY", "TTS_OPEN_AI_KEY"],
  },
  anthropic: {
    env: "ANTHROPIC_API_KEY",
    field: "AnthropicApiKey",
    starts: "sk-ant-",
  },
  // Its keys come in more than one form, so none is refused for its first letters.
  gemini: { env: "GEMINI_API_KEY", field: "GeminiLLMApiKey" },
  tavily: { env: "AGENT_TAVILY_API_KEY", field: "AgentTavilyApiKey" },
};

/** What a key can be used for. `local` is what Atlas uses when nothing else was chosen before. */
const USES = {
  "openai-answers": use("openai", "LLM_PROVIDER", "openai", "ollama"),
  "openai-pictures": use("openai", "IMAGE_GEN_PROVIDER", "openai", ""),
  "openai-recordings": use("openai", "WHISPER_PROVIDER", "openai", "local"),
  "openai-dictation": use("openai", "STT_PROVIDER", "openai", "native"),
  "openai-reading": use("openai", "TTS_PROVIDER", "openai", "native"),
  "anthropic-answers": use("anthropic", "LLM_PROVIDER", "anthropic", "ollama"),
  "gemini-answers": use("gemini", "LLM_PROVIDER", "gemini", "ollama"),
};
function use(service, env, provider, local) {
  return { service, env, provider, local };
}

const own = (table, name) => (Object.hasOwn(table, name) ? table[name] : null);
const sentence = (message) =>
  Object.assign(new Error(message), { status: 400 });

const isOn = ({ env, provider }) => process.env[env] === provider;
const usesOf = (service) =>
  Object.entries(USES)
    .filter(([, item]) => item.service === service && isOn(item))
    .map(([id]) => id);

/** What the page may know. No key, and no part of one. */
function keysStatus() {
  const services = {};
  for (const [id, { env, also = [] }] of Object.entries(SERVICES)) {
    const names = [env, ...also].filter((name) => process.env[name]);
    services[id] = {
      saved: Boolean(process.env[env]),
      locked: names.every((name) => keyStore.isLocked(name, process.env[name])),
    };
  }
  return {
    store: keyStore.state(),
    readable: hasReadable(),
    onlineAi: isOnlineAiOn(),
    services,
    uses: Object.fromEntries(
      Object.entries(USES).map(([id, item]) => [id, isOn(item)])
    ),
  };
}

function hasReadable() {
  try {
    return keyStore.hasReadable(fs.readFileSync(SETTINGS_FILE, "utf8"));
  } catch {
    return false;
  }
}

function save() {
  if (process.env.NODE_ENV === "production")
    require("../helpers/updateENV").dumpENV();
}

/** @returns {Promise<object>} the new status, never the key */
async function saveKey(id, typed) {
  const service = own(SERVICES, id);
  if (!service) throw sentence("Atlas does not know this service.");
  const key =
    typeof typed === "string" ? require("./models").cleanKey(typed) : "";
  if (!key) throw sentence("Paste the key first.");
  if (key.length > 500 || !/^[\x21-\x7e]+$/.test(key) || /["'`#]/.test(key))
    throw sentence("This does not look like a complete key. Copy it again.");
  if (service.starts && !key.startsWith(service.starts))
    throw sentence(`This key has to start with "${service.starts}".`);
  try {
    keyStore.assertReady();
  } catch (error) {
    throw sentence(error.message);
  }
  const names = [service.env, ...(service.also ?? [])];
  const old = names.map((name) => process.env[name] || "");
  // The older fields would go on with the key that this one replaces.
  for (const name of service.also ?? []) process.env[name] = "";
  const { updateENV } = require("../helpers/updateENV");
  const { error } = await updateENV({ [service.field]: key });
  if (!error && keyStore.isLocked(service.env, key)) return keysStatus();
  names.forEach((name, i) => (process.env[name] = old[i]));
  save();
  throw sentence(
    error
      ? "Atlas did not accept this key. Copy it again."
      : "Atlas could not lock this key, so it did not save it."
  );
}

function removeKey(id) {
  const service = own(SERVICES, id);
  if (!service) throw sentence("Atlas does not know this service.");
  if (usesOf(id).length)
    throw sentence("Atlas still uses this key. Turn off its switches first.");
  for (const name of [service.env, ...(service.also ?? [])])
    process.env[name] = "";
  save();
  return keysStatus();
}

// What was chosen before, so that turning a use off brings it back.
function before() {
  return Object.fromEntries(
    new URLSearchParams(process.env.ATLAS_BEFORE_ONLINE || "")
  );
}
function remember(name, value) {
  const all = { ...before() };
  if (value) all[name] = value;
  else delete all[name];
  process.env.ATLAS_BEFORE_ONLINE = new URLSearchParams(all).toString();
}

async function setUse(id, on) {
  const item = own(USES, id);
  if (!item || typeof on !== "boolean")
    throw sentence("Atlas does not know this switch.");
  if (on === isOn(item)) return keysStatus();
  const { env, provider, service, local } = item;
  const now = process.env[env] || "";
  if (on) {
    if (!process.env[SERVICES[service].env])
      throw sentence("Save the key first.");
    if (!isOnlineAiOn()) throw sentence("Online AI is off, so this stays off.");
    // From one online service to the other, the choice on this computer stays remembered.
    if (!Object.values(USES).some((use) => use.env === env && isOn(use)))
      remember(env, now);
  }
  const next = on ? provider : before()[env] || local;
  // Each maker of pictures has its own models, but they share one setting.
  if (env === "IMAGE_GEN_PROVIDER") {
    const model = process.env.IMAGE_GEN_MODEL_PREF || "";
    process.env.IMAGE_GEN_MODEL_PREF = on
      ? ""
      : before().IMAGE_GEN_MODEL_PREF || "";
    remember("IMAGE_GEN_MODEL_PREF", on ? model : "");
  }
  if (!on) remember(env, "");
  if (env === "LLM_PROVIDER") {
    // Starts or stops the program on this computer that belongs to the choice.
    const { updateENV } = require("../helpers/updateENV");
    const { error } = await updateENV({ LLMProvider: next });
    if (error) throw sentence("Atlas could not change the answer model.");
    if (!on && next === "ollama") {
      await require("./models").backToLocalModel();
      save();
    }
  } else {
    process.env[env] = next;
    save();
  }
  return keysStatus();
}

function lockReadable() {
  try {
    keyStore.lockReadable();
  } catch (error) {
    throw sentence(error.message);
  }
  save();
  if (hasReadable())
    throw sentence("Atlas could not lock all keys. Some are still readable.");
  return keysStatus();
}

function startAgain() {
  keyStore.startAgain();
  return keysStatus();
}

module.exports = {
  SERVICES,
  USES,
  keysStatus,
  saveKey,
  removeKey,
  setUse,
  lockReadable,
  startAgain,
};
