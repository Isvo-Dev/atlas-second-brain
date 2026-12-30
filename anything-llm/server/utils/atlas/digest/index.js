/**
 * The digest of a source: a few sentences, the main points with the page or time where each one stands, and questions to start
 * with. A long source is read in parts, from its first page to its last, by a model on this computer.
 *
 * One source is read at a time, and a chat goes first. What was read is saved after every part, so after a stop or a restart
 * Atlas goes on where it was.
 */
const { setTimeout: pause } = require("node:timers/promises");
const { untilChat, whenChatIsQuiet } = require("../chatFirst");
const { askLocalModel, clock } = require("../videoNotes");
const {
  chooseMain,
  notesOnPart,
  podcastNotes,
  provenPoints,
  summaryOf,
} = require("./notes");
const { MIN_WORDS, readSegments, splitParts, wordsIn } = require("./reading");
const {
  forgetDigests,
  forgetWorkspaceDigests,
  hashOf,
  readDigest,
  writeDigest,
} = require("./store");

const MAX_FAILURES_IN_A_ROW = 3;
// A long source gets a first summary after so many parts, so that a person does not wait for the end.
const FIRST_LOOK = 3;
const LONG = 8;
const KEEP_ENDED_MS = 10 * 60_000;
// Before the first part. After that, the speed of this computer is known.
const USUAL_CALL_S = 9;

const TOO_SHORT = "This text is so short that it needs no summary.";
const NO_TEXT =
  "Atlas found no text to read in this source. When it is a scan, its pages may be pictures.";
const NOT_READ = "The summary could not be made. Try again.";
const NO_MODEL =
  "The AI model on this computer did not answer. Check in the settings that it runs, then try again.";

/** @type {Map<string, object>} */
const jobs = new Map();
let lastWork = Promise.resolve();
let callSeconds = USUAL_CALL_S;

class DigestProblem extends Error {}

const keyOf = (workspace, docpath) => `${workspace.id}:${docpath}`;

/** The source in this workspace, or null. Its text is read only after that. */
async function findSource(workspace, docpath) {
  const { Document } = require("../../../models/documents");
  const { fileData } = require("../../files");
  if (!workspace?.id || typeof docpath !== "string" || !docpath) return null;
  const row = await Document.get({ workspaceId: workspace.id, docpath });
  if (!row) return null;
  const data = await fileData(row.docpath);
  return {
    docpath,
    docId: row.docId,
    filename: row.filename,
    title: data?.title || row.filename,
    text: String(data?.pageContent ?? ""),
  };
}

/** "pages 4 to 9" or "3:20 to 9:05", or null when the source has neither */
function rangeOf({ kind, from, to }) {
  if (kind === "pages")
    return from === to ? `page ${from}` : `pages ${from} to ${to}`;
  if (kind === "times") return `${clock(from)} to ${clock(to)}`;
  return null;
}

const placeIn = (segment, kind) =>
  kind === "pages" ? segment.page : segment.moment;
const boundsOf = (part, kind) => ({
  kind,
  from: placeIn(part[0], kind),
  to: placeIn(part.at(-1), kind),
});

/** Pages that follow each other, as ranges. */
function pageRanges(pages) {
  const ranges = [];
  for (const page of pages) {
    const last = ranges.at(-1);
    if (last?.to === page - 1) last.to = page;
    else ranges.push({ kind: "pages", from: page, to: page });
  }
  return ranges;
}

/** Asks the model, but not while somebody waits for an answer in a chat. */
async function askQuietly(job, prompt, schema) {
  for (;;) {
    job.stop.signal.throwIfAborted();
    await whenChatIsQuiet();
    job.stop.signal.throwIfAborted();
    const start = Date.now();
    const stopped = Symbol("a chat began");
    const answer = await untilChat(async (chat) => {
      try {
        return await job.ask(prompt, schema, {
          signal: AbortSignal.any([chat, job.stop.signal]),
        });
      } catch (error) {
        if (chat.aborted && !job.stop.signal.aborted) return stopped;
        throw error;
      }
    });
    if (answer !== stopped) {
      const took = (Date.now() - start) / 1000;
      callSeconds = callSeconds * 0.7 + took * 0.3;
      return answer;
    }
    await pause(200);
  }
}

