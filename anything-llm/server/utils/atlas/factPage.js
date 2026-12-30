/**
 * The page a source button opens. A found passage says its page only when a page marker happens to stand in it, and it can run
 * over several pages. So the passage is looked up in the saved text of its source, and of its pages the one is taken whose
 * sentence shares most with the question and the answer. A podcast works the same way: there, every line has a time instead.
 */
const MARKER = /<!--\s*page:\s*(\d+)\s*-->/gi;
// "[4:05] text" and "- [1:04:05] text", at the start of a line.
const TIME = /^(?:- )?\[(?:(\d+):)?(\d{1,3}):(\d{2})\] /gm;
const READ_IN_FULL = "...continued on in source document...";
const HEADER = /^\s*<document_metadata>[\s\S]*?<\/document_metadata>\s*/;

const SHORT_SENTENCE = 40;
const LONGEST_SENTENCE = 600;

const hasMarker = (text) => String(text ?? "").search(MARKER) >= 0;

/** Numbers of any length, and the beginnings of longer words, so that "hour" also finds "hours". */
const tokensOf = (text) =>
  new Set(
    (text.toLowerCase().match(/\d+(?:[.,]\d+)*|\p{L}{4,}/gu) ?? []).map(
      (word) => word.slice(0, 5)
    )
  );

const pageOf = ([, page]) => Number(page);
const secondOf = ([, hours, minutes, seconds]) =>
  Number(hours ?? 0) * 3600 + Number(minutes) * 60 + Number(seconds);

/** The text of each page that a part of the full text covers. */
function pagesBetween(full, start, end, marker, numberOf) {
  const marks = [...full.matchAll(marker)].map((mark) => ({
    page: numberOf(mark),
    at: mark.index,
    from: mark.index + mark[0].length,
  }));
  return marks
    .map(({ page, from }, i) => ({
      page,
      text: full
        .slice(
          Math.max(from, start),
          Math.min(marks[i + 1]?.at ?? full.length, end)
        )
        .trim(),
    }))
    .filter(({ text }) => text);
}

/** Where a passage stands in the full text. Null when it is not in it, or stands there more than once. */
function findOnce(passage, full) {
  const text = String(passage ?? "")
    .replace(HEADER, "")
    .trim();
  // A source that was read in full is shown by its beginning, but all of it is behind the answer.
  if (text.endsWith(READ_IN_FULL)) {
    const start = full.indexOf(text.slice(0, -READ_IN_FULL.length));
    return start < 0 ? null : { start, end: full.length };
  }
  const start = text ? full.indexOf(text) : -1;
  if (start < 0 || full.indexOf(text, start + 1) >= 0) return null;
  return { start, end: start + text.length };
}

/** The pages of one passage, or none when it is not found. */
function locate(passage, full, marker = MARKER, numberOf = pageOf) {
  const place = findOnce(passage, full);
  return place
    ? pagesBetween(full, place.start, place.end, marker, numberOf)
    : [];
}

/** The pages with the sentence that fits best: more than one when they fit equally well, none when nothing fits. */
function bestPages(pages, { question, answer }) {
  const wanted = tokensOf(`${question ?? ""} ${answer ?? ""}`);
  const sentences = pages.flatMap(({ page, text }) =>
    text
      .split(/(?<=[.!?。])\s+|\n+/)
      .map((sentence) => ({ page, tokens: tokensOf(sentence) }))
  );
  // A word that is in every sentence tells nothing.
  const weight = (token) =>
    Math.log(
      sentences.length /
        sentences.filter(({ tokens }) => tokens.has(token)).length
    );
  const weights = new Map();
  const best = new Map();
  for (const { page, tokens } of sentences) {
    let score = 0;
    for (const token of tokens) {
      if (!wanted.has(token)) continue;
      if (!weights.has(token)) weights.set(token, weight(token));
      score += weights.get(token);
    }
    best.set(page, Math.max(best.get(page) ?? 0, score));
  }
  const top = Math.max(0, ...best.values());
  return top ? [...best.keys()].filter((page) => best.get(page) === top) : [];
}

/**
 * @param {string[]} passages - the found passages of one source
 * @param {string} full - its saved text, with page markers
 * @param {{question: string, answer: string}} about
 * @returns {{first: number, last: number}|null}
 */
function pagesOf(passages, full, about) {
  const located = passages
    .map((passage) => locate(passage, full).filter(({ page }) => page >= 1))
    .filter((pages) => pages.length);
  if (!located.length) return null;
  const pages = located.flat();
  if (pages.every(({ page }) => page === pages[0].page))
    return { first: pages[0].page, last: pages[0].page };
  const [page, ...others] = bestPages(pages, about);
  return page && !others.length ? { first: page, last: page } : null;
}

