/**
 * Adds a podcast episode to one workspace: get the sound, say how long the
 * work takes, and after a yes write down what is said, make the notes and save
 * both as one source. Everything runs on this computer.
 *
 * One episode is worked on at a time. Until the last step the recording is only
 * in a folder of its own, which is emptied when the work ends, fails or is
 * stopped. Jobs live in memory: a restart of Atlas ends them.
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { getSidecarUrl, sidecarJson } = require("./config");
const { publicFetch } = require("./internetSearch/publicFetch");
const { publicAddress } = require("./linkAddress");
const { isFeed, readFeed } = require("./podcastFeed");
const {
  makePodcastNotes,
  modelCalls,
  podcastMarkdown,
} = require("./podcastNotes");
const { clock } = require("./videoNotes");

const MAX_BYTES = 300 * 1024 * 1024;
const MAX_FEED_BYTES = 30 * 1024 * 1024;
const MAX_FINISHED = 20;
const WAIT_FOR_YES_MS = 60 * 60 * 1000;
// Trackers often stand between a podcast app and the sound.
const MAX_REDIRECTS = 12;
// Before the first episode. After that, the speed of this computer is known.
const USUAL_SPEED = { listen: 10, call: 25 };

const ENDED = ["done", "failed", "stopped"];
const STOPPED = "Stopped. Nothing was saved.";

/** @type {Map<string, object>} */
const jobs = new Map();
let lastWork = Promise.resolve();

/** An error whose text is for the user. */
class PodcastProblem extends Error {}

const baseFolder = () =>
  path.join(
    process.env.STORAGE_DIR
      ? path.resolve(process.env.STORAGE_DIR)
      : path.resolve(__dirname, "../../storage"),
    "atlas-podcasts"
  );
const speedFile = () => path.join(baseFolder(), "speed.json");

/** Recordings that a crash or a restart left behind. */
function clearLeftovers() {
  const base = baseFolder();
  if (!fs.existsSync(base)) return;
  for (const entry of fs.readdirSync(base, { withFileTypes: true }))
    if (entry.isDirectory())
      fs.rmSync(path.join(base, entry.name), { recursive: true, force: true });
}

function readSpeed() {
  try {
    const { listen, call } = JSON.parse(fs.readFileSync(speedFile(), "utf8"));
    if (listen > 0 && call > 0) return { listen, call };
  } catch {
    // Nothing measured yet.
  }
  return USUAL_SPEED;
}

function rememberSpeed(speed) {
  try {
    fs.writeFileSync(speedFile(), JSON.stringify(speed));
  } catch (error) {
    console.error(`[Atlas] Podcast speed: ${error.message}`);
  }
}

/** Seconds of work left for an episode. */
function timeLeft({ seconds, heard = 0, callsLeft = modelCalls(seconds) }) {
  const speed = readSpeed();
  return Math.round((seconds - heard) / speed.listen + callsLeft * speed.call);
}

const EXPOSED = [
  "id",
  "status",
  "step",
  "title",
  "show",
  "seconds",
  "secondsLeft",
  "progress",
  "episodes",
  "filename",
  "error",
];
const publicJob = (job) =>
  Object.fromEntries(EXPOSED.map((key) => [key, job[key] ?? null]));

const jobOf = (workspace, id) => {
  const job = jobs.get(id);
  return job?.workspace.id === workspace.id ? job : null;
};

const listPodcastJobs = (workspace) =>
  [...jobs.values()]
    .filter((job) => job.workspace.id === workspace.id)
    .map(publicJob);

function end(job, changes) {
  clearTimeout(job.timer);
  // The sidecar can hold the file for some seconds after a stop, so Windows does not let it go at once.
  const patient = {
    recursive: true,
    force: true,
    maxRetries: 20,
    retryDelay: 500,
  };
  fs.rm(job.folder, patient, (error) => {
    if (error) console.error(`[Atlas] Podcast: ${error.message}`);
  });
  Object.assign(
    job,
    { step: null, secondsLeft: null, episodes: null },
    changes
  );
}

/** Runs one step of a job. A failure ends the job with a text the user can read. */
async function guard(job, step) {
  try {
    await step();
  } catch (error) {
    if (job.stop.signal.aborted)
      return end(job, { status: "stopped", error: STOPPED });
    console.error(`[Atlas] Podcast: ${error.message}`);
    end(job, {
      status: "failed",
      error:
        error instanceof PodcastProblem
          ? error.message
          : "This episode could not be added. Nothing was saved. Try again.",
    });
  }
}

/** Asks the sidecar. What it says about a recording is written for the user. */
async function askSidecar(route, body, timeoutMs = 60_000) {
  const { ok, status, data, error } = await sidecarJson(route, {
    method: "POST",
    body,
    timeoutMs,
  });
  if (ok) return data;
  if (data?.code === "PodcastError") throw new PodcastProblem(error);
  if (!status)
    throw new PodcastProblem(
      "The part of Atlas that reads files does not run. Restart Atlas and try again."
    );
  throw new Error(error);
}

