const {
  publicFetch,
  assertPublicUrl,
} = require("./internetSearch/publicFetch");
const { readBook } = require("./internetSearch/openLibraryCatalogue");
const { videoAddress } = require("./internetSearch/youtube");
const { arxivPaper, savePaper } = require("./addPaper");

// Several pages are read at once, but only one is put into the search store at a time: two writers could start the same table twice.
let lastStored = Promise.resolve();
function storeInTurn(work) {
  const stored = lastStored.then(work);
  lastStored = stored.catch(() => {});
  return stored;
}

/** A failure whose message may be shown to a person. */
class AddPageError extends Error {}

const READ_MS = 30_000;
const NOT_PUBLIC =
  "This address does not lead to the public internet, so Atlas did not open it.";
/** How the source of a page is called. The link reader leaves out a last slash as well. */
const sourceOf = (address) => `link://${address.replace(/\/$/, "")}`;

/**
 * Where an address leads, after all redirects. The link reader uses a browser,
 * which follows a redirect to a local address, so Atlas looks first.
 */
async function finalAddress(address, fetchPage) {
  try {
    const { url } = await fetchPage(address, {
      signal: AbortSignal.timeout(READ_MS),
      onlyAddress: true,
    });
    return url;
  } catch (error) {
    throw new AddPageError(
      error.code === "ADDRESS_BLOCKED"
        ? NOT_PUBLIC
        : "The page could not be reached. Open it in your browser to check it."
    );
  }
}

const ofOpenLibrary = (address) =>
  URL.canParse(address) &&
  /(^|\.)openlibrary\.org\.?$/.test(new URL(address).hostname);

