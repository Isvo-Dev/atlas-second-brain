/**
 * Adds what a link leads to, and then has its summary made: a paper or another PDF, a video on YouTube by its captions, or an
 * article. A link to sound is handed back: the podcast code listens to it.
 */
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { publicFetch } = require("../internetSearch/publicFetch");
const { isFeed } = require("../podcastFeed");

const MAX_BYTES = 100 * 1024 * 1024;
const KEEP_ENDED_MS = 10 * 60_000;
const MAX_REDIRECTS = 10;
const SOUND = /\.(mp3|m4a|wav|ogg|aac)$/i;

/** An error whose text is for the user. */
class LinkProblem extends Error {}

/** @type {Map<string, object>} */
const adding = new Map();

function videoIdOf(url) {
  const host = url.hostname.replace(/^(www|m|music)\./, "");
  const id =
    host === "youtu.be"
      ? url.pathname.slice(1).split("/")[0]
      : host === "youtube.com"
        ? url.searchParams.get("v") ??
          /^\/(?:shorts|live|embed)\/([^/]+)/.exec(url.pathname)?.[1]
        : null;
  return /^[\w-]{11}$/.test(id ?? "") ? id : null;
}

/** The address of the paper itself, when the link is the page about it on arXiv. */
const paperOf = (url) =>
  /(^|\.)arxiv\.org$/.test(url.hostname)
    ? /^\/(?:abs|pdf)\/(.+?)(?:\.pdf)?$/.exec(url.pathname)?.[1] ?? null
    : null;

/**
 * What the first bytes of a file are.
 * @returns {"pdf"|"sound"|"page"}
 */
function kindOf(file) {
  const handle = fs.openSync(file, "r");
  try {
    const bytes = Buffer.alloc(4096);
    const start = bytes.subarray(0, fs.readSync(handle, bytes, 0, 4096, 0));
    const text = start.toString("latin1");
    if (text.slice(0, 1024).includes("%PDF-")) return "pdf";
    const isSound =
      text.startsWith("ID3") ||
      text.slice(4, 8) === "ftyp" ||
      text.startsWith("OggS") ||
      (text.startsWith("RIFF") && text.slice(8, 12) === "WAVE") ||
      (start[0] === 0xff && (start[1] & 0xe0) === 0xe0);
    return isSound || isFeed(text) ? "sound" : "page";
  } finally {
    fs.closeSync(handle);
  }
}

const DOWNLOAD_ERRORS = {
  ADDRESS_BLOCKED:
    "This link does not lead to a public website, so Atlas does not open it.",
  FILE_TOO_LARGE: "This file is larger than 100 MB. Atlas cannot add it.",
  ENOTFOUND: "This website was not found. Check the link.",
};

async function download(address, file, signal, fetchPage) {
  let answer;
  try {
    answer = await fetchPage(address, {
      signal,
      maxRedirects: MAX_REDIRECTS,
      file: { path: file, maxBytes: MAX_BYTES },
    });
  } catch (error) {
    signal.throwIfAborted();
    throw new LinkProblem(
      DOWNLOAD_ERRORS[error.code] ??
        "This link could not be opened. Check it and try again."
    );
  }
  if (!answer.ok)
    throw new LinkProblem(
      `The website did not give this page (error ${answer.status}). Check that the link opens without signing in.`
    );
}

/** The name of a paper, from its page on arXiv. */
async function paperTitle(id, signal, fetchPage) {
  try {
    const page = await fetchPage(`https://arxiv.org/abs/${id}`, { signal });
    const [, title] =
      /<meta name="citation_title" content="([^"]{3,300})"/.exec(
        await page.text()
      ) ?? [];
    return title
      ?.replace(/&#39;|&#x27;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, "&");
  } catch {
    signal.throwIfAborted();
    return null;
  }
}

const fileNameOf = (title) =>
  `${title
    .replace(/[\\/:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 110)}.pdf`;

