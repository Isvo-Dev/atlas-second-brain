/**
 * Meetings of a workspace: transcripts that are taken in, read by the local model, compared with each other and asked about.
 * Everything here gets the workspace from the route, and opens only files of that workspace.
 */
const { chatFirst, untilChat, whenChatIsQuiet } = require("../chatFirst");
const { clock } = require("../videoNotes");
const { answerFrom, asDate } = require("./ask");
const {
  compare,
  openPairs,
  outcomes,
  sharedPeople,
  sharedTopics,
} = require("./connections");
const { answerFromNotes } = require("./lists");
const { askExactly } = require("./model");
const { readMeeting } = require("./notes");
const { MeetingProblem, parseTranscript, tidy } = require("./parse");
const { vectorsOf } = require("./search");
const store = require("./store");

const MAX_QUESTION = 1_000;
const MAX_TRIES = 2;

/** What the tests replace. */
const tools = {
  ask: askExactly,
  embed: (texts) =>
    require("../../helpers").getEmbeddingEngineSelection().embedChunks(texts),
  saveSource,
  removeSource,
  sources: async (workspace) =>
    require("../../../models/documents").Document.forWorkspace(workspace.id),
};

// ---------------------------------------------------------------- the transcript as a source of the workspace

const longDate = (date) => (date ? asDate(date) : "not known");

/** The transcript as a document. Every line starts with its time, so an answer in the chat can name the moment. */
function meetingMarkdown({ title, date, people, seconds, lines }) {
  return [
    `# ${title}`,
    "",
    `- Meeting date: ${longDate(date)}`,
    ...(people.length ? [`- People: ${people.join(", ")}`] : []),
    ...(seconds ? [`- Length: ${clock(seconds)}`] : []),
    "",
    "## Transcript",
    "",
    // The empty line keeps every speaker on a line of their own in the viewer.
    ...lines.map(
      ({ at, who, text }) =>
        `${at === null ? "" : `[${clock(at)}] `}${who ? `${who}: ` : ""}${text}\n`
    ),
  ].join("\n");
}

/** Saves the transcript like every other source, so that the chat, the Shelf and the Map know it as well. */
async function saveSource(workspace, meeting, userId) {
  const {
    embedAtlasDocument,
    writeAtlasDocumentJson,
  } = require("../documents");
  const written = writeAtlasDocumentJson({
    workspaceSlug: workspace.slug,
    title: meeting.title,
    markdown: meetingMarkdown(meeting),
    description: `Meeting, ${longDate(meeting.date)}. ${meeting.people.join(", ")}`,
    docAuthor: "Meeting",
    docSource: "Meeting transcript",
    atlasMeta: { atlasSourceId: meeting.id, atlasDocType: "meeting" },
  });
  const { embedded, embedError } = await embedAtlasDocument(
    workspace,
    written.location,
    userId
  );
  if (embedded) return written.location;
  await removeSource(workspace, written.location, userId);
  throw new Error(embedError || "The transcript was not indexed.");
}

async function removeSource(workspace, docpath, userId) {
  const { Document } = require("../../../models/documents");
  const { purgeDocument } = require("../../files/purgeDocument");
  const { removeWithTopics } = require("../topics");
  await removeWithTopics(workspace, [docpath], () =>
    Document.removeDocuments(workspace, [docpath], userId)
  );
  // As for every other source: the text and what the search keeps of it. Not while another workspace still has this document.
  if (!(await Document.where({ docpath })).length) await purgeDocument(docpath);
}

/** The meetings whose source is still in the workspace. One that was removed from the Shelf is not read or shown any more. */
async function currentMeetings(workspace) {
  const all = store.listMeetingFiles(workspace);
  if (!all.length) return all;
  const here = new Set(
    (await tools.sources(workspace)).map(({ docpath }) => docpath)
  );
  return all.filter(({ docpath }) => here.has(docpath));
}

const currentMeeting = async (workspace, id) =>
  (await currentMeetings(workspace)).find((meeting) => meeting.id === id) ??
  null;

// ---------------------------------------------------------------- reading in the background, one after the other

/** @type {Map<string, {workspace: object, id: string|null}>} waiting work; without an id it compares the meetings */
const waiting = new Map();
/** @type {Map<string, {state: string, share: number}>} */
const progress = new Map();
const failures = new Map();
let running = null;

/** One question to the model that gives way to a person who waits for an answer. */
async function askQuietly(prompt, schema) {
  for (;;) {
    await whenChatIsQuiet();
    let stopped = false;
    try {
      return await untilChat(async (signal) => {
        try {
          return await tools.ask(prompt, schema, { signal });
        } catch (error) {
          stopped = signal.aborted;
          throw error;
        }
      });
    } catch (error) {
      if (!stopped) throw error;
    }
  }
}