/** A book as text for the Shelf: what the catalogue says about it, never the book itself. */
function bookText({ title, authors, date, firstSentence, subjects, url }) {
  return [
    `# ${title}`,
    authors.length && `Author: ${authors.join(", ")}`,
    date && `First published: ${date}`,
    subjects.length && `Subjects: ${subjects.slice(0, 40).join(", ")}`,
    firstSentence && `First sentence: ${firstSentence}`,
    `This is the entry of the book in the catalogue of Open Library (${url}), not the text of the book.`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Saves the catalogue entry of a book. No page of Open Library is opened. */
async function saveBook(workspace, address, fetchPage) {
  const { writeAtlasDocumentJson } = require("./documents");
  let book;
  try {
    book = await readBook(address, {
      signal: AbortSignal.timeout(READ_MS),
      fetchImpl: fetchPage,
    });
  } catch {
    throw new AddPageError(
      "Open Library did not answer, so the book was not added. Try again later."
    );
  }
  if (!book)
    throw new AddPageError(
      "Atlas adds books from the catalogue of Open Library, but opens no other page there."
    );
  return writeAtlasDocumentJson({
    workspaceSlug: workspace.slug,
    title: book.title,
    markdown: bookText(book),
    docAuthor: book.authors.join(", ") || "unknown",
    docSource: "Catalogue of Open Library",
    chunkSource: sourceOf(address),
  }).location;
}

const MIN_SUMMARY = 200;

/** Saves what the service said about a paper, when the paper itself cannot be read. */
function saveSummary(
  workspace,
  link,
  { title, authors, date, extract, source }
) {
  const { writeAtlasDocumentJson } = require("./documents");
  return writeAtlasDocumentJson({
    workspaceSlug: workspace.slug,
    title,
    markdown: [
      `# ${title}`,
      authors.length && `Author: ${authors.join(", ")}`,
      date !== "unknown" && `Published: ${date}`,
      `Summary: ${extract}`,
      `This is the summary of the paper from ${source}, not the text of the paper (${link}).`,
    ]
      .filter(Boolean)
      .join("\n\n"),
    docAuthor: authors.join(", ") || "unknown",
    docSource: `Summary from ${source}`,
    chunkSource: sourceOf(link),
  }).location;
}

/** Saves a web page, or a video of YouTube with its captions, with the link reader. */
async function savePage(link, { isVideo = false } = {}) {
  const { CollectorApi } = require("../collectorApi");
  const { purgeDocument } = require("../files/purgeDocument");
  const collector = new CollectorApi();
  if (!(await collector.online()))
    throw new AddPageError(
      "The part of Atlas that reads pages is not running. Restart Atlas and try again."
    );
  const {
    success,
    reason,
    documents = [],
    fetchedFrom = [],
  } = await collector.processLink(link, {}, {}, { withAddresses: true });
  if (!success || !documents.length)
    throw new AddPageError(
      isVideo
        ? "Atlas could not get the captions of this video, so it was not added. Not every video has them."
        : reason || "The page could not be read."
    );
  // Atlas made the address of a video itself, and it leads to YouTube only.
  if (isVideo) return documents[0].location;

  // The link reader refuses private addresses itself. This is the second lock:
  // a site can lead its browser elsewhere than it led the server before.
  try {
    if (!fetchedFrom.length) throw new Error("No address was reported.");
    for (const address of new Set(fetchedFrom)) await assertPublicUrl(address);
  } catch {
    for (const { location } of documents) await purgeDocument(location);
    throw new AddPageError(NOT_PUBLIC);
  }
  return documents[0].location;
}

/**
 * Reads a public web page with the link reader and puts it on the Shelf of a
 * workspace. A book of Open Library is saved from the catalogue instead, a
 * paper on arXiv as its PDF, and a video with its captions.
 * @param {{workspace: object, address: string, userId?: number|null, known?: object|null}} page - known: what a search said about it
 * @param {{fetchPage?: typeof publicFetch}} [options]
 * @returns {Promise<{already: boolean, note?: string}>} note: what the person should know about what was saved
 */
async function addPage(
  { workspace, address, userId = null, known = null },
  { fetchPage = publicFetch } = {}
) {
  const { Document } = require("../../models/documents");
  const { purgeDocument } = require("../files/purgeDocument");

  const video = videoAddress(address);
  const paper = arxivPaper(address);
  let note;
  const link =
    video ||
    paper?.page ||
    (ofOpenLibrary(address)
      ? address
      : await finalAddress(address, fetchPage).catch((error) => {
          // The summary of a paper is there without its publisher.
          if (known?.kind === "paper" && error.message !== NOT_PUBLIC)
            return address;
          throw error;
        }));
  const isThisPage = ({ metadata }) => {
    try {
      const { chunkSource, docSource } = JSON.parse(metadata);
      return (
        chunkSource === (video ? `youtube://${video}` : sourceOf(link)) ||
        (paper && docSource === `Paper on arXiv (${paper.page})`)
      );
    } catch {
      return false;
    }
  };
  const there = await Document.where({ workspaceId: workspace.id });
  if (there.some(isThisPage)) return { already: true };

  let sourceId = null;
  async function save() {
    if (ofOpenLibrary(link)) return await saveBook(workspace, link, fetchPage);
    if (video) return await savePage(video, { isVideo: true });
    if (paper)
      try {
        const saved = await savePaper(workspace, paper, known, fetchPage);
        if (saved.already) return null;
        sourceId = saved.sourceId;
        return saved.location;
      } catch (error) {
        console.error("[Atlas] The PDF was not added:", error.message);
        note =
          "Atlas could not get the whole paper. Only the web page with its summary was added.";
      }
    try {
      return await savePage(link);
    } catch (error) {
      if (known?.kind !== "paper" || known.extract.length < MIN_SUMMARY)
        throw error;
      note =
        "The publisher did not let Atlas read the paper, so Atlas added its summary.";
      return saveSummary(workspace, link, known);
    }
  }
  const location = await save();
  if (!location) return { already: true };
  const { embedded = [] } = await storeInTurn(() =>
    Document.addDocuments(workspace, [location], userId)
  );
  if (!embedded.includes(location)) {
    // Otherwise a copy that belongs to no workspace stays behind.
    await purgeDocument(location);
    throw new AddPageError(
      "The page was read, but Atlas could not make it searchable, so it was not added. Try again."
    );
  }
  if (sourceId) require("./topics").queueTopics(workspace, sourceId);
  return { already: false, ...(note && { note }) };
}

module.exports = { addPage, AddPageError, sourceOf };