/** The source of this workspace whose record passes the test, or null. */
async function existing(workspace, test) {
  const { Document } = require("../../../models/documents");
  const { safeJsonParse } = require("../../http");
  for (const row of await Document.forWorkspace(workspace.id))
    if (test(safeJsonParse(row.metadata, {}) ?? {})) return row.docpath;
  return null;
}

/** Saves a PDF with its original, so that a page can be opened, and makes it searchable. */
async function savePdf(job, file, title) {
  const { sidecarJson } = require("../config");
  const {
    embedAtlasDocument,
    ensureSidecarWorkspace,
    parseAtlasDocUrl,
    writeAtlasDocumentJson,
  } = require("../documents");
  const { checkReading } = require("../readableText");
  const { queueTopics } = require("../topics");
  const { purgeDocument } = require("../../files/purgeDocument");
  const { workspace, userId } = job;
  const { slug } = workspace;
  await ensureSidecarWorkspace(slug, workspace.name);
  const { ok, data, error } = await sidecarJson("/ingest/file", {
    method: "POST",
    body: {
      workspace: slug,
      prefer_parser: "auto",
      filename: fileNameOf(title),
      content_base64: fs.readFileSync(file).toString("base64"),
    },
    timeoutMs: 600_000,
  });
  if (!ok || !data) {
    console.error("[Atlas] A PDF from a link:", error);
    throw new LinkProblem("Atlas could not read this PDF.");
  }
  const twin = await existing(
    workspace,
    ({ url }) => parseAtlasDocUrl(url).atlasSha256 === data.sha256
  );
  if (twin) return twin;
  const reading = checkReading(data.markdown);
  const markdown = String(data.markdown ?? "").trim();
  if (!reading.readable || !markdown)
    throw new LinkProblem(
      `The PDF was saved, but Atlas cannot read it: ${reading.notice ?? "it has no text."}`
    );
  const stored = data.stored_filename || data.original_filename;
  const originalUrl = `/api/atlas/originals/${encodeURIComponent(slug)}/${encodeURIComponent(stored)}`;
  const written = writeAtlasDocumentJson({
    workspaceSlug: slug,
    title: data.original_filename || stored,
    markdown,
    docAuthor: data.parser_used || "Atlas ICM",
    docSource: `Atlas ICM Original (${data.original_filename})`,
    chunkSource: originalUrl,
    atlasMeta: {
      atlasSourceId: data.source_id,
      atlasStoredFilename: stored,
      atlasOriginalUrl: originalUrl,
      atlasDocType: "pdf",
      atlasPageCount: data.page_count ?? null,
      atlasSha256: data.sha256,
    },
  });
  job.step = `Making ${data.page_count ?? "its"} pages searchable`;
  const { embedded } = await embedAtlasDocument(
    workspace,
    written.location,
    userId
  );
  if (!embedded) {
    await purgeDocument(written.location);
    throw new LinkProblem("Atlas could not make this PDF searchable.");
  }
  queueTopics(workspace, data.source_id);
  return written.location;
}

const NO_CAPTIONS = /transcri|caption/i;

/** A page or a video, read by the part of Atlas that reads links. */
async function savePage(job, address, isVideo) {
  const { CollectorApi } = require("../../collectorApi");
  const { embedAtlasDocument } = require("../documents");
  const { purgeDocument } = require("../../files/purgeDocument");
  const collector = new CollectorApi();
  if (!(await collector.online()))
    throw new LinkProblem(
      "The part of Atlas that reads links does not run. Restart Atlas and try again."
    );
  const { success, reason, documents } = await collector.processLink(address);
  if (!success || !documents?.length) {
    console.error("[Atlas] A link was not read:", reason);
    throw new LinkProblem(
      isVideo
        ? NO_CAPTIONS.test(reason ?? "")
          ? "This video has no captions that Atlas can read. Choose “Video link” under Add source: then Atlas downloads the video and listens to it."
          : "YouTube did not give this video. Check that the link opens without signing in, then try again."
        : "Atlas found no text to read on this page."
    );
  }
  const [{ location }] = documents;
  const { embedded } = job.stop.signal.aborted
    ? {}
    : await embedAtlasDocument(job.workspace, location, job.userId);
  if (!embedded) {
    await purgeDocument(location);
    job.stop.signal.throwIfAborted();
    throw new LinkProblem(
      "Atlas could not make this page searchable. Nothing was saved."
    );
  }
  return location;
}