function queue(workspace, id) {
  const key = `${workspace.id}|${id ?? "compare"}`;
  if (!waiting.has(key)) {
    waiting.set(key, {
      workspace: { id: workspace.id, slug: workspace.slug },
      id,
    });
    if (id) progress.set(id, { state: "waiting", share: 0 });
  }
  running ??= work().finally(() => (running = null));
}

async function readOne(workspace, id) {
  const meeting = store.readMeetingFile(workspace, id);
  if (!meeting || meeting.notes) return;
  progress.set(id, { state: "reading", share: 0 });
  if (!store.readVectors(workspace, id)) {
    const vectors = await vectorsOf(meeting.lines, tools.embed);
    // It may have been removed meanwhile.
    if (!store.readMeetingFile(workspace, id)) return;
    if (vectors) store.saveVectors(workspace, id, vectors);
  }
  const notes = await readMeeting(meeting, {
    ask: askQuietly,
    onProgress: (share) => progress.set(id, { state: "reading", share }),
  });
  // Names may have been corrected while the model was reading.
  store.changeMeetingFile(workspace, id, ({ renamed = {} }) => ({
    notes: {
      ...notes,
      actions: notes.actions.map((action) => ({
        ...action,
        who: renamed[action.who] ?? action.who,
      })),
    },
  }));
}

async function compareAll(workspace) {
  const meetings = await currentMeetings(workspace);
  const vectors = vectorsIn(workspace);
  const checks = store.readChecks(workspace);
  const pairs = openPairs(meetings, checks);
  for (const [i, pair] of pairs.entries()) {
    progress.set(`compare|${workspace.id}`, {
      state: "reading",
      share: i / pairs.length,
    });
    checks[pair.key] =
      (await compare(pair, { ask: askQuietly, vectors })) ?? {};
    if (i % 10 === 9) store.saveChecks(workspace, checks);
  }
  if (pairs.length) store.saveChecks(workspace, checks);
}

async function work() {
  while (waiting.size) {
    // All transcripts first, then the comparing.
    const [key, job] = [...waiting].find(([, { id }]) => id) ?? [...waiting][0];
    waiting.delete(key);
    const { workspace, id } = job;
    try {
      if (id) {
        await readOne(workspace, id);
        progress.delete(id);
        failures.delete(id);
        queue(workspace, null);
      } else await compareAll(workspace);
    } catch (error) {
      // Not the title: a log must not hold private words.
      console.error("[Atlas] A meeting was not read:", error.message);
      failures.set(key, (failures.get(key) ?? 0) + 1);
      if (id) progress.set(id, { state: "failed", share: 0 });
    } finally {
      if (!id) progress.delete(`compare|${workspace.id}`);
    }
  }
}

/** Takes up what a restart of Atlas interrupted. */
function catchUp(workspace, meetings) {
  for (const { id, notes } of meetings)
    if (!notes && !progress.has(id)) queue(workspace, id);
  const key = `${workspace.id}|compare`;
  if (
    !progress.has(`compare|${workspace.id}`) &&
    (failures.get(key) ?? 0) < MAX_TRIES &&
    meetings.every(({ notes }) => notes) &&
    openPairs(meetings, store.readChecks(workspace)).length
  )
    queue(workspace, null);
}

const vectorsIn = (workspace) => {
  const known = new Map();
  return ({ id }) => {
    if (!known.has(id)) known.set(id, store.readVectors(workspace, id));
    return known.get(id);
  };
};

// ---------------------------------------------------------------- what the screens show

const shown = ({ id, title, date, seconds, people, lines, notes }) => ({
  id,
  title,
  date,
  seconds,
  people,
  lineCount: lines.length,
  hasTimes: lines.some(({ at }) => at !== null),
  unnamed: lines.filter(({ who }) => !who).length,
  counts: notes && {
    decisions: notes.decisions.length,
    actions: notes.actions.length,
    questions: notes.questions.length,
  },
  missing: (notes?.missing ?? []).map(({ from, to }) => ({
    from: lines[from]?.at ?? null,
    to: lines[to]?.at ?? null,
    lines: to - from + 1,
  })),
  ...(notes
    ? { state: "ready", share: 1 }
    : (progress.get(id) ?? { state: "waiting", share: 0 })),
});

async function listMeetings(workspace) {
  const meetings = await currentMeetings(workspace);
  catchUp(workspace, meetings);
  return {
    meetings: meetings.map(shown).reverse(),
    comparing:
      progress.has(`compare|${workspace.id}`) ||
      waiting.has(`${workspace.id}|compare`),
  };
}

