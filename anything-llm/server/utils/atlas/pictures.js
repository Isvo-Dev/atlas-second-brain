/**
 * A question about a picture. A person attached the picture
 * on purpose, so it is answered in every workspace, also in one that answers only
 * from its sources and has none for this question.
 *
 * Only a picture of this question counts for that. Pictures from earlier in the
 * same chat are sent again as part of the chat, as before. Those of another chat
 * or workspace are never looked up here. Whenever a picture goes along, the page
 * says so under the answer.
 *
 * When the chosen model reads only text, the chat page can offer a model on this
 * computer that reads pictures. Nothing changes over by itself: the page has to
 * name that model with the question, and it answers this one question.
 */
const { NoAnswerError, textOnlyMessage } = require("./modelStart");
const { isOnline } = require("./onlineAi");

const READER_MIME = "application/x-atlas-picture-model";
const GONE =
  "The model for pictures is not on this computer any more, so nothing was sent. Ask again to see what is possible now.";

class PictureError extends Error {
  /** @param {string|null} pictureModel - the model that the page may offer */
  constructor(message, pictureModel = null) {
    super(message);
    this.name = "PictureError";
    this.pictureModel = pictureModel;
  }
}

const isReader = (attachment) => attachment?.mime === READER_MIME;

/** Takes the model that was picked for this question out of the files. */
function splitReader(attachments) {
  const all = Array.isArray(attachments) ? attachments : [];
  const marked = all.find(isReader);
  return {
    rest: all.filter((attachment) => !isReader(attachment)),
    reader: marked ? String(marked.model ?? "") : null,
  };
}

const isPicture = (attachment) =>
  /^data:image\//i.test(attachment?.contentString ?? "");
const hasPicture = (attachments = []) => attachments.some(isPicture);

// ---- which model reads pictures

async function askOllama(path, body = null) {
  const token = process.env.OLLAMA_AUTH_TOKEN;
  const response = await fetch(new URL(path, process.env.OLLAMA_BASE_PATH), {
    method: body ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`Ollama answered ${response.status}`);
  return response.json();
}

const runsHere = (provider, model) =>
  provider === "ollama" && !isOnline("chat", { provider, model }, process.env);

/**
 * Whether a model of the Ollama on this computer reads pictures.
 * @returns {Promise<boolean|null>} null when Atlas cannot tell
 */
async function readsPictures(provider, model) {
  if (!model || !runsHere(provider, model)) return null;
  try {
    const { capabilities, remote_host } = await askOllama("/api/show", {
      model,
    });
    if (remote_host || !Array.isArray(capabilities)) return null;
    return capabilities.includes("vision");
  } catch {
    return null;
  }
}

/** Whether Ollama is there at all. */
const answers = () =>
  askOllama("/api/tags").then(
    () => true,
    () => false
  );

/** The installed model that Atlas offers for pictures, or null. */
async function installedReader() {
  if (!runsHere("ollama", null)) return null;
  const { DEFAULT_VISION_MODEL } = require("./models");
  try {
    const { models = [] } = await askOllama("/api/tags");
    const names = models
      .toSorted((a, b) => (a.size ?? 0) - (b.size ?? 0))
      .map(({ name }) => name)
      .toSorted(
        (a, b) => (b === DEFAULT_VISION_MODEL) - (a === DEFAULT_VISION_MODEL)
      );
    for (const name of names)
      if (await readsPictures("ollama", name)) return name;
  } catch (error) {
    console.error("[Atlas] The models could not be listed:", error.message);
  }
  return null;
}

/**
 * The workspace with the picked model, for this question only. It is never saved.
 * Rejects when that model does not run on this computer or reads only text.
 */
async function withReader(workspace, model) {
  const reads = await readsPictures("ollama", model);
  if (reads === null && runsHere("ollama", model) && !(await answers()))
    throw new PictureError(new NoAnswerError().message);
  if (!reads) throw new PictureError(GONE);
  return { ...workspace, chatProvider: "ollama", chatModel: model };
}

/** The workspace with the model that answers: a task with tools can have its own. */
function modelFor(workspace, message) {
  const {
    WorkspaceAgentInvocation,
  } = require("../../models/workspaceAgentInvocation");
  if (!WorkspaceAgentInvocation.parseAgents(message).length)
    return workspace ?? {};
  return {
    ...workspace,
    chatProvider: workspace?.agentProvider || workspace?.chatProvider,
    chatModel: workspace?.agentModel || workspace?.chatModel,
  };
}

/**
 * Stops before anything is sent when the chosen model is known to read only text.
 * What Atlas cannot tell, such as an online model, is left to that model.
 * @param {{message?: string, earlier?: boolean}} options - the question, because a task
 *   with tools can have its own model, and whether the picture is from earlier in the chat
 */
async function assertReadsPictures(
  workspace,
  { message = "", earlier = false } = {}
) {
  const { chatProvider, chatModel } = modelFor(workspace, message);
  const provider = chatProvider || process.env.LLM_PROVIDER;
  const model = chatModel || process.env.OLLAMA_MODEL_PREF;
  if ((await readsPictures(provider, model)) !== false) return;
  throw new PictureError(textOnlyMessage({ earlier }), await installedReader());
}

/**
 * The question as the model gets it when a workspace answers only from its sources
 * and has none for it. It is not saved like this.
 */
const questionAboutPicture = (question) =>
  `${question}\n\n(Answer only with what can be seen in the picture attached to this question. If the picture does not show it, say that the picture does not show it. Do not add general knowledge.)`;

/**
 * What the page says under the answer about the picture that went along, or null.
 * "only": it rests on the picture alone. "sources": sources were found too. "chat":
 * earlier answers in this chat came from sources. "earlier": the picture is one from
 * earlier in the chat. PAST: no picture went along, but an earlier answer from one
 * did. The page does not show that; the rule for online models needs it.
 */
const PAST = "past";
function pictureUse({ asked, earlier, sources, sourcesBefore, past }) {
  if (!asked) return earlier ? "earlier" : past ? PAST : null;
  if (sources) return "sources";
  return sourcesBefore ? "chat" : "only";
}

/** The model has a picture and texts, so it has to say which one it used. Not saved. */
const sayWhich = (question, use) =>
  `${question}

(${use === "earlier" ? "A picture from earlier in this chat goes along" : "A picture goes along with this question"}, and so does text from sources. Say in your answer whether it comes from the picture or from a source, and from which source.)`;

module.exports = {
  PAST,
  PictureError,
  READER_MIME,
  assertReadsPictures,
  hasPicture,
  installedReader,
  modelFor,
  pictureUse,
  questionAboutPicture,
  sayWhich,
  splitReader,
  withReader,
};
