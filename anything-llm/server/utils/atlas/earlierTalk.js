const fs = require("fs");
const path = require("path");
const { OnlineAiOffError, isOnline } = require("./onlineAi");

/**
 * A question goes to the model together with the earlier questions and answers
 * of its chat. When a model on this computer gave such an answer, an online
 * model gets nothing from that chat until the person said yes in it. It does
 * not matter where the online model was chosen. The yes is kept for each chat,
 * person and service, in a file. Without the file, Atlas asks again.
 */
const LOCAL_CLASSES = new Set([
  "EmbeddedLemonadeLLM",
  "FoundryLLM",
  "GenericOpenAiLLM",
  "KoboldCPPLLM",
  "LemonadeLLM",
  "LlmmanLLM",
  "LMStudioLLM",
  "LocalAiLLM",
  "NvidiaNimLLM",
  "OllamaAILLM",
  "OMLXLLM",
  "TextGenWebUILLM",
]);
const ROUTER = "anythingllm-router";

const NEEDS_YES =
  "Nothing was sent. Earlier answers in this chat came from a model on this computer, and an online model would get them too. Press the model button and choose: continue in this chat, or start a new one.";

const parsed = (response) => {
  if (typeof response !== "string") return response ?? {};
  try {
    return JSON.parse(response) ?? {};
  } catch {
    return {};
  }
};

/** Whether this saved answer has to stay here. One of an unknown model counts as well. */
function isLocalAnswer(row) {
  const { text, metrics } = parsed(row?.response);
  // A question without an answer never goes to a model again.
  if (!text) return false;
  const { provider, model } = metrics ?? {};
  if (!provider) return true;
  if (/[-:]cloud$/i.test(model ?? "")) return false;
  if (/LLM$/.test(provider)) return LOCAL_CLASSES.has(provider);
  return !isOnline("chat", { provider, model }, process.env);
}

// ---- the yes of a person

const file = () =>
  path.join(
    process.env.STORAGE_DIR || path.resolve(__dirname, "../../storage"),
    "atlas-online-chats.json"
  );
function readYes() {
  try {
    return JSON.parse(fs.readFileSync(file(), "utf8")) ?? {};
  } catch {
    return {};
  }
}
const keyOf = ({ workspace, thread, user }) =>
  [workspace.id, thread?.id ?? "main", user?.id ?? "-"].join("/");
const saidYes = (chat, provider) => {
  const yes = readYes()[keyOf(chat)];
  // The router picks the service itself, so a yes to it holds for its choice.
  return Array.isArray(yes) && (yes.includes(provider) || yes.includes(ROUTER));
};

// ---- the online services that would answer

const withModel = (provider, model) => ({
  provider,
  model:
    model || (provider === "ollama" ? process.env.OLLAMA_MODEL_PREF : null),
});
const answers = ({ chatProvider, chatModel }) =>
  withModel(chatProvider || process.env.LLM_PROVIDER, chatModel);

/** Tasks with tools can have a model of their own. */
function onlineProviders(workspace) {
  const choices = [
    answers(workspace),
    withModel(workspace.agentProvider, workspace.agentModel),
  ].filter(
    (choice) => choice.provider && isOnline("chat", choice, process.env)
  );
  return [...new Set(choices.map(({ provider }) => provider))];
}

async function hasLocalAnswer({ workspace, thread, user }) {
  const { WorkspaceChats } = require("../../models/workspaceChats");
  const rows = await WorkspaceChats.where({
    workspaceId: workspace.id,
    user_id: user?.id || null,
    thread_id: thread?.id || null,
    api_session_id: null,
    include: true,
  });
  return rows.some(isLocalAnswer);
}

/**
 * The services that still need a yes in this chat.
 * @param {{workspace: object, thread?: {id: number}|null, user?: {id: number}|null}} chat
 * @param {string[]} [providers] - without it, those that would answer now
 */
async function waitingFor(chat, providers = onlineProviders(chat.workspace)) {
  const waiting = providers.filter((provider) => !saidYes(chat, provider));
  return waiting.length && (await hasLocalAnswer(chat)) ? waiting : [];
}

/** Keeps the yes of the person in this chat. */
function sayYes(chat, providers = onlineProviders(chat.workspace)) {
  const all = readYes();
  const key = keyOf(chat);
  all[key] = [...new Set([...(all[key] ?? []), ...providers])];
  const target = file();
  const draft = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(draft, JSON.stringify(all));
  fs.renameSync(draft, target);
}

/** Stops before anything of this chat goes to an online model without a yes. */
async function assertTalkMayGo(chat, choice = answers(chat.workspace)) {
  if (!choice.provider || !isOnline("chat", choice, process.env)) return;
  if ((await waitingFor(chat, [choice.provider])).length)
    throw new OnlineAiOffError(NEEDS_YES);
}

/** Saved messages for a job that reads many chats: those that may go to this model. */
function withoutLocalTalk(rows, choice) {
  if (!isOnline("chat", choice, process.env)) return rows;
  return rows.filter(
    (row) =>
      !isLocalAnswer(row) ||
      saidYes(
        {
          workspace: { id: row.workspaceId },
          thread: row.thread_id ? { id: row.thread_id } : null,
          user: row.user_id ? { id: row.user_id } : null,
        },
        choice.provider
      )
  );
}

module.exports = {
  NEEDS_YES,
  assertTalkMayGo,
  isLocalAnswer,
  sayYes,
  waitingFor,
  withoutLocalTalk,
};
