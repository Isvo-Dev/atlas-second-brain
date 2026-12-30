/**
 * "Ask about this": one source of the open workspace, attached to one question.
 * The screen only names the source. It is looked up here again, in the workspace
 * of the chat, so a source of another workspace never reaches a model.
 */
const SOURCE_MIME = "application/x-atlas-source";
/** The most of the model's window that the source may take. */
const SOURCE_SHARE = 0.6;
/** Room for the answer: a share of the window, and never less than this. */
const REPLY_SHARE = 0.15;
const MIN_REPLY = 900;
/** Below this the source is not worth sending. */
const MIN_BUDGET = 200;
/** What the model's prompt adds around every text or message. */
const WRAPPER = 20;
const MAX_PASSAGES = 40;

const NOT_HERE =
  "The attached source is not in this workspace, so nothing was sent.";
const NO_TEXT =
  "Atlas has no text of this source to read, so it cannot be attached.";
const NO_ROOM =
  "Your message is too long to be read together with the attached source. Shorten it, or remove the source.";

class AskedSourceError extends Error {}

const isSource = (attachment) => attachment?.mime === SOURCE_MIME;

/** Takes the attached source out of the files, which go to the model as they are. */
function splitAttachments(attachments) {
  const all = Array.isArray(attachments) ? attachments : [];
  const marked = all.find(isSource);
  return {
    files: all.filter((attachment) => !isSource(attachment)),
    request: marked ? marked.source ?? {} : null,
  };
}

/** The saved source as the screen sent it, to show it in the chat history. */
function savedAttachment(askedSource) {
  if (!askedSource?.docId) return [];
  return [{ name: askedSource.title, mime: SOURCE_MIME, source: askedSource }];
}

const isName = (value) => typeof value === "string" && value.length > 0;

/**
 * The source, from the given workspace only. Rejects when it is not there.
 * @param {{id: number, slug: string}} workspace - the workspace of the chat
 * @param {{workspace: string, docId?: string, filename?: string}} request
 */
async function findSource(workspace, request, deps = realDeps()) {
  if (!workspace?.id || request?.workspace !== workspace.slug)
    throw new AskedSourceError(NOT_HERE);
  const inWorkspace = (clause) =>
    deps.getDocument({ ...clause, workspaceId: workspace.id });

  let row = isName(request.docId)
    ? await inWorkspace({ docId: request.docId })
    : null;
  if (!row && isName(request.filename)) {
    const listed = (await deps.listSources(workspace)).filter(
      (source) => source.docpath
    );
    const { filename } = request;
    const match =
      listed.find((source) => source.filename === filename) ??
      listed.find((source) => source.originalFilename === filename);
    if (match) row = await inWorkspace({ docpath: match.docpath });
  }
  if (!row) throw new AskedSourceError(NOT_HERE);

  const data = await deps.readDocument(row.docpath);
  if (!data?.pageContent?.trim()) throw new AskedSourceError(NO_TEXT);
  return { docId: row.docId, title: data.title || row.filename, data };
}

function realDeps() {
  const { Document } = require("../../models/documents");
  const { fileData } = require("../files");
  const { getWorkspaceDocumentsMeta } = require("./documents");
  return {
    getDocument: (clause) => Document.get(clause),
    listSources: getWorkspaceDocumentsMeta,
    readDocument: fileData,
  };
}

const TRANSCRIPT = /^## Transcript$/m;

/** The text of an episode without the notes that Atlas wrote above it: a mistake in them must not become an answer. */
const whatWasSaid = (text) => text.slice(TRANSCRIPT.exec(text)?.index ?? 0);

/** The found passages without those notes. */
function withoutNotes(passages, saved) {
  const start = TRANSCRIPT.exec(saved)?.index;
  if (start === undefined) return passages;
  const said = saved.slice(start);
  return passages.flatMap((passage) => {
    const at = passage.text.search(TRANSCRIPT);
    if (at >= 0) return { ...passage, text: passage.text.slice(at) };
    const words = passage.text.replace(
      /^\s*<document_metadata>[\s\S]*?<\/document_metadata>\s*/,
      ""
    );
    return said.includes(words.trim()) ? passage : [];
  });
}

const sourceBudget = (window) => Math.floor(window * SOURCE_SHARE);

/**
 * A title for a sentence to the model. Titles come from files and web pages: on
 * one short line and without marks, it cannot pass for a part of the question.
 */