/** The notes on a part, and then a check of each point: 1 to 4. */
const CALLS_PER_PART = 4;

const pointsOf = (parts) => parts.flatMap((part) => part?.points ?? []);

function show(job, step, callsLeft) {
  Object.assign(job, {
    step,
    progress: Math.min(0.99, 1 - callsLeft / (job.calls + 1)),
    secondsLeft: Math.round(callsLeft * callSeconds),
  });
}

function save(job, changes) {
  job.saved = { ...job.saved, ...changes, at: new Date().toISOString() };
  writeDigest(job.workspace, job.saved);
}

/** Reads the parts that were not read before, and saves the points after each. */
async function readParts(job, source, parts, ask) {
  const { kind } = source;
  const saved = parts.map((_part, i) => job.saved.parts[i] ?? null);
  // Whoever starts again wants the parts that failed, too.
  const open = parts
    .keys()
    .filter((i) => !saved[i] || saved[i].failed)
    .toArray();
  // What was read before a stop counts as well.
  job.calls = parts.length * CALLS_PER_PART + 2;
  let failures = 0;
  let hasLooked = parts.length < LONG || Boolean(job.saved.firstLook);
  for (const [done, i] of open.entries()) {
    const bounds = boundsOf(parts[i], kind);
    show(
      job,
      `Reading ${rangeOf(bounds) ?? `part ${i + 1} of ${parts.length}`}`,
      (open.length - done) * CALLS_PER_PART + 2
    );
    try {
      saved[i] = {
        ...bounds,
        points: await notesOnPart(source, parts[i], ask),
      };
      failures = 0;
    } catch (error) {
      job.stop.signal.throwIfAborted();
      console.error("[Atlas] A part of a source was not read:", error.message);
      failures += 1;
      // With no answer at all, the model does not run, and the next parts would fail as well.
      if (failures >= MAX_FAILURES_IN_A_ROW || failures === open.length) {
        if (/cannot be reached|in time/.test(error.message))
          throw new DigestProblem(NO_MODEL);
        if (!pointsOf(saved).length) throw error;
      }
      saved[i] = { ...bounds, points: [], failed: true };
    }
    save(job, { parts: saved, status: "reading" });
    if (
      !hasLooked &&
      done + 1 >= FIRST_LOOK &&
      pointsOf(saved).length >= FIRST_LOOK
    ) {
      hasLooked = true;
      show(
        job,
        "Writing a first summary",
        (open.length - done - 1) * CALLS_PER_PART + 3
      );
      const summary = await summaryOf(source, pointsOf(saved), ask).catch(
        () => {
          job.stop.signal.throwIfAborted();
          return null;
        }
      );
      const upTo = boundsOf(parts[i], kind);
      if (summary)
        save(job, {
          firstLook: {
            summary,
            upTo: { ...upTo, from: placeIn(parts[0][0], kind) },
          },
        });
    }
  }
  return saved;
}