const probe = (file) => askSidecar("/podcast/probe", { file_path: file });

/** Calls onItem for each line of the answer, while the sidecar listens. */
async function transcribe(file, { signal, onItem }) {
  const http = require("http");
  const target = new URL(`${getSidecarUrl()}/podcast/transcribe`);
  // Not `fetch`: it gives up when a slow computer is silent for five minutes.
  const response = await new Promise((resolve, reject) => {
    const request = http.request(target, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal,
    });
    request.on("response", resolve).on("error", reject);
    request.end(JSON.stringify({ file_path: file }));
  });
  let waiting = "";
  let done = false;
  const read = (line) => {
    if (!line.trim()) return;
    const item = JSON.parse(line);
    if (item.error) throw new PodcastProblem(item.error);
    done ||= Boolean(item.done);
    onItem(item);
  };
  response.setEncoding("utf8");
  for await (const part of response) {
    const lines = (waiting + part).split("\n");
    waiting = lines.pop();
    lines.forEach(read);
  }
  read(waiting);
  if (!done)
    throw new PodcastProblem(
      "Atlas stopped listening before the end of the episode. Nothing was saved. Try again."
    );
}

function sha256(file) {
  const hash = crypto.createHash("sha256");
  return new Promise((resolve, reject) =>
    fs
      .createReadStream(file)
      .on("data", (part) => hash.update(part))
      .on("error", reject)
      .on("end", () => resolve(hash.digest("hex")))
  );
}

/** The title of the source with the same recording in this workspace, or null. */
async function sameRecording(workspace, file) {
  const { Document } = require("../../models/documents");
  const { parseAtlasDocUrl } = require("./documents");
  const { safeJsonParse } = require("../http");
  const hash = await sha256(file);
  for (const { metadata } of await Document.forWorkspace(workspace.id)) {
    const { url, title } = safeJsonParse(metadata, {}) ?? {};
    if (parseAtlasDocUrl(url).atlasSha256 === hash) return title;
  }
  return null;
}

/** Saves the recording and its text, and makes it searchable. All of it, or nothing. */
async function save(job, markdown, { signal }) {
  const { Document } = require("../../models/documents");
  const { Workspace } = require("../../models/workspace");
  const {
    embedAtlasDocument,
    ensureSidecarWorkspace,
    writeAtlasDocumentJson,
  } = require("./documents");

  // The work took minutes. The workspace may be gone, or its name may now belong to another one.
  const workspace = await Workspace.get({ id: job.workspace.id });
  if (!workspace || workspace.slug !== job.workspace.slug)
    throw new PodcastProblem(
      "The workspace was removed while Atlas was working. Nothing was saved."
    );
  const { slug } = workspace;
  await ensureSidecarWorkspace(slug, workspace.name);

  let source = null;
  let written = null;
  try {
    source = await askSidecar(
      "/podcast/save",
      {
        workspace: slug,
        file_path: job.file,
        filename: `${job.title.replace(/[\\/:]/g, "-").slice(0, 100)}.${job.kind}`,
        markdown,
        locators: job.lines.map(({ start }) => ({
          locator: `[${clock(start)}]`,
        })),
        canonical_url: publicAddress(job.address),
      },
      300_000
    );
    signal.throwIfAborted();
    const originalUrl = `/api/atlas/originals/${encodeURIComponent(slug)}/${encodeURIComponent(source.stored_filename)}`;
    written = writeAtlasDocumentJson({
      workspaceSlug: slug,
      title: job.title,
      markdown,
      description: job.summary.slice(0, 180),
      docAuthor: job.show || "Podcast",
      docSource: `Podcast episode (${source.original_filename})`,
      chunkSource: originalUrl,
      atlasMeta: {
        atlasSourceId: source.source_id,
        atlasStoredFilename: source.stored_filename,
        atlasOriginalUrl: originalUrl,
        atlasDocType: "podcast",
        atlasSha256: source.sha256,
      },
    });
    const { embedded, embedError } = await embedAtlasDocument(
      workspace,
      written.location,
      job.userId
    );
    if (!embedded) throw new Error(embedError || "The text was not indexed.");
    signal.throwIfAborted();
    return source.stored_filename;
  } catch (error) {
    if (written) {
      await Document.removeDocuments(workspace, [written.location], job.userId);
      fs.rmSync(written.fullPath, { force: true });
    }
    if (source && !source.deduplicated)
      await askSidecar("/podcast/discard", {
        workspace: slug,
        source_id: source.source_id,
      });
    throw error;
  }
}