function plainTitle(title) {
  const line = String(title ?? "")
    .replace(/[\p{C}\p{Z}\s]+/gu, " ")
    .replace(/["“”„<>]/g, "'")
    .trim();
  return line.length > 150 ? `${line.slice(0, 149)}…` : line;
}

function introduction(title, part) {
  return `The user attached the source "${plainTitle(title)}" to this question. Answer from it first.${
    part ? " It is too long to read in full: these are its best passages." : ""
  }\n\n`;
}

/**
 * What an attached source means for the answer. Beside the question a small
 * model keeps to it; in the long text before it, it often did not.
 */
function ruleAbout(title) {
  return `(I attached the source "${plainTitle(title)}". Answer with what this source says. If another source says something different, still give the answer of the attached source, then name the other source and what it says. Do not decide which one is right.)`;
}

/** For a talk with one source: nothing else is given to the model, and it may not fill gaps itself. */
const ruleOnly = (title) =>
  `(Answer only with what the source "${plainTitle(title)}" says. When it does not say it, answer that this source does not say it.)`;

/** The question as the model gets it. It is not saved like this. */
const questionAbout = (title, question, only = false) =>
  `${question}\n\n${only ? ruleOnly(title) : ruleAbout(title)}`;

/** Keeps texts in their order while they fit. A text that is too long is left out. */
function takeWhatFits(texts, room, count, textOf = (text) => text) {
  const kept = [];
  let left = room;
  for (const item of texts) {
    const size = count(textOf(item)) + WRAPPER;
    if (size > left) continue;
    kept.push(item);
    left -= size;
  }
  return { kept, left };
}

/**
 * The text for the model: the whole source, or its best passages when it is too
 * long, or its beginning when no passages can be read.
 * @param {(limit: number) => Promise<{text: string}[]>} params.findPassages - of this source, best first
 * @param {(text: string, tokens: number) => string} params.cut - the first tokens of a text
 * @returns {Promise<{text: string, sources: object[], part: boolean}>}
 */
async function readSource({ source, budget, count, cut, findPassages }) {
  const { pageContent: saved, ...metadata } = source.data;
  const pageContent = whatWasSaid(saved);
  const whole = introduction(source.title, false) + pageContent;
  const citation = {
    ...metadata,
    docId: source.docId,
    text:
      pageContent.length > 1_000
        ? `${pageContent.slice(0, 1_000)}...continued on in source document...`
        : pageContent,
  };
  if (count(whole) <= budget)
    return { text: whole, sources: [citation], part: false };

  const intro = introduction(source.title, true);
  const room = budget - count(intro);
  const { kept } = takeWhatFits(
    withoutNotes(await findPassages(MAX_PASSAGES), saved),
    room,
    count,
    (passage) => passage.text
  );
  if (kept.length)
    return {
      text: intro + kept.map((passage) => passage.text).join("\n\n"),
      sources: kept,
      part: true,
    };
  return {
    text: intro + cut(pageContent, room),
    sources: [citation],
    part: true,
  };
}

/**
 * Tokens left for the source, the other context and the history. Rejects when a
 * long question leaves no room for the source.
 */
function roomFor({ window, systemPrompt, question, count }) {
  const reply = Math.max(MIN_REPLY, Math.ceil(window * REPLY_SHARE));
  const room =
    window - reply - count(systemPrompt) - count(question) - 2 * WRAPPER;
  if (room < MIN_BUDGET) throw new AskedSourceError(NO_ROOM);
  return room;
}

/**
 * What else fits beside the source. Without this the prompt could be too long,
 * and then the source itself would be cut in the middle.
 * @param {{text: string, source: object|null}[]} params.others - best first
 * @param {object[]} params.history - oldest first
 */
function fitBeside({ others, history, room, count, historyText }) {
  const context = takeWhatFits(
    others,
    Math.floor(room / 2),
    count,
    (item) => item.text
  );
  let left = room - (Math.floor(room / 2) - context.left);
  const recent = [];
  for (const record of [...history].reverse()) {
    const size = count(historyText(record)) + 2 * WRAPPER;
    if (size > left) break;
    recent.unshift(record);
    left -= size;
  }
  return { others: context.kept, history: recent };
}

function tokenTools(connector) {
  const { TokenManager } = require("../helpers/tiktoken");
  const tokens = new TokenManager(connector.model);
  return {
    count: (text) => tokens.countFromString(text),
    cut: (text, size) =>
      tokens.bytesFromTokens(tokens.tokensFromString(text).slice(0, size)),
  };
}

async function windowOf(connector) {
  await connector.assertModelContextLimits?.();
  return connector.promptWindowLimit();
}

/** Whether an earlier answer came from this source alone. Any other answer may hold what another source says. */
function restsOn({ response }, { docId }) {
  try {
    const { askedSource } =
      typeof response === "string" ? JSON.parse(response) : response;
    return askedSource?.only === true && askedSource.docId === docId;
  } catch {
    return false;
  }
}

/** The best passages of this one source, whatever their score: the user chose it. */
function passagesOf({ workspace, source, searchInput, connector }) {
  return async (limit) => {
    const { getVectorDbClass } = require("../helpers");
    const VectorDb = getVectorDbClass();
    if (!VectorDb.passagesOfDocument) return [];
    return await VectorDb.passagesOfDocument({
      namespace: workspace.slug,
      docId: source.docId,
      queryVector: await connector.embedTextInput(searchInput),
      limit,
    });
  };
}

/**
 * The whole context of a normal chat with an attached source: the source first,
 * then what the search and the history still have room for.
 * @param {boolean} [params.only] - for a talk with this source alone: no other text reaches the model
 */
async function contextWithSource({
  only = false,
  workspace,
  source,
  question,
  searchInput,
  systemPrompt,
  connector,
  others,
  history,
}) {
  const { convertToPromptHistory } = require("../helpers/chat/responses");
  if (only) history = history.filter((record) => restsOn(record, source));
  const { count, cut } = tokenTools(connector);
  const window = await windowOf(connector);
  const userPrompt = questionAbout(source.title, question, only);
  const room = roomFor({ window, systemPrompt, question: userPrompt, count });
  const read = await readSource({
    source,
    budget: Math.min(sourceBudget(window), room),
    count,
    cut,
    findPassages: passagesOf({ workspace, source, searchInput, connector }),
  });
  const beside = fitBeside({
    others: only ? [] : others,
    history,
    room: room - count(read.text) - WRAPPER,
    count,
    historyText: (record) =>
      convertToPromptHistory([record])
        .map((message) => message.content)
        .join("\n"),
  });
  const whole = beside.others.filter((item) => item.whole).length;
  return {
    userPrompt,
    part: read.part,
    // What the model gets, for the steps shown while a person waits.
    given: {
      whole: whole + (read.part ? 0 : 1),
      passages:
        beside.others.length - whole + (read.part ? read.sources.length : 0),
    },
    contextTexts: [read.text, ...beside.others.map((item) => item.text)],
    sources: [
      ...read.sources,
      ...beside.others.map((item) => item.source).filter(Boolean),
    ],
    rawHistory: beside.history,
    chatHistory: convertToPromptHistory(beside.history),
  };
}

/**
 * The attached source for a task in steps, where the tools need room as well.
 * The rule comes after the text, so that nothing long stands between it and the answer.
 */
async function textForTask({ workspace, source, question, connector }) {
  const window = await windowOf(connector);
  const read = await readSource({
    source,
    budget: Math.floor(sourceBudget(window) / 2),
    ...tokenTools(connector),
    findPassages: passagesOf({
      workspace,
      source,
      searchInput: question,
      connector,
    }),
  });
  return { ...read, rule: ruleAbout(source.title) };
}

/** For the chip: the source exists here, and whether the model can read all of it. */
async function describeSource(workspace, request) {
  const source = await findSource(workspace, request);
  const found = { docId: source.docId, title: source.title };
  try {
    const { getLLMProvider } = require("../helpers");
    const { usesModelRouter } = require("../helpers/reasoningEffort");
    // The router picks the model only when the question is there.
    if (usesModelRouter(workspace)) return { ...found, part: null };
    const connector = getLLMProvider({
      provider: workspace.chatProvider,
      model: workspace.chatModel,
    });
    const { count } = tokenTools(connector);
    const size = count(
      introduction(source.title, false) + source.data.pageContent
    );
    return { ...found, part: size > sourceBudget(await windowOf(connector)) };
  } catch (error) {
    console.error("The length of a source could not be checked:", error);
    return { ...found, part: null };
  }
}

module.exports = {
  AskedSourceError,
  SOURCE_MIME,
  isSource,
  splitAttachments,
  savedAttachment,
  findSource,
  questionAbout,
  readSource,
  roomFor,
  fitBeside,
  sourceBudget,
  contextWithSource,
  textForTask,
  describeSource,
};