async function work(job) {
  const { workspace, docpath } = job;
  job.stop.signal.throwIfAborted();
  const found = await findSource(workspace, docpath);
  if (!found)
    throw new DigestProblem("This source is not in this workspace any more.");
  job.title = found.title;
  const { text } = found;
  const hash = hashOf(text);
  const transcript = /^## Transcript$/m.exec(text);
  const {
    kind,
    segments,
    unread,
    references = [],
  } = readSegments(transcript ? text.slice(transcript.index) : text);
  const source = { title: found.title, text, kind };
  if (!segments.length) throw new DigestProblem(NO_TEXT);
  const words = segments.reduce(
    (sum, segment) => sum + wordsIn(segment.text),
    0
  );
  if (words < MIN_WORDS)
    throw new DigestProblem(unread.length ? NO_TEXT : TOO_SHORT);

  const old = job.again ? null : readDigest(workspace, docpath);
  const parts = splitParts(segments);
  job.saved =
    old?.hash === hash && old.parts.length <= parts.length
      ? old
      : { docpath, hash, kind, parts: [] };
  const ask = (prompt, schema) => askQuietly(job, prompt, schema);
  job.status = "reading";
  const ready = podcastNotes(text);
  let missing = pageRanges(unread);
  let summary;
  if (ready) {
    job.calls = 2;
    save(job, {
      kind: "times",
      parts: [
        {
          ...boundsOf(segments, kind),
          points: await provenPoints(ready.points, ask),
        },
      ],
      status: "reading",
    });
    ({ summary } = ready);
    missing = ready.missing;
  } else {
    const read = await readParts(job, source, parts, ask);
    const points = pointsOf(read);
    if (!points.length)
      throw new DigestProblem(
        "Atlas read this source to its end and found no point that it can prove with a passage."
      );
    missing = [
      ...missing,
      ...read
        .filter((part) => part.failed)
        .map(({ points: _none, failed: _failed, ...bounds }) => bounds),
    ];
    show(job, "Writing the summary", 2);
    summary = await summaryOf(source, points, ask);
  }
  const points = pointsOf(job.saved.parts);
  show(job, "Choosing the main points", 1);
  const { main, questions } = await chooseMain(source, points, ask);
  job.stop.signal.throwIfAborted();
  // The source can be removed or changed while Atlas reads. Then there is nothing to say about it.
  const now = await findSource(workspace, docpath);
  if (!now || hashOf(now.text) !== hash) {
    forgetDigests(workspace, [docpath]);
    throw new DigestProblem(
      "This source was changed or removed while Atlas read it."
    );
  }
  save(job, {
    status: "done",
    summary,
    main,
    questions,
    missing,
    leftOut: pageRanges(references),
    firstLook: null,
  });
}

/** Runs a job. Whatever happens, it ends with a text that a person can read. */
async function run(job) {
  try {
    await work(job);
    job.status = "done";
  } catch (error) {
    const isStopped = job.stop.signal.aborted;
    job.status = isStopped ? "stopped" : "failed";
    if (!isStopped) {
      console.error("[Atlas] No summary:", error.message);
      job.error =
        error instanceof DigestProblem
          ? error.message
          : /cannot be reached|in time/.test(error.message)
            ? NO_MODEL
            : NOT_READ;
    }
  }
  Object.assign(job, { step: null, secondsLeft: null, progress: null });
  // For the line under the bar. Later, only what is saved counts.
  setTimeout(
    () => jobs.get(job.key) === job && jobs.delete(job.key),
    KEEP_ENDED_MS
  ).unref();
}

const isBusy = (job) => ["waiting", "reading"].includes(job?.status);

/** Puts a source in the line. The same source twice is one job. */
function startDigest({
  workspace,
  docpath,
  title = null,
  again = false,
  ask = askLocalModel,
}) {
  const key = keyOf(workspace, docpath);
  const running = jobs.get(key);
  if (isBusy(running) && !running.stop.signal.aborted) return running;
  const job = {
    key,
    workspace: { id: workspace.id, slug: workspace.slug },
    docpath,
    title,
    again,
    ask,
    status: "waiting",
    step: "Waiting for another source",
    calls: 1,
    stop: new AbortController(),
  };
  jobs.set(key, job);
  lastWork = lastWork.then(() => run(job));
  job.work = lastWork;
  return job;
}

/** Stops the reading. What was read stays, so that it can go on later. */
async function stopDigest(workspace, docpath) {
  const job = jobs.get(keyOf(workspace, docpath));
  if (!isBusy(job)) return;
  const isWaiting = job.status === "waiting";
  job.stop.abort();
  if (isWaiting) Object.assign(job, { status: "stopped", step: null });
  else await job.work;
}

const shownPoint = ({ text, quote, page, moment }) => ({
  text,
  quote,
  page,
  moment,
});

