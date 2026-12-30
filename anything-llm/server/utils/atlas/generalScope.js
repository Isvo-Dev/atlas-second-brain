/**
 * The general chat may search all workspaces together. This is
 * the only place where a chat reads more than its own workspace, in one
 * direction: no workspace ever reads the general chat or another workspace.
 *
 * Nothing is searched unless the chat page asks for it with every question. The
 * API, the chat widget, tasks with tools and temporary chats never ask.
 *
 * An answer keeps the list of the workspaces it used. A later question gets an
 * earlier answer only when all of them are in its own scope, so narrowing the
 * scope or changing to an online model also holds for what was said before.
 * The same goes for pictures and the answers that came from them.
 */
const SCOPE_MIME = "application/x-atlas-scope";
const GENERAL_SLUG = "general-chat";
const { withAuthor } = require("./namedAuthors");
const { searchText } = require("./searchText");

const SEARCH_LIMIT = 0.5;
const MIN_PASSAGES = 6;

class ScopeError extends Error {}

const isScope = (attachment) => attachment?.mime === SCOPE_MIME;
const isGeneral = (workspace) => workspace?.slug === GENERAL_SLUG;

/** Takes the scope out of the files, which go to the model as they are. */
function splitScope(attachments) {
  const all = Array.isArray(attachments) ? attachments : [];
  return {
    rest: all.filter((attachment) => !isScope(attachment)),
    request: all.find(isScope)?.scope ?? null,
  };
}

// ---- where the model runs

const LOCAL_ADDRESS = {
  ollama: "OLLAMA_BASE_PATH",
  lmstudio: "LMSTUDIO_BASE_PATH",
  koboldcpp: "KOBOLD_CPP_BASE_PATH",
};
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

