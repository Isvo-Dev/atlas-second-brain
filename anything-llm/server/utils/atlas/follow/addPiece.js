/**
 * Adds one new piece of a followed channel, podcast or newsletter to its
 * workspace. Videos go through the reader of links, episodes through the podcast
 * work. Of an article Atlas takes the text that the feed gives. Only when that is
 * a short announcement does it read the page, and only on the followed site.
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { setTimeout: pause } = require("node:timers/promises");
const { sourceOf } = require("../addPage");
const { FollowProblem, getText } = require("./getFeed");
const { oneLine, textOfHtml } = require("./readFeed");

const HOUR = 60 * 60 * 1000;
/** Captions often come hours after a video. */
const CAPTIONS_AGAIN = [1, 2, 4, 8, 24, 24].map((hours) => hours * HOUR);
/** A site or a part of Atlas that is away for a moment. */
const AGAIN = [0.25, 1, 4].map((hours) => hours * HOUR);
/** A description of this length is the piece itself. */
const WHOLE_LETTERS = 1_500;
const MIN_LETTERS = 20;

const CUT_OFF =
  /(^|\n)\s*(read more|continue reading|read the full (post|story|article)|weiterlesen)\W*$/i;

const NOT_RUNNING = "The part of Atlas that reads links is not running.";

const letters = (text) => (text.match(/\p{L}/gu) ?? []).length;

const later = (code, message, waits, tries) =>
  new FollowProblem(code, message, { tryAgainMs: waits[tries] ?? null });

/** The followed site itself, or a part of it. */
function onSite(address, follow) {
  const host = (one) => {
    try {
      return new URL(one).hostname.replace(/^www\./, "");
    } catch {
      return null;
    }
  };
  const page = host(address);
  return [follow.site, follow.feed]
    .map(host)
    .some(
      (site) =>
        page &&
        site &&
        (page === site ||
          page.endsWith(`.${site}`) ||
          site.endsWith(`.${page}`))
    );
}

/** The text that the feed gives, and whether the piece goes on somewhere else. */
function textInFeed({ whole, short }) {
  const text = textOfHtml(whole || short);
  const cut = CUT_OFF.test(text);
  return {
    text: text.replace(CUT_OFF, "").trim(),
    cut,
    complete: !cut && (Boolean(whole) || letters(text) >= WHOLE_LETTERS),
  };
}

// ---------------------------------------------------------------- what is in the workspace

/** The source with this address, when it is in the workspace already. */
async function sourceAt(workspace, chunkSource) {
  const { Document } = require("../../../models/documents");
  const { safeJsonParse } = require("../../http");
  for (const document of await Document.forWorkspace(workspace.id))
    // The reader of links leaves out a last slash, but not that of a whole site.
    if (
      safeJsonParse(document.metadata, {})?.chunkSource?.replace(/\/$/, "") ===
      chunkSource
    )
      return { docpath: document.docpath, filename: document.filename };
  return null;
}

/** Makes a saved text searchable. All of it, or nothing. */
async function embed(workspace, location, userId) {
  const { purgeDocument } = require("../../files/purgeDocument");
  const { embedAtlasDocument } = require("../documents");
  const { queueTopics } = require("../topics");
  const { embedded, embedError, document } = await embedAtlasDocument(
    workspace,
    location,
    userId
  );
  if (!embedded || !document) {
    await purgeDocument(location);
    throw new Error(embedError || "The text was not indexed.");
  }
  queueTopics(workspace, document.docId);
  return { docpath: document.docpath, filename: document.filename };
}

/** Lets the collector read a link, as "Add source" does. */
async function readLink(address) {
  const { CollectorApi } = require("../../collectorApi");
  const collector = new CollectorApi();
  if (!(await collector.online())) return { success: false, offline: true };
  return collector.processLink(address);
}

// ---------------------------------------------------------------- articles

/** Saves a text from a feed in the same form as a page that was added by link. */
async function saveText({ piece, follow, text, partial, address }) {
  const { documentsPath } = require("../../files");
  const { recordLinkAddress } = require("../linkAddress");
  const id = crypto.randomUUID();
  const day = piece.published?.slice(0, 10);
  const content = [
    `# ${piece.title}`,
    [piece.author, day, follow.name].filter(Boolean).join(" · "),
    partial &&
      `Only the beginning: the public feed gives no more of this piece. The rest is at ${address}`,
    text,
  ]
    .filter(Boolean)
    .join("\n\n");
  const { hostname, pathname } = new URL(address);
  const name = `${hostname}${pathname}`
    .replace(/[^a-z0-9.-]+/gi, "_")
    .slice(0, 100);
  const words = content.split(/\s+/).length;
  const location = `custom-documents/url-${name}-${id}.json`;
  const file = path.join(documentsPath, location);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    JSON.stringify(
      {
        id,
        url: `file://${name}.html`,
        title: piece.title,
        docAuthor: piece.author || follow.name,
        description: oneLine(text, 180),
        docSource: `From ${follow.name}, which this workspace follows.`,
        chunkSource: sourceOf(address),
        published: piece.published ?? "unknown",
        wordCount: words,
        token_count_estimate: Math.round(words * 1.3),
        pageContent: content,
      },
      null,
      4
    )
  );
  await recordLinkAddress({
    documents: [{ id, pageContent: content }],
    addresses: [address],
  });
  return location;
}