const realSteps = {
  fetch: publicFetch,
  probe,
  transcribe,
  makePodcastNotes,
  sameRecording,
  save,
};

const DOWNLOAD_ERRORS = {
  ADDRESS_BLOCKED:
    "This link does not lead to a public website, so Atlas does not open it.",
  FILE_TOO_LARGE: "This file is larger than 300 MB. Atlas cannot add it.",
  ENOTFOUND: "This website was not found. Check the link.",
};

async function download(job) {
  job.step = "Getting the episode";
  let answer;
  try {
    answer = await job.steps.fetch(job.address, {
      signal: job.stop.signal,
      maxRedirects: MAX_REDIRECTS,
      file: {
        path: job.file,
        maxBytes: MAX_BYTES,
        onProgress: ({ size, total }) => {
          job.progress = total ? size / total : null;
        },
      },
    });
  } catch (error) {
    throw new PodcastProblem(
      DOWNLOAD_ERRORS[error.code] ??
        "The episode could not be downloaded. Check the link and try again."
    );
  }
  if (!answer.ok)
    throw new PodcastProblem(
      `The website did not give the episode (error ${answer.status}). Check that the link opens without signing in.`
    );
}

/** The first bytes of a file as text, to see what a link gave. */
function beginning(file) {
  const handle = fs.openSync(file, "r");
  try {
    const bytes = Buffer.alloc(4096);
    return bytes.toString("utf8", 0, fs.readSync(handle, bytes, 0, 4096, 0));
  } finally {
    fs.closeSync(handle);
  }
}

