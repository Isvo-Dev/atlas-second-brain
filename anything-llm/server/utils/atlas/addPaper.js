const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { paced } = require("./internetSearch/helpers");

const MAX_BYTES = 40 * 1024 * 1024;
const DOWNLOAD_MS = 5 * 60_000;
const READ_MS = 10 * 60_000;
// arXiv asks programs for one request every three seconds.
const inTurn = paced(3000);
// Two papers at once must not both make the folder of a new workspace.
let folderMade = Promise.resolve();

/** The address of the paper itself for the page of a paper on arXiv, or null. */
function arxivPaper(address) {
  const id =
    /^https?:\/\/(?:www\.|export\.)?arxiv\.org\/(?:abs|pdf)\/((?:[a-z-]+(?:\.[A-Z]{2})?\/)?[\d.]+(?:v\d+)?)(?:\.pdf)?\/?$/.exec(
      address
    )?.[1];
  return id
    ? {
        page: `https://arxiv.org/abs/${id}`,
        file: `https://arxiv.org/pdf/${id}`,
      }
    : null;
}

/** A name for the file that every system takes. */
const fileName = (title) =>
  `${title
    .replace(/[\\/:*?"<>|\p{Cc}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120)
    .replace(/[. ]+$/, "")}.pdf`;

/**
 * Saves a whole paper from arXiv as a PDF with its pages, just like a PDF that a
 * person adds, so that an answer can name the page.
 * @returns {Promise<{location: string, already: boolean, sourceId: string}>}
 */
async function savePaper(workspace, { page, file }, known, fetchPage) {
  const { sidecarJson, getOllamaUrl } = require("./config");
  const { Document } = require("../../models/documents");
  const { checkReading } = require("./readableText");
  const {
    ensureSidecarWorkspace,
    parseAtlasDocUrl,
    writeAtlasDocumentJson,
  } = require("./documents");

  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-paper-"));
  const target = path.join(folder, `${crypto.randomUUID()}.pdf`);
  let bytes;
  try {
    const { ok } = await inTurn(() =>
      fetchPage(file, {
        signal: AbortSignal.timeout(DOWNLOAD_MS),
        file: { path: target, maxBytes: MAX_BYTES },
      })
    );
    if (!ok) throw new Error("arXiv did not give the paper.");
    bytes = fs.readFileSync(target);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
  if (!bytes.subarray(0, 1024).includes("%PDF-"))
    throw new Error("This is not a PDF.");

  const { slug } = workspace;
  const title = known?.title || page.replace("https://", "");
  const making = folderMade.then(() =>
    ensureSidecarWorkspace(slug, workspace.name)
  );
  folderMade = making.catch(() => {});
  await making;
  const { ok, data, error } = await sidecarJson("/ingest/file", {
    method: "POST",
    body: {
      workspace: slug,
      prefer_parser: "auto",
      force_reparse: false,
      ollama_url: getOllamaUrl(),
      filename: fileName(title),
      content_base64: bytes.toString("base64"),
    },
    timeoutMs: READ_MS,
  });
  if (!ok || !data) throw new Error(error || "The paper could not be read.");
  if (!checkReading(data.markdown).readable)
    throw new Error("The paper has no text that Atlas can read.");

  for (const doc of await Document.forWorkspace(workspace.id)) {
    const { url } = JSON.parse(doc.metadata || "{}");
    if (parseAtlasDocUrl(url).atlasSha256 === data.sha256)
      return { already: true, location: doc.docpath, sourceId: data.source_id };
  }
  const stored = data.stored_filename || data.original_filename;
  const originalUrl = `/api/atlas/originals/${encodeURIComponent(slug)}/${encodeURIComponent(stored)}`;
  const { location } = writeAtlasDocumentJson({
    workspaceSlug: slug,
    title,
    markdown: String(data.markdown).trim(),
    description: known?.extract?.slice(0, 180) || "",
    docAuthor: known?.authors?.join(", ") || "arXiv",
    docSource: `Paper on arXiv (${page})`,
    chunkSource: originalUrl,
    atlasMeta: {
      atlasSourceId: data.source_id,
      atlasStoredFilename: stored,
      atlasOriginalUrl: originalUrl,
      atlasDocType: "pdf",
      atlasPageCount: data.page_count ?? null,
      atlasSha256: data.sha256,
      atlasThumbnailFilename:
        data.thumbnail_filename || data.metadata?.thumbnail_filename || "",
    },
  });
  return { already: false, location, sourceId: data.source_id };
}

module.exports = { arxivPaper, savePaper };