const realSteps = { fetchPage: publicFetch, savePdf, savePage, existing };

/** @returns {Promise<{docpath: string}|{isSound: true}>} */
async function add(job) {
  const { workspace, steps } = job;
  const { signal } = job.stop;
  const url = new URL(job.address);
  const videoId = videoIdOf(url);
  if (videoId) {
    job.step = "Getting the words of the video";
    const isSame = ({ chunkSource }) =>
      /^youtube:\/\//.test(chunkSource ?? "") &&
      URL.canParse(chunkSource.slice(10)) &&
      videoIdOf(new URL(chunkSource.slice(10))) === videoId;
    return {
      docpath:
        (await steps.existing(workspace, isSame)) ??
        (await steps.savePage(
          job,
          `https://www.youtube.com/watch?v=${videoId}`,
          true
        )),
    };
  }
  if (SOUND.test(url.pathname)) return { isSound: true };

  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-link-"));
  try {
    job.step = "Opening the link";
    const paper = paperOf(url);
    const file = path.join(folder, "download");
    await download(
      paper ? `https://arxiv.org/pdf/${paper}` : job.address,
      file,
      signal,
      steps.fetchPage
    );
    const kind = kindOf(file);
    if (kind === "sound") return { isSound: true };
    if (kind === "page")
      return { docpath: await steps.savePage(job, job.address, false) };
    const title =
      (paper && (await paperTitle(paper, signal, steps.fetchPage))) ||
      decodeURIComponent(url.pathname.split("/").pop() || "")
        .replace(/\.pdf$/i, "")
        .trim() ||
      url.hostname;
    Object.assign(job, { title, step: "Reading the pages of the PDF" });
    signal.throwIfAborted();
    return { docpath: await steps.savePdf(job, file, title) };
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * Starts to add what a link leads to.
 * @param {(added: {docpath: string}) => void} request.onAdded - called when it is a source of the workspace
 */
function addLink(
  { workspace, userId = null, address, onAdded = () => {} },
  steps = {}
) {
  const job = {
    id: crypto.randomUUID(),
    workspace,
    userId,
    address,
    title: null,
    status: "adding",
    step: "Opening the link",
    stop: new AbortController(),
    steps: { ...realSteps, ...steps },
  };
  adding.set(job.id, job);
  job.work = add(job)
    .then(({ docpath, isSound }) => {
      if (isSound) return Object.assign(job, { status: "sound", step: null });
      Object.assign(job, { status: "added", step: null, docpath });
      onAdded({ docpath });
      adding.delete(job.id);
    })
    .catch((error) => {
      const isStopped = job.stop.signal.aborted;
      if (!isStopped) console.error("[Atlas] A link:", error.message);
      Object.assign(job, {
        status: isStopped ? "stopped" : "failed",
        step: null,
        error: isStopped
          ? null
          : error instanceof LinkProblem
            ? error.message
            : "This link could not be added. Try again.",
      });
      if (isStopped) adding.delete(job.id);
    });
  setTimeout(() => {
    if (job.status !== "adding") adding.delete(job.id);
  }, KEEP_ENDED_MS).unref();
  return job;
}

const shown = ({ id, title, address, status, step, error }) => ({
  id,
  title: title ?? address,
  address,
  status,
  step: step ?? null,
  error: error ?? null,
  progress: null,
  secondsLeft: null,
});

const listLinks = (workspace) =>
  [...adding.values()]
    .filter((job) => job.workspace.id === workspace.id)
    .map(shown);

/** Stops a link, or takes an ended one out of the list. */
function removeLink(workspace, id) {
  const job = adding.get(id);
  if (job?.workspace.id !== workspace.id) return false;
  job.stop.abort();
  adding.delete(id);
  return true;
}

module.exports = { addLink, listLinks, removeLink, videoIdOf };
