/**
 * Adds what a person ticked on the Research page to one workspace: papers,
 * pages and videos up to three at a time, so that a slow site does not hold up
 * the others, and beside them one episode at a time, which takes minutes. Each has its own state, so the page can show it, also
 * after it was closed. The list lives in memory: a restart of Atlas ends it.
 */
const crypto = require("crypto");
const { addPage, AddPageError } = require("./addPage");
const { knownResult } = require("./internetSearch/remembered");
const {
  addPodcastJob,
  listPodcastJobs,
  newJobFolder,
  removePodcastJob,
  startPodcastJob,
} = require("./podcastJobs");

const MAX_AT_ONCE = 20;
const MAX_KEPT = 60;
const LOOK_MS = 1000;
const OFF = "Internet search was turned off, so this was not added.";
const ENDED = ["added", "already", "failed", "stopped"];

/** @type {Map<string, object>} */
const adds = new Map();
/** Work of one sort: so many at a time, the others wait in their order. */
function queueOf(places) {
  const waiting = [];
  const next = () => {
    if (!places || !waiting.length) return;
    places -= 1;
    waiting
      .shift()()
      .finally(() => {
        places += 1;
        next();
      });
  };
  return (work) =>
    new Promise((done) => {
      waiting.push(() => work().finally(done));
      next();
    });
}
const pages = queueOf(3);
const episodes = queueOf(1);
/** Getting the sound is this part of the bar; listening and notes are the rest. */
const GETTING = 0.05;

const SHOWN = [
  "id",
  "url",
  "title",
  "kind",
  "state",
  "step",
  "progress",
  "secondsLeft",
  "note",
  "error",
];
const shown = (one) =>
  Object.fromEntries(SHOWN.map((key) => [key, one[key] ?? null]));

const listAdds = (workspace) =>
  [...adds.values()]
    .filter((one) => one.workspace.id === workspace.id)
    .map(shown);

const realSteps = {
  addPage,
  addPodcastJob,
  listPodcastJobs,
  newJobFolder,
  removePodcastJob,
  startPodcastJob,
  mayGoOn: async ({ workspace }) => {
    const { readAtlasConfig } = require("./config");
    if (!readAtlasConfig().internetSearch) throw new AddPageError(OFF);
    const { Workspace } = require("../../models/workspace");
    const now = await Workspace.get({ id: workspace.id });
    if (now?.slug !== workspace.slug)
      throw new AddPageError("The workspace is gone, so this was not added.");
  },
};

/** Runs one add. Whatever goes wrong becomes a sentence for the person. */
async function run(one, work) {
  if (one.state === "stopped") return;
  try {
    await one.steps.mayGoOn(one);
    await work(one);
  } catch (error) {
    if (!(error instanceof AddPageError))
      console.error("[Atlas] Research, adding failed:", error.message);
    Object.assign(one, {
      state: "failed",
      step: null,
      error:
        error instanceof AddPageError
          ? error.message
          : "This could not be added. Try again.",
    });
  }
}

const STEPS = {
  paper: "Getting and reading the paper",
  video: "Getting the captions",
};

async function page(one) {
  Object.assign(one, {
    state: "working",
    step: STEPS[one.kind] ?? "Reading the page",
  });
  const { already, note = null } = await one.steps.addPage({
    workspace: one.workspace,
    address: one.url,
    userId: one.userId,
    known: one.known,
  });
  Object.assign(one, {
    state: already ? "already" : "added",
    step: null,
    note,
  });
}

/** The podcast code does the work. This follows it and says yes to the time it takes: the person ticked the episode. */
async function episode(one) {
  Object.assign(one, { state: "working", step: "Getting the episode" });
  const { steps, workspace } = one;
  one.podcast = steps.addPodcastJob({
    workspace,
    userId: one.userId,
    place: steps.newJobFolder(),
    address: one.known.sound,
  }).id;
  for (;;) {
    const job = steps
      .listPodcastJobs(workspace)
      .find(({ id }) => id === one.podcast);
    if (!job || job.status === "stopped")
      return Object.assign(one, { state: "stopped", step: null });
    if (job.status === "ready")
      steps.startPodcastJob(workspace, job.id, one.title);
    if (job.status === "done") {
      // It is shown here, so the workspace does not have to show it as well.
      await steps.removePodcastJob(workspace, job.id);
      return Object.assign(one, { state: "added", step: null, progress: 1 });
    }
    if (job.status === "failed") {
      await steps.removePodcastJob(workspace, job.id);
      if (/already in this workspace/.test(job.error))
        return Object.assign(one, { state: "already", step: null });
      throw new AddPageError(job.error);
    }
    const share = job.progress ?? 0;
    const now = ["checking", "ready"].includes(job.status)
      ? share * GETTING
      : GETTING + share * (1 - GETTING);
    Object.assign(one, {
      step: job.step || one.step,
      progress: Math.max(one.progress ?? 0, now),
      secondsLeft: job.secondsLeft,
    });
    await new Promise((done) => setTimeout(done, LOOK_MS));
  }
}

/**
 * @param {{workspace: object, userId?: number|null, urls: string[]}} wish - only results that a search found, so nobody can hand in a title or sound of their own
 * @returns {object[]} the list of this workspace
 */
function addResults({ workspace, userId = null, urls }, steps = {}) {
  for (const url of [...new Set(urls)].slice(0, MAX_AT_ONCE)) {
    const running = [...adds.values()].some(
      (one) =>
        one.workspace.id === workspace.id &&
        one.url === url &&
        !ENDED.includes(one.state)
    );
    if (running) continue;
    // A second try takes the place of the first.
    for (const one of adds.values())
      if (one.workspace.id === workspace.id && one.url === url)
        adds.delete(one.id);
    const known = knownResult(url);
    const one = {
      id: crypto.randomUUID(),
      workspace: {
        id: workspace.id,
        slug: workspace.slug,
        name: workspace.name,
      },
      userId,
      url,
      known,
      title: known?.title ?? url,
      kind: known?.kind ?? null,
      state: "waiting",
      steps: { ...realSteps, ...steps },
    };
    adds.set(one.id, one);
    if (!known)
      Object.assign(one, {
        state: "failed",
        error: "Atlas was restarted since this search. Search again first.",
      });
    else if (known.kind === "podcast")
      one.work = episodes(() => run(one, episode));
    else one.work = pages(() => run(one, page));
  }
  const ended = [...adds.values()].filter(({ state }) => ENDED.includes(state));
  for (const { id } of ended.slice(0, -MAX_KEPT)) adds.delete(id);
  return listAdds(workspace);
}

/** Stops what has not ended, or puts an ended one away. A page that is being read is finished first. */
async function stopAdd(workspace, id) {
  const one = adds.get(id);
  if (one?.workspace.id !== workspace.id) return null;
  if (ENDED.includes(one.state)) adds.delete(id);
  else if (one.podcast)
    await one.steps.removePodcastJob(workspace, one.podcast);
  else if (one.state === "waiting") one.state = "stopped";
  return listAdds(workspace);
}

module.exports = { MAX_AT_ONCE, addResults, listAdds, stopAdd };