async function addArticle({ workspace, follow, piece, source, tries, signal }) {
  const { shownAddress } = require("../shownAddress");
  if (!piece.link)
    throw new FollowProblem(
      "no-link",
      "The feed gives no address for this piece."
    );
  const { address } = shownAddress(piece.link);
  const there = await sourceAt(workspace, sourceOf(address));
  if (there) return { ...there, already: true };

  const found = source
    ? textInFeed(source)
    : { text: "", cut: false, complete: false };
  let problem = null;
  // What Substack leaves out of its feed is for paying readers.
  const readsPage =
    !found.complete && follow.kind !== "substack" && onSite(piece.link, follow);
  if (readsPage) {
    try {
      // Checked first, with its redirects, because the reader of links does not look where they lead.
      const page = await getText(piece.link, { signal });
      if (!onSite(page.url, follow))
        throw new FollowProblem(
          "elsewhere",
          "This piece is on another website."
        );
      const known = await sourceAt(
        workspace,
        sourceOf(shownAddress(page.url).address)
      );
      if (known) return { ...known, already: true };
      const { success, offline, documents } = await readLink(page.url);
      signal.throwIfAborted();
      if (success)
        return await embed(workspace, documents[0].location, follow.userId);
      problem = offline
        ? later("reader", NOT_RUNNING, AGAIN, tries)
        : new FollowProblem(
            "unread",
            "The page of this piece could not be read."
          );
    } catch (error) {
      if (signal.aborted || !(error instanceof FollowProblem)) throw error;
      problem = ["offline", "slow", "busy", "failed"].includes(error.code)
        ? later(error.code, error.message, AGAIN, tries)
        : error;
    }
  }
  if (problem?.tryAgainMs) throw problem;
  if (letters(found.text) < MIN_LETTERS)
    throw (
      problem ??
      new FollowProblem("empty", "The public feed gives no text of this piece.")
    );
  const partial = !found.complete;
  const location = await saveText({
    piece,
    follow,
    text: found.text,
    partial,
    address,
  });
  return { ...(await embed(workspace, location, follow.userId)), partial };
}

// ---------------------------------------------------------------- videos

async function addVideo({ workspace, follow, piece, tries, signal }) {
  const there = await sourceAt(workspace, `youtube://${piece.link}`);
  if (there) return { ...there, already: true };
  const { success, offline, reason, documents } = await readLink(piece.link);
  signal.throwIfAborted();
  if (offline) throw later("reader", NOT_RUNNING, AGAIN, tries);
  if (success) return embed(workspace, documents[0].location, follow.userId);
  console.error(`[Atlas] A followed video was not read: ${reason}`);
  throw later(
    "captions",
    "Atlas could not read the captions of this video. New videos often get them some hours later.",
    CAPTIONS_AGAIN,
    tries
  );
}

// ---------------------------------------------------------------- episodes

/** The source that the podcast work saved, by its file or by its title. */
async function savedEpisode(workspace, { filename, title }) {
  const { Document } = require("../../../models/documents");
  const { safeJsonParse } = require("../../http");
  const { parseAtlasDocUrl } = require("../documents");
  for (const { docpath, metadata } of await Document.forWorkspace(
    workspace.id
  )) {
    const meta = safeJsonParse(metadata, {}) ?? {};
    const stored = parseAtlasDocUrl(meta.url).atlasStoredFilename;
    if (stored && (filename ? stored === filename : meta.title === title))
      return { docpath, filename: stored };
  }
  return null;
}

const HERE = /^This episode is already in this workspace: (.*)$/s;

async function addEpisode({ workspace, follow, piece, tries, signal, onStep }) {
  const jobs = require("../podcastJobs");
  if (!piece.sound)
    throw new FollowProblem(
      "no-sound",
      "The feed gives no recording of this episode."
    );
  const { id } = jobs.addPodcastJob({
    workspace,
    userId: follow.userId,
    place: jobs.newJobFolder(),
    address: piece.sound,
    episode: {
      fromFeed: true,
      title: piece.title,
      show: follow.name,
      published: piece.published?.slice(0, 10) ?? null,
    },
  });
  try {
    for (;;) {
      if (signal.aborted) signal.throwIfAborted();
      const job = jobs.listPodcastJobs(workspace).find((one) => one.id === id);
      if (!job || job.status === "stopped")
        throw new FollowProblem("stopped", "You stopped this episode.");
      if (job.status === "done") {
        const saved = await savedEpisode(workspace, job);
        if (!saved) throw new Error("The saved episode was not found.");
        return saved;
      }
      if (job.status === "failed") {
        const title = HERE.exec(job.error)?.[1];
        const there = title && (await savedEpisode(workspace, { title }));
        if (there) return { ...there, already: true };
        throw later("episode", job.error, AGAIN, tries);
      }
      if (job.status === "ready") jobs.startPodcastJob(workspace, id);
      onStep({ step: job.step, progress: job.progress, left: job.secondsLeft });
      await pause(500);
    }
  } finally {
    await jobs.removePodcastJob(workspace, id);
  }
}

/**
 * @param {object} given
 * @param {object} given.workspace
 * @param {object} given.follow
 * @param {object} given.piece - As it is saved with the follow
 * @param {object|null} given.source - As it is in the feed now, with its text
 * @param {number} given.tries - How often it was tried before
 * @param {AbortSignal} given.signal
 * @param {(at: object) => void} given.onStep
 * @returns {Promise<{docpath: string, filename: string, partial?: boolean, already?: boolean}>}
 */
function addPiece(given) {
  if (given.piece.kind === "video") return addVideo(given);
  if (given.piece.kind === "episode") return addEpisode(given);
  return addArticle(given);
}

module.exports = { AGAIN, addPiece, textInFeed };