/** Finds out what the user gave: a list of episodes to pick from, or one that is ready to start. */
async function look(job) {
  if (job.address) {
    await download(job);
    const text = beginning(job.file);
    if (isFeed(text) && !job.fromFeed) {
      if (fs.statSync(job.file).size > MAX_FEED_BYTES)
        throw new PodcastProblem("This podcast list is too large to read.");
      const feed = readFeed(fs.readFileSync(job.file, "utf8"), job.address);
      if (!feed.episodes.length)
        throw new PodcastProblem("This podcast has no episodes with sound.");
      job.feed = feed.episodes;
      return Object.assign(job, {
        status: "choose",
        step: null,
        show: feed.show,
        episodes: feed.episodes.map(({ title, published, seconds }) => ({
          title,
          published,
          seconds,
        })),
      });
    }
    if (/^\s*(<|\{)/.test(text))
      throw new PodcastProblem(
        "This link opens a web page, not an episode. Use the link of the sound file, or the RSS link of the podcast."
      );
  }
  job.step = "Checking the episode";
  const { kind, duration_s, title, show } = await job.steps.probe(job.file);
  const twin = await job.steps.sameRecording(job.workspace, job.file);
  if (twin)
    throw new PodcastProblem(
      `This episode is already in this workspace: ${twin}`
    );
  Object.assign(job, {
    status: "ready",
    step: null,
    progress: null,
    kind,
    seconds: duration_s,
    secondsLeft: timeLeft({ seconds: duration_s }),
    title: job.title || title || job.givenName || "Podcast episode",
    show: job.show || show,
  });
}

function startLooking(job) {
  Object.assign(job, { status: "checking", episodes: null, progress: null });
  clearTimeout(job.timer);
  // Nobody said yes: the recording does not stay on the disk.
  job.timer = setTimeout(
    () => removePodcastJob(job.workspace, job.id),
    WAIT_FOR_YES_MS
  );
  job.timer.unref();
  job.work = guard(job, () => look(job));
}

/** A name for the folder of one job, where the sound waits. */
function newJobFolder() {
  const id = crypto.randomUUID();
  const folder = path.join(baseFolder(), id);
  fs.mkdirSync(folder, { recursive: true });
  return { id, folder, file: path.join(folder, "sound") };
}

/**
 * Takes a file or a link, and starts to look at it.
 * @param {object} request
 * @param {{id: string, folder: string, file: string}} request.place - From newJobFolder. An uploaded file is already in it.
 * @param {string} [request.address] - A link, when it is not a file
 * @param {string} [request.filename] - The name of the uploaded file
 * @param {{title: string, show: string, published: string|null, fromFeed: true}} [request.episode] - What a followed podcast says about it
 */
function addPodcastJob(
  {
    workspace,
    userId = null,
    place,
    address = null,
    filename = "",
    episode = {},
  },
  steps = {}
) {
  const ended = [...jobs.values()].filter((job) => ENDED.includes(job.status));
  for (const { id } of ended.slice(0, -MAX_FINISHED)) jobs.delete(id);
  const job = {
    ...place,
    workspace: { id: workspace.id, slug: workspace.slug },
    userId,
    address,
    givenName: path
      .basename(filename, path.extname(filename))
      .replace(/_/g, " "),
    stop: new AbortController(),
    steps: { ...realSteps, ...steps },
    ...episode,
  };
  jobs.set(job.id, job);
  startLooking(job);
  return publicJob(job);
}

/** One episode of the list was picked. */
function pickEpisode(workspace, id, number) {
  const job = jobOf(workspace, id);
  const episode = job?.status === "choose" ? job.feed[number] : null;
  if (!episode) return null;
  Object.assign(job, {
    fromFeed: true,
    address: episode.address,
    title: episode.title,
    published: episode.published,
  });
  startLooking(job);
  return publicJob(job);
}

async function work(job) {
  const { signal } = job.stop;
  signal.throwIfAborted();
  const { seconds } = job;
  const wholeTime = timeLeft({ seconds });
  const show = (step, left) =>
    Object.assign(job, {
      step,
      secondsLeft: timeLeft({ seconds, ...left }),
      // The guess of the time left can grow, but the bar never goes back.
      progress: Math.min(
        0.99,
        Math.max(
          job.progress ?? 0,
          1 - timeLeft({ seconds, ...left }) / wholeTime
        )
      ),
    });

  job.status = "working";
  job.lines = [];
  const began = Date.now();
  show(`Listening: 0:00 of ${clock(seconds)}`, {});
  await job.steps.transcribe(job.file, {
    signal,
    onItem: (item) => {
      if (item.text) job.lines.push(item);
      const heard = item.end ?? item.at;
      if (heard === undefined) return;
      show(`Listening: ${clock(heard)} of ${clock(Math.max(seconds, heard))}`, {
        heard: Math.min(heard, seconds),
      });
      if (item.done) job.seconds = item.duration_s;
    },
  });
  if (!job.lines.length)
    throw new PodcastProblem(
      "Atlas heard no speech in this episode. Nothing was saved."
    );
  const listened = Date.now();

  let calls = 1;
  const notes = await job.steps.makePodcastNotes(job, {
    signal,
    onProgress: ({ done, total }) => {
      calls = total;
      show(
        done === total - 1
          ? "Writing the summary"
          : `Making notes: part ${done + 1} of ${total - 1}`,
        { heard: seconds, callsLeft: total - done }
      );
    },
  });
  const noted = Date.now();
  Object.assign(job, { step: "Saving", secondsLeft: null, progress: 0.99 });
  job.summary = notes.summary;
  const markdown = podcastMarkdown(
    { ...job, address: publicAddress(job.address) },
    notes
  );
  const filename = await job.steps.save(job, markdown, { signal });
  end(job, { status: "done", progress: 1, filename });
  digestEpisode(job, filename);
  const [listening, noting] = [listened - began, noted - listened];
  // A very short episode says little about the speed.
  if (seconds > 60 && listening > 1000)
    rememberSpeed({
      listen: (seconds * 1000) / listening,
      call: noting / 1000 / calls,
    });
}

/** digest: the notes of the episode become the summary beside it. Without it the episode is saved all the same. */
async function digestEpisode({ workspace }, filename) {
  try {
    const { Document } = require("../../models/documents");
    const { findSource } = require("./askedSource");
    const { startDigest } = require("./digest");
    // The name of the sound file is not the name of its saved text.
    const { docId } = await findSource(workspace, {
      workspace: workspace.slug,
      filename,
    });
    const entry = await Document.get({ workspaceId: workspace.id, docId });
    if (entry) startDigest({ workspace, docpath: entry.docpath });
  } catch (error) {
    console.error("[Atlas] Summary of an episode:", error.message);
  }
}

/** The user said yes to the time it takes. */
function startPodcastJob(workspace, id, title) {
  const job = jobOf(workspace, id);
  if (job?.status !== "ready") return null;
  clearTimeout(job.timer);
  job.title =
    String(title ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 200) || job.title;
  Object.assign(job, {
    status: "waiting",
    step: "Waiting for another episode",
  });
  lastWork = lastWork.then(() => guard(job, () => work(job)));
  job.work = lastWork;
  return publicJob(job);
}

/** Stops a job and throws away what it has, or puts an ended one away. Resolves when nothing of it runs any more. */
async function removePodcastJob(workspace, id) {
  const job = jobOf(workspace, id);
  if (!job) return false;
  if (["checking", "waiting", "working"].includes(job.status)) {
    // A waiting job has not begun, so there is nothing to wait for.
    const waiting = job.status === "waiting";
    job.stop.abort();
    if (!waiting) await job.work;
    // It was saved just before the stop. Then the user must see that it is there.
    if (job.status === "done") return true;
  }
  end(job, {});
  jobs.delete(id);
  return true;
}

module.exports = {
  MAX_BYTES,
  addPodcastJob,
  clearLeftovers,
  listPodcastJobs,
  newJobFolder,
  pickEpisode,
  removePodcastJob,
  startPodcastJob,
};
