/**
 * Compares what Atlas was set up with and what it runs with. A lost setting is
 * not visible until the next start, so the server checks at every start.
 */

/** The model that runs, by the provider that answers. */
function runningModel(env) {
  const setting = {
    ollama: "OLLAMA_MODEL_PREF",
    openai: "OPEN_MODEL_PREF",
    litellm: "LITE_LLM_MODEL_PREF",
  }[env.LLM_PROVIDER];
  return setting ? env[setting] || null : null;
}

const PROVIDERS = {
  "local-qwen": ["ollama"],
  "local-qwen-abliterated": ["ollama"],
  "openai-oauth": ["openai", "litellm"],
};

/**
 * @param {Object} params
 * @param {{modelMode: string, activeModel: string}|null} params.saved - null when nothing was ever saved
 * @param {NodeJS.ProcessEnv} params.env
 * @param {{namespace: string, size: number}[]} params.stored - the length of the stored vectors
 * @param {{name: string, provider: string}[]} params.blocked - online services that may not be used now
 * @param {number|null} params.embedderSize - the length that the embedder makes, null when not known
 * @returns {{id: string, text: string}[]}
 */
function findProblems({
  saved,
  env,
  stored = [],
  blocked = [],
  embedderSize = null,
}) {
  const problems = blocked.map(({ name, provider }) => ({
    id: "online-ai-off",
    text: `Your ${name} (${provider}) is online, and online AI is off. Atlas keeps the choice, but does not use it. Turn on online AI in Settings > Privacy and backup, or choose one on this computer.`,
  }));
  const provider = env.LLM_PROVIDER;
  const running = runningModel(env);
  if (!provider) {
    problems.push({
      id: "no-model",
      text: "No answer model is set. Choose a model under the message box.",
    });
  } else if (saved) {
    const expected = PROVIDERS[saved.modelMode] ?? [];
    if (!expected.includes(provider) || running !== saved.activeModel)
      problems.push({
        id: "other-model",
        text: `Atlas was set up with ${saved.activeModel}, but it answers with ${running || provider}. Choose the model under the message box.`,
      });
  }
  if (stored.length === 0) return problems;

  if (!env.EMBEDDING_ENGINE) {
    problems.push({
      id: "no-embedder",
      text: "The embedder is not set, so Atlas cannot search your sources correctly. Choose the model again under the message box.",
    });
  } else if (embedderSize) {
    const unfit = stored.filter(({ size }) => size !== embedderSize);
    if (unfit.length)
      problems.push({
        id: "other-embedder",
        text: `The embedder does not fit the sources saved in ${unfit.map(({ namespace }) => namespace).join(", ")}. Atlas cannot search them until the earlier embedder is set again.`,
      });
  }
  return problems;
}

const RESTORE = {
  ready:
    "The restore has not happened yet. Close Atlas completely and start it again. If you have just done that, restart the computer and start Atlas again.",
  asking:
    "The restore has not happened, because you prepared it more than a day ago. Settings > Privacy and backup asks whether you still want it.",
  failed:
    "The restore has not happened. Nothing was changed. Settings > Privacy and backup says why.",
};

/** A prepared restore that Atlas has not done, for example because it was not really closed. */
function restoreProblems() {
  const { readPlan } = require("./restoreSwitch");
  let state = null;
  try {
    state = readPlan()?.state;
  } catch {
    // The restore card says what is wrong.
  }
  return RESTORE[state] ? [{ id: "restore-waits", text: RESTORE[state] }] : [];
}

const sizes = new Map();
/** The length of the embedder's vectors. Asked once for every engine and model. */
async function embedderSizeOf(env, embed) {
  if (!env.EMBEDDING_ENGINE || env.EMBEDDING_ENGINE === "native") return null;
  const key = `${env.EMBEDDING_ENGINE}:${env.EMBEDDING_MODEL_PREF}`;
  if (!sizes.has(key)) {
    const size = (await embed("Atlas"))?.length;
    if (!size) return null;
    sizes.set(key, size);
  }
  return sizes.get(key);
}

/** The problems of this server now. */
async function checkSetup() {
  const fs = require("fs");
  const { getConfigPath, readAtlasConfig } = require("./config");
  const { isOnlineAiOn, onlineChoices } = require("./onlineAi");
  const {
    getVectorDbClass,
    getEmbeddingEngineSelection,
  } = require("../helpers");
  const saved = fs.existsSync(getConfigPath()) ? readAtlasConfig() : null;
  const stored = (await getVectorDbClass().vectorSizes?.()) ?? [];
  let embedderSize = null;
  if (stored.length)
    embedderSize = await embedderSizeOf(process.env, (text) =>
      getEmbeddingEngineSelection().embedTextInput(text)
    ).catch((error) => {
      console.error(
        "[Atlas] The embedder could not be checked:",
        error.message
      );
      return null;
    });
  return [
    ...restoreProblems(),
    ...findProblems({
      saved,
      env: process.env,
      stored,
      blocked: isOnlineAiOn() ? [] : onlineChoices(),
      embedderSize,
    }),
  ];
}

/** Runs after the server started. It never stops the start. */
async function warnAtStart() {
  try {
    for (const { text } of await checkSetup())
      console.warn(`\x1b[33m[Atlas setup]\x1b[0m ${text}`);
  } catch (error) {
    console.error("[Atlas] The setup could not be checked:", error.message);
  }
}

module.exports = { checkSetup, findProblems, warnAtStart };