/**
 * The second of a recording at which the answer is said. When it is said more than once, it is the one in the passage that was
 * found first. When no line fits, it is where that passage starts. The summary has no times: when only that was found, the line is
 * looked up in the whole episode.
 * @returns {number|null}
 */
function momentOf(passages, full, about) {
  const located = passages
    .map((passage) => locate(passage, full, TIME, secondOf))
    .filter((lines) => lines.length);
  if (located.length)
    return bestPages(located.flat(), about)[0] ?? located[0][0].page;
  if (!passages.some((passage) => findOnce(passage, full))) return null;
  const all = pagesBetween(full, 0, full.length, TIME, secondOf);
  return bestPages(all, about)[0] ?? null;
}

/** The sentences of a text. A very short one, such as "In 14 days.", also takes the next, because it can stand in many places. */
function sentencesOf(text) {
  const sentences = [];
  let open = "";
  for (const part of text.split(/(?<=[.!?。])\s+|\n+/)) {
    open = [open, part.trim()].filter(Boolean).join(" ");
    if (open.length < SHORT_SENTENCE) continue;
    sentences.push(open);
    open = "";
  }
  return open ? [...sentences, open] : sentences;
}

/**
 * The sentence of a text without pages and times, such as an article, that a source button shows. When none fits, it is where
 * the passage starts that was found first.
 * @returns {string|null}
 */
function sentenceFor(passages, about) {
  const sentences = passages.flatMap((passage) =>
    sentencesOf(String(passage ?? "").replace(HEADER, ""))
  );
  const [best = 0] = bestPages(
    sentences.map((text, page) => ({ page, text })),
    about
  );
  return sentences[best]?.slice(0, LONGEST_SENTENCE) ?? null;
}

/** The saved text behind an entry of the search index, or behind a source that was read in full, which has no entry. */
async function savedText(vectorId, sourceId = null) {
  const { DocumentVectors } = require("../../models/vectors");
  const { Document } = require("../../models/documents");
  const { fileData } = require("../files");
  const [entry] = sourceId
    ? [{ docId: sourceId }]
    : await DocumentVectors.where({ vectorId }, 1);
  const document = entry && (await Document.get({ docId: entry.docId }));
  const data = document && (await fileData(document.docpath));
  if (!data) return null;
  // A meeting and the captions of a video have a time before every line as well.
  const isPodcast =
    /^youtube:\/\//.test(data.chunkSource ?? "") ||
    ["podcast", "meeting"].includes(
      require("./documents").parseAtlasDocUrl(data.url).atlasDocType
    );
  // Only the record knows where a file from a link, such as a PDF, came from.
  const { recordedAddresses } = require("./linkAddress");
  const webAddress = recordedAddresses()(data.id)?.address;
  return { key: entry.docId, text: data.pageContent, isPodcast, webAddress };
}

/**
 * Adds `pages` to each source of a text with pages: the page, or null when it is not certain. Null tells the button not to
 * guess one from the markers in the passage. A podcast gets `moment`, in seconds, instead. A source added by link also gets
 * its `webAddress`, without a key. A text without pages gets the `passage` that the reader marks. Only the sources already behind the answer are read.
 * @param {object[]} sources
 * @param {{question: string, answer: string}} about
 */
async function withPages(sources, about, read = savedText) {
  const keys = [];
  const bySource = new Map();
  for (const [i, { id, text, docId }] of sources.entries()) {
    try {
      const saved = id || docId ? await read(id, docId) : null;
      if (typeof saved?.text !== "string") continue;
      keys[i] = saved.key;
      const known = bySource.get(saved.key) ?? {
        full: saved.text,
        isPodcast: saved.isPodcast,
        webAddress: saved.webAddress,
        passages: [],
      };
      known.passages.push(text);
      bySource.set(saved.key, known);
    } catch (error) {
      // The answer matters more than the page.
      console.error("[Atlas] page of a source:", error.message);
    }
  }
  const places = new Map();
  for (const [key, { full, isPodcast, passages }] of bySource)
    places.set(
      key,
      isPodcast
        ? { moment: momentOf(passages, full, about) }
        : hasMarker(full) || passages.some(hasMarker)
          ? { pages: pagesOf(passages, full, about) }
          : { passage: sentenceFor(passages, about) }
    );
  return sources.map((source, i) => {
    const known = bySource.get(keys[i]);
    const { moment, pages = null, passage } = places.get(keys[i]) ?? {};
    if (known?.isPodcast)
      return {
        ...source,
        ...(moment === null ? {} : { moment }),
        ...(known.webAddress ? { webAddress: known.webAddress } : {}),
      };
    const hasPages = hasMarker(source.text) || hasMarker(known?.full);
    return {
      ...source,
      ...(hasPages ? { pages } : {}),
      ...(passage ? { passage } : {}),
      ...(known?.webAddress ? { webAddress: known.webAddress } : {}),
    };
  });
}

module.exports = { momentOf, pagesOf, sentenceFor, tokensOf, withPages };
