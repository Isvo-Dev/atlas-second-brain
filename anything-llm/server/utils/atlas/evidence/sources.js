/** Reads the sources of one workspace, and only of that one. */
const { SearchableText } = require("./text");

const fail = (code, message) => Object.assign(new Error(message), { code });

/** Loaded on first use, so that the checks can be tested without a database. */
const atlas = {
  documents: (workspaceId) =>
    require("../../../models/documents").Document.forWorkspace(workspaceId),
  file: (docpath) => require("../../files").fileData(docpath),
};

/**
 * An address without what only tracks or decorates it, or null when it is no web address.
 * @param {string} link
 * @returns {string|null}
 */
function canonicalLink(link) {
  if (typeof link !== "string" || !URL.canParse(link)) return null;
  const url = new URL(link);
  if (!/^https?:$/.test(url.protocol)) return null;
  const host = url.host.replace(/^(www|m)\./, "");
  let path = url.pathname.replace(/\/+$/, "");
  const video =
    host === "youtu.be"
      ? path.slice(1)
      : host === "youtube.com" &&
        (url.searchParams.get("v") ||
          path.match(/^\/(?:shorts|embed|live)\/([^/]+)/)?.[1]);
  if (video) return `youtube.com/watch?v=${video}`;
  if (host === "arxiv.org")
    path = path
      .replace(/^\/pdf\//, "/abs/")
      .replace(/\.pdf$/, "")
      .replace(/v\d+$/, "");
  const query = [...url.searchParams]
    .filter(([name]) => !/^(utm_.*|fbclid|gclid)$/i.test(name))
    .map((pair) => pair.map(encodeURIComponent).join("="))
    .sort()
    .join("&");
  return `${host}${path}${query ? `?${query}` : ""}`;
}

function describe(row) {
  let metadata = {};
  try {
    metadata = JSON.parse(row.metadata) ?? {};
  } catch {
    // The document is still listed, under its file name.
  }
  const origin = String(metadata.chunkSource ?? "").replace(
    /^(?:link|youtube):\/\//,
    ""
  );
  const link = [origin, metadata.url].find((l) => canonicalLink(l)) ?? null;
  return {
    // A saved note is written from the sources, so it is never a source of its own right.
    note:
      Boolean(metadata.atlasNoteId) ||
      metadata.atlasDocType === "note" ||
      /^atlas-note:\/\//.test(metadata.chunkSource ?? ""),
    docId: row.docId,
    docpath: row.docpath,
    title: String(metadata.title || row.filename || ""),
    link,
    published: metadata.published ?? null,
  };
}

/**
 * The sources of a workspace. Texts are read only when they are needed.
 * @param {number} workspaceId - from the server's own lookup of the open workspace, never from a request
 * @param {typeof atlas} deps
 */
async function workspaceSources(workspaceId, deps = atlas) {
  if (!Number.isInteger(workspaceId) || workspaceId < 1)
    throw fail("NO_WORKSPACE", "The check needs one workspace.");
  const rows = await deps.documents(workspaceId);
  const list = rows
    .filter((row) => row.workspaceId === workspaceId)
    .map(describe);
  const texts = new Map();
  /** The text of a source as it was saved. A file that is gone or damaged counts as empty. */
  const raw = async (source) => {
    const data = await Promise.resolve()
      .then(() => deps.file(source.docpath))
      .catch(() => null);
    return data?.pageContent;
  };
  /** The searchable text of a source. With `keep: false` it leaves the memory again after use. */
  const load = async (source, { keep = true } = {}) => {
    if (texts.has(source)) return texts.get(source);
    const text = new SearchableText(await raw(source));
    if (keep) texts.set(source, text);
    return text;
  };
  return { list, load, raw };
}

module.exports = { atlas, workspaceSources, canonicalLink, fail };