/** What a screen shows about a source that was found in this workspace. */
function digestView(workspace, { docpath, text }) {
  const job = jobs.get(keyOf(workspace, docpath));
  const saved = readDigest(workspace, docpath);
  const points = pointsOf(saved?.parts ?? []);
  const isDone = saved?.status === "done";
  const isOld = Boolean(saved) && hashOf(text) !== saved.hash;
  const main = isDone ? (saved.main ?? []).flatMap((i) => points[i] ?? []) : [];
  const last = saved?.parts?.findLast((part) => part);
  // The part with a gap before it was not read after a stop.
  const state = isBusy(job)
    ? job.status
    : isDone
      ? "done"
      : job?.status === "failed"
        ? "failed"
        : points.length
          ? "stopped"
          : "none";
  return {
    state,
    isOld,
    kind: saved?.kind ?? null,
    step: isBusy(job) ? job.step : null,
    progress: isBusy(job) ? job.progress ?? null : null,
    secondsLeft: isBusy(job) ? job.secondsLeft ?? null : null,
    error: state === "failed" ? job.error : null,
    summary: isDone ? saved.summary : null,
    firstLook:
      isDone || !saved?.firstLook
        ? null
        : {
            summary: saved.firstLook.summary,
            upTo: rangeOf(saved.firstLook.upTo),
          },
    readTo:
      isDone || !last
        ? null
        : rangeOf({ ...last, from: saved.parts[0]?.from ?? last.from }),
    points: main.map(shownPoint),
    allPoints: points.map(shownPoint),
    questions: isDone ? saved.questions ?? [] : [],
    missing: isDone
      ? (saved.missing ?? []).map(
          (part) => rangeOf(part) ?? "a part of the text"
        )
      : [],
    leftOut: isDone ? (saved.leftOut ?? []).map(rangeOf) : [],
    at: isDone ? saved.at : null,
  };
}

/** The sources of this workspace that are read now, or were a moment ago. */
const listDigests = (workspace) =>
  [...jobs.values()]
    .filter((job) => job.workspace.id === workspace.id)
    .map(({ docpath, title, status, step, progress, secondsLeft, error }) => ({
      docpath,
      title,
      status,
      step: step ?? null,
      progress: progress ?? null,
      secondsLeft: secondsLeft ?? null,
      error: error ?? null,
    }));

/** Takes an ended job out of the list. */
function dismissDigest(workspace, docpath) {
  const key = keyOf(workspace, docpath);
  if (!isBusy(jobs.get(key))) jobs.delete(key);
}

/**
 * Makes the digest of a source, or gives the one that is there. For other parts of Atlas. It saves the digest with the
 * source, and it never throws.
 * @param {{workspace: {id: number, slug: string}, docpath: string, again?: boolean}} request
 * @returns {Promise<{ok: boolean, summary: string|null, points: {text: string, quote: string, page: number|null, moment: number|null}[], error: string|null}>}
 */
async function digestSource({
  workspace,
  docpath,
  again = false,
  ask = askLocalModel,
}) {
  const nothing = (error) => ({ ok: false, summary: null, points: [], error });
  try {
    const source = await findSource(workspace, docpath);
    if (!source) return nothing("This source is not in this workspace.");
    let view = digestView(workspace, source);
    if (again || view.state !== "done" || view.isOld) {
      const job = startDigest({
        workspace,
        docpath,
        title: source.title,
        again,
        ask,
      });
      await job.work;
      if (job.status !== "done")
        return nothing(job.error ?? "The reading was stopped.");
      view = digestView(
        workspace,
        (await findSource(workspace, docpath)) ?? source
      );
    }
    return {
      ok: true,
      summary: view.summary,
      points: view.points,
      error: null,
    };
  } catch (error) {
    console.error("[Atlas] No summary:", error.message);
    return nothing(NOT_READ);
  }
}

module.exports = {
  digestSource,
  digestView,
  dismissDigest,
  findSource,
  forgetDigests,
  forgetWorkspaceDigests,
  listDigests,
  startDigest,
  stopDigest,
};