async function openMeeting(workspace, id) {
  const meetings = await currentMeetings(workspace);
  const meeting = meetings.find((one) => one.id === id);
  if (!meeting) return null;
  return {
    ...shown(meeting),
    lines: meeting.lines,
    notes: outcomes(meetings, store.readChecks(workspace)).filter(
      (note) => note.meeting === id
    ),
    titles: Object.fromEntries(
      meetings.map(({ id, title, date }) => [id, { title, date }])
    ),
    quotes: quotesFor(
      meetings,
      outcomes(meetings, store.readChecks(workspace))
        .filter((note) => note.meeting === id && note.at)
        .map(({ at }) => at)
    ),
  };
}

/** The words of the lines that a screen names, so that it never has to guess who said them. */
const quotesFor = (meetings, places) => {
  const byId = new Map(meetings.map((meeting) => [meeting.id, meeting]));
  return Object.fromEntries(
    places.map(({ meeting, line }) => [
      `${meeting}|${line}`,
      byId.get(meeting).lines[line],
    ])
  );
};

/** Links with other sources, when the part of Atlas that finds them is there. Only to sources of this workspace. */
async function otherSources(workspace, meetings) {
  let linksOf;
  try {
    ({ linksOf } = require("../links"));
  } catch {
    return [];
  }
  if (typeof linksOf !== "function") return [];
  const own = new Set(meetings.map(({ docpath }) => docpath));
  const here = new Set(
    (await tools.sources(workspace)).map(({ docpath }) => docpath)
  );
  const found = [];
  for (const meeting of meetings)
    try {
      for (const link of await linksOf({ workspace, docpath: meeting.docpath }))
        if (here.has(link.docpath) && !own.has(link.docpath))
          found.push({
            meeting: meeting.id,
            title: link.title,
            name: link.name,
            reason: link.reason,
          });
    } catch (error) {
      console.error("[Atlas] Links of a meeting:", error.message);
    }
  return found.slice(0, 30);
}

async function connectionsOf(workspace) {
  const meetings = await currentMeetings(workspace);
  const notes = outcomes(meetings, store.readChecks(workspace));
  const topics = sharedTopics(meetings);
  return {
    titles: Object.fromEntries(
      meetings.map(({ id, title, date }) => [id, { title, date }])
    ),
    undated: meetings.filter(({ date }) => !date).map(({ id }) => id),
    notes,
    topics,
    people: sharedPeople(meetings),
    sources: await otherSources(workspace, meetings),
    quotes: quotesFor(meetings, [
      ...notes.map(({ meeting, line }) => ({ meeting, line })),
      ...notes.flatMap(({ at }) => at ?? []),
      ...topics.flatMap(({ places }) => places),
    ]),
  };
}

// ---------------------------------------------------------------- changes by a person

/** @returns {Promise<object>} the meeting as the list shows it */
async function addMeeting(workspace, given, userId = null) {
  const parsed = parseTranscript(given);
  const same = (await currentMeetings(workspace)).find(
    ({ lines }) => JSON.stringify(lines) === JSON.stringify(parsed.lines)
  );
  if (same)
    throw new MeetingProblem(
      `This transcript is already in this workspace: ${same.title}`
    );
  const title = tidy(given.title).slice(0, 160);
  const meeting = store.newMeeting(workspace, {
    ...parsed,
    ...(title ? { title } : {}),
    addedBy: userId,
  });
  meeting.docpath = await tools.saveSource(workspace, meeting, userId);
  store.saveMeetingFile(workspace, meeting);
  queue(workspace, meeting.id);
  return shown(meeting);
}

const isDate = (date) =>
  /^\d{4}-\d{2}-\d{2}$/.test(date) &&
  !Number.isNaN(Date.parse(date)) &&
  new Date(date).toISOString().slice(0, 10) === date;

/**
 * Corrects title, date, length and names.
 * @param {{title?: string, date?: string|null, minutes?: number|null, names?: {from: string, to: string}[]}} changes
 */