function isLoopback(address) {
  try {
    return LOOPBACK.has(new URL(address).hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** Ollama can pass a model on to its cloud. It then names the host. */
async function ollamaHost(address, model) {
  const response = await fetch(new URL("/api/show", address), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model }),
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`Ollama answered ${response.status}`);
  return (await response.json()).remote_host ?? null;
}

/**
 * The model that answers in this workspace. `local` is true only when Atlas knows
 * that it runs on this computer. Everything else counts as online.
 * @returns {Promise<{provider: string|null, model: string|null, local: boolean}>}
 */
async function modelPlace(
  workspace,
  { env = process.env, remoteHost = ollamaHost } = {}
) {
  const provider = workspace?.chatProvider || env.LLM_PROVIDER || null;
  const model =
    workspace?.chatModel ||
    (provider === "ollama" ? env.OLLAMA_MODEL_PREF : null) ||
    null;
  const address = env[LOCAL_ADDRESS[provider]];
  let local = Boolean(address) && isLoopback(address);
  if (local && provider === "ollama") {
    local =
      Boolean(model) &&
      !/[:-]cloud$/i.test(model) &&
      (await remoteHost(address, model).then(
        (host) => !host,
        () => false
      ));
  }
  return { provider, model, local };
}

// ---- what this question may read

/** The workspaces that a person may open, without the general chat. */
async function openWorkspaces(user) {
  const { Workspace } = require("../../models/workspace");
  const all = user
    ? await Workspace.whereWithUser(user)
    : await Workspace.where({});
  return all.filter((workspace) => !isGeneral(workspace));
}

/**
 * The workspaces for one question, or none. Rejects when the model is online and
 * the person did not agree to that provider in this chat.
 * @param {{workspaces: "all"|string[], online?: string|null}|null} request
 * @returns {Promise<{slug: string, name: string}[]>}
 */
async function planScope({ workspace, request, user = null }, deps = {}) {
  const { list = openWorkspaces, place = modelPlace } = deps;
  if (!isGeneral(workspace) || !request) return [];
  const { workspaces: wanted, online = null } = request;
  if (wanted !== "all" && !Array.isArray(wanted)) return [];
  const chosen = (await list(user))
    .filter(({ slug }) => wanted === "all" || wanted.includes(slug))
    .map(({ slug, name }) => ({ slug, name }));
  if (!chosen.length) return [];

  const { local, provider } = await place(workspace);
  if (!local && (!provider || online !== provider))
    throw new ScopeError(
      "This chat now uses an online model, so your workspaces were not searched and nothing was sent. Choose above the chat whether it may use them."
    );
  return chosen;
}

// ---- pictures: like sources, they go to an online model only after a yes in this chat

const PICTURE_NEEDS_YES =
  "This chat answers with an online model, so your picture was not sent. Say yes above the chat, or choose a model on this computer.";
const PICTURE_IN_TEMPORARY =
  "In a temporary chat, only a model on this computer reads pictures. Nothing was sent.";

/**
 * Whether pictures of this chat, also earlier ones, may go to the model that answers.
 * @param {{workspace: object, request?: {online?: string|null}|null}} chat
 */
async function picturesMayGo(
  { workspace, request = null },
  { place = modelPlace } = {}
) {
  if (!isGeneral(workspace)) return true;
  const { local, provider } = await place(workspace);
  return local || Boolean(provider && request?.online === provider);
}

/** True when this saved message holds a picture, or its answer came from one. */
function restsOnPicture(row) {
  const { hasPicture } = require("./pictures");
  const { chatHistoryAttachments } = require("../files");
  const response = parsed(row?.response);
  // A question without an answer never goes to a model again.
  if (!response.text) return false;
  return (
    Boolean(response.picture) || hasPicture(chatHistoryAttachments(response))
  );
}

/** The messages without those that rest on a picture, when pictures may not go to the model of this chat. */
async function withoutPictures(rows, chat, deps) {
  if (!isGeneral(chat.workspace) || !rows.some(restsOnPicture)) return rows;
  if (await picturesMayGo(chat, deps)) return rows;
  return rows.filter((row) => !restsOnPicture(row));
}

// ---- what earlier answers used

function parsed(response) {
  if (typeof response !== "string") return response ?? {};
  try {
    return JSON.parse(response) ?? {};
  } catch {
    return {};
  }
}

/** The workspaces behind a saved answer of the general chat. */
function usedBy(row) {
  const used = parsed(row?.response)?.scope?.used;
  return Array.isArray(used) ? used : [];
}

/** The messages that may be read by somebody with this scope. */
function withinScope(rows, slugs = []) {
  return rows.filter((row) =>
    usedBy(row).every((slug) => slugs.includes(slug))
  );
}

// ---- the screens that show sources without a chat

/**
 * The scope of the Map. Only the general chat may show all workspaces.
 * @returns {"workspace"|"all"}
 */
function mapScope(workspace, requested) {
  if (String(requested ?? "").toLowerCase() !== "all") return "workspace";
  if (!isGeneral(workspace))
    throw new ScopeError("The Map of a workspace shows only its own sources.");
  return "all";
}

/** Find patterns reads the one workspace that it was opened in. */
function assertOneWorkspace(slugs) {
  if (new Set(slugs).size > 1)
    throw new ScopeError("Find patterns reads only the workspace you are in.");
}

// ---- searching

/**
 * The best passages of all chosen workspaces and of the files of the general
 * chat itself, ranked together. Every workspace is searched with the same
 * embedder, so the scores can be compared.
 */
async function searchScope({ scope, workspace, input, connector, VectorDb }) {
  const queryVector = await connector.embedTextInput(searchText(input));
  const topN = Math.max(workspace?.topN ?? 0, MIN_PASSAGES);
  const found = [];
  const own = { slug: workspace.slug, name: "the files of this chat" };
  for (const place of [...scope, own]) {
    const { slug, name } = place;
    try {
      const sources = await VectorDb.searchWithVector({
        namespace: slug,
        input,
        queryVector,
        similarityThreshold: workspace?.similarityThreshold ?? SEARCH_LIMIT,
        topN,
      });
      for (const source of sources)
        found.push(
          place === own ? source : { ...source, workspace: { slug, name } }
        );
    } catch (error) {
      console.error(`[Atlas] ${slug} could not be searched:`, error.message);
      throw new ScopeError(
        `Atlas could not search ${name}, so nothing was sent. Try again, or choose other workspaces above the chat.`
      );
    }
  }
  found.sort((a, b) => b.score - a.score);
  // The passages of an author that the question names come on top of the others.
  const sources = [
    ...found.filter(({ named }) => !named).slice(0, topN),
    ...found.filter(({ named }) => named).slice(0, topN),
  ];
  return {
    sources,
    contextTexts: sources.map(({ text }) => text),
    message: null,
  };
}

/** A passage as the model gets it, with its author and the workspace it comes from. */
function labelled(source) {
  const text = withAuthor(source);
  return source.workspace?.name
    ? `From the workspace "${source.workspace.name}":\n${text}`
    : text;
}

/** What is saved with an answer: its scope, and the workspaces it really used. */
function scopeRecord({ scope, sources, history }) {
  const used = new Set(history.flatMap(usedBy));
  for (const { workspace } of sources)
    if (workspace?.slug) used.add(workspace.slug);
  return {
    scope: { workspaces: scope.map(({ slug }) => slug), used: [...used] },
  };
}

// ---- leaving the general chat

const plain = (text) =>
  String(text ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Shorter texts say too little to know where they come from. */
const MIN_MATCH = 24;

/**
 * The other workspaces whose content a note holds: by the sources that the
 * screen sends, and by the saved answers of the general chat, because a list
 * from the screen alone proves nothing.
 * @param {string} slug - the workspace that gets the note
 * @param {object[]} rows - messages of the general chat
 * @returns {string[]} slugs
 */
function otherWorkspacesIn({ slug, text, sources = [], rows = [] }) {
  const others = new Set();
  for (const source of Array.isArray(sources) ? sources : [])
    if (source?.workspace?.slug) others.add(source.workspace.slug);
  const note = plain(text);
  for (const row of rows) {
    const used = usedBy(row);
    if (!used.length) continue;
    const answer = plain(parsed(row.response).text);
    const [short, long] =
      answer.length < note.length ? [answer, note] : [note, answer];
    if (short.length >= MIN_MATCH && long.includes(short))
      used.forEach((other) => others.add(other));
  }
  others.delete(slug);
  return [...others];
}

module.exports = {
  GENERAL_SLUG,
  PICTURE_IN_TEMPORARY,
  PICTURE_NEEDS_YES,
  SCOPE_MIME,
  ScopeError,
  assertOneWorkspace,
  isGeneral,
  isScope,
  labelled,
  mapScope,
  modelPlace,
  openWorkspaces,
  otherWorkspacesIn,
  picturesMayGo,
  planScope,
  restsOnPicture,
  scopeRecord,
  searchScope,
  splitScope,
  withinScope,
  withoutPictures,
};
