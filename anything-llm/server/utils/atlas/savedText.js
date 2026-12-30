/**
 * The saved text of sources that have no original file in the vault, such as
 * an article added by link: its web address, its first sentences and the whole
 * text for the reader.
 */
const { Document } = require("../../models/documents");
const { fileData } = require("../files");
const { safeJsonParse } = require("../http");
const { readableAddress } = require("./readableAddress");
const { recordedAddresses } = require("./linkAddress");
const { shownAddress } = require("./shownAddress");

/** What the collector writes when a source has no description of its own. */
const NO_DESCRIPTION = /^(no description found\.?|unknown)$/i;

/**
 * The page a source was read from, or null. Whoever adds a document can write
 * this address, so it is only for a link that a person clicks.
 * @param {string} chunkSource - eg: "link://https://example.com/page"
 * @returns {{address: string, keyRemoved: boolean}|null}
 */
function pageAddress(chunkSource) {
  const address = /^(?:link|youtube):\/\/(https?:\/\/.*)$/is.exec(chunkSource);
  return address && shownAddress(address[1]);
}

/** The description of a source, or "" when it only says that there is none. */
function realDescription(description) {
  const text = typeof description === "string" ? description.trim() : "";
  return NO_DESCRIPTION.test(text) ? "" : text;
}

/** Older links were saved with a file name as title, eg: "www.example.com_page.html". */
const isFileName = (title, address) =>
  Boolean(address) &&
  Boolean(title?.startsWith(new URL(address).hostname)) &&
  title.endsWith(".html");

/** The title to show. */
const shownTitle = (title, address) =>
  isFileName(title, address) ? readableAddress(address) : title;

/** Whether a source is a web page, and not a file or video behind a link. */
const isArticle = (filename, title, address) =>
  Boolean(address) &&
  (filename.startsWith("url-") || isFileName(title, address));

/** The date a page stated. Older sources have the day they were added here, in another form. */
const statedDate = (published) =>
  /^\d{4}(-\d{2}){0,2}(T|$)/.test(published) ? published : null;

/** Markdown as plain words, for a preview. Do this before cutting, or half a link is left. */
const plainWords = (markdown) =>
  markdown
    // A preview needs only the beginning of a long text.
    .slice(0, 10_000)
    .replace(/^\s*(```|~~~).*$/gm, "")
    .replace(/!\[[^\]]*\]\((?:[^()]|\([^()]*\))*\)/g, "")
    .replace(/\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, "$1")
    .replace(/<(https?:[^>\s]+)>/g, "$1")
    .replace(/^[ \t|:-]*---[ \t|:-]*$/gm, "")
    .replace(/^[ \t]*\|(.*)\|[ \t]*$/gm, (_row, cells) =>
      cells.replace(/\|/g, " ")
    )
    .replace(/^[\s>]*(#{1,6}|[-*+]|\d+[.)])\s+(\[[ x]\]\s+)?/gim, "")
    .replace(/^\s*>+\s?/gm, "")
    .replace(/(\*\*|__|~~|`)(?=\S)(.+?)(?<=\S)\1/g, "$2")
    .replace(/(?<![\w*])([*_])(?=\S)(.+?)(?<=\S)\1(?![\w*])/g, "$2")
    .replace(/\\([\\`*_{}[\]()#+.!|>~-])/g, "$1")
    .trim();

/** The text saved for a row of workspace_documents, or "" when it is gone. */
async function savedText(document) {
  try {
    const { pageContent } = (await fileData(document.docpath)) ?? {};
    return typeof pageContent === "string" ? pageContent : "";
  } catch {
    return "";
  }
}

/**
 * Looks only among the documents of this workspace, before any file is read.
 * @param {{id: number}} workspace
 * @param {string} filename
 * @param {string} [docId] - decides when it is given, because two notes can have one file name
 * @returns {Promise<{title: string, text: string, webAddress: string|null, docType: "article"|null, published: string|null}|null>}
 */
async function readSavedText(workspace, filename, docId) {
  if (docId !== undefined && (typeof docId !== "string" || !docId)) return null;
  const document = await Document.get({
    workspaceId: workspace.id,
    ...(docId === undefined ? { filename } : { docId }),
  });
  const text = document && (await savedText(document));
  if (!text) return null;
  const meta = safeJsonParse(document.metadata, {}) || {};
  const page = pageAddress(meta.chunkSource);
  const address = page?.address ?? null;
  const recorded = recordedAddresses()(meta.id);
  const shown = page ?? recorded;
  return {
    title: shownTitle(meta.title, address) || document.filename,
    text,
    webAddress: shown?.address ?? null,
    keyRemoved: Boolean(shown?.keyRemoved || recorded?.keyRemoved),
    docType: isArticle(document.filename, meta.title, address)
      ? "article"
      : null,
    published: statedDate(meta.published),
    ...(docId !== undefined && { filename: document.filename }),
  };
}

module.exports = {
  pageAddress,
  realDescription,
  shownTitle,
  isArticle,
  plainWords,
  savedText,
  readSavedText,
};