async function correctMeeting(workspace, id, changes, userId = null) {
  const meeting = await currentMeeting(workspace, id);
  if (!meeting) return null;
  const next = {};
  if (changes.title !== undefined) {
    next.title = tidy(changes.title).slice(0, 160);
    if (!next.title) throw new MeetingProblem("Give the meeting a title.");
  }
  if (changes.date !== undefined) {
    if (changes.date && !isDate(changes.date))
      throw new MeetingProblem("This is not a date.");
    next.date = changes.date || null;
  }
  if (changes.minutes !== undefined) {
    const minutes = Number(changes.minutes || 0);
    if (!(minutes >= 0 && minutes <= 24 * 60))
      throw new MeetingProblem("The length is not a number of minutes.");
    // An untouched field shows whole minutes and must not cut the seconds.
    if (minutes !== Math.round((meeting.seconds ?? 0) / 60))
      next.seconds = minutes ? Math.round(minutes * 60) : null;
  }
  const names = new Map();
  for (const { from, to } of Array.isArray(changes.names)
    ? changes.names
    : []) {
    const name = tidy(to).slice(0, 60);
    if (!meeting.people.includes(from) || from === name) continue;
    if (!name) throw new MeetingProblem("A name cannot be empty.");
    names.set(from, name);
  }
  if (names.size) {
    const now = (name) => names.get(name) ?? name;
    next.people = [...new Set(meeting.people.map(now))];
    next.lines = meeting.lines.map((line) => ({ ...line, who: now(line.who) }));
    if (meeting.notes)
      next.notes = {
        ...meeting.notes,
        actions: meeting.notes.actions.map((action) => ({
          ...action,
          who: now(action.who),
        })),
      };
    else next.renamed = { ...meeting.renamed, ...Object.fromEntries(names) };
  }
  if (!Object.keys(next).length) return shown(meeting);
  // The new text is saved first, so that a failure leaves the old one whole.
  next.docpath = await tools.saveSource(
    workspace,
    { ...meeting, ...next },
    userId
  );
  const saved = store.changeMeetingFile(workspace, id, () => next);
  await tools
    .removeSource(workspace, meeting.docpath, userId)
    .catch((error) =>
      console.error("[Atlas] The older text of a meeting stays:", error.message)
    );
  return saved && shown(saved);
}

/** @returns {Promise<boolean|null>} false when this person may not do it */
async function deleteMeeting(workspace, id, user = null) {
  const meeting = await currentMeeting(workspace, id);
  if (!meeting) return null;
  if (
    user &&
    !["admin", "manager"].includes(user.role) &&
    meeting.addedBy !== user.id
  )
    return false;
  await tools.removeSource(workspace, meeting.docpath, user?.id ?? null);
  store.deleteMeetingFiles(workspace, id);
  waiting.delete(`${workspace.id}|${id}`);
  progress.delete(id);
  return true;
}

/** Tries a failed meeting again. */
async function readAgain(workspace, id) {
  const meeting = await currentMeeting(workspace, id);
  if (!meeting) return null;
  if (!meeting.notes && progress.get(id)?.state === "failed") {
    progress.delete(id);
    queue(workspace, id);
  }
  return shown(meeting);
}

/** Titles of the asked meetings without notes, without some of them, and of those that are still being read. */
function withoutNotes(meetings) {
  const titles = (test) => meetings.filter(test).map(({ title }) => title);
  const failed = ({ id, notes }) =>
    !notes && progress.get(id)?.state === "failed";
  return {
    failed: titles(failed),
    partly: titles(({ notes }) => notes?.missing?.length),
    unread: titles((meeting) => !meeting.notes && !failed(meeting)),
  };
}

/**
 * Answers from the ticked meetings of this workspace. One id that is not here refuses the whole question.
 * @param {{question: string, ids: string[]|null}} given - null asks all meetings of the workspace
 */
const askMeetings = chatFirst(async (workspace, { question, ids }) => {
  const asked = tidy(question);
  if (!asked) throw new MeetingProblem("Type a question first.");
  if (asked.length > MAX_QUESTION)
    throw new MeetingProblem("This question is too long. Shorten it.");
  const all = await currentMeetings(workspace);
  if (ids !== null && (!Array.isArray(ids) || !ids.length))
    throw new MeetingProblem("Tick at least one meeting.");
  const meetings = ids ? all.filter(({ id }) => ids.includes(id)) : all;
  if (!meetings.length || (ids && meetings.length !== new Set(ids).size))
    throw new MeetingProblem(
      "One of these meetings is not in this workspace, so nothing was asked."
    );
  const checks = store.readChecks(workspace);
  const answer =
    answerFromNotes({ question: asked, meetings, checks }) ??
    (await answerFrom(
      { question: asked, meetings, vectors: vectorsIn(workspace), checks },
      tools
    ));
  return {
    question: asked,
    ...answer,
    asked: meetings.map(({ id, title, date }) => ({ id, title, date })),
    ...withoutNotes(meetings),
    quotes: quotesFor(
      meetings,
      answer.points.flatMap(({ lines }) => lines)
    ),
  };
});

module.exports = {
  MeetingProblem,
  addMeeting,
  askMeetings,
  connectionsOf,
  correctMeeting,
  deleteMeeting,
  listMeetings,
  meetingMarkdown,
  openMeeting,
  readAgain,
  tools,
  whenRead: () => running ?? Promise.resolve(),
};
