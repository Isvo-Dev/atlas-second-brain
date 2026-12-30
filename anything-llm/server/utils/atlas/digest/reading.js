/**
 * What the digest reads: the saved text of a source, cut into segments that know their page or time, and parts of
 * segments that fit into the model. And the check that a passage really stands in the text.
 */
const MIN_WORDS = 60;
// Bytes, because other scripts need more tokens for each character.
const PART_BYTES = 11_000;
// A very long source is read in larger parts, or it takes too long.
const LARGE_PART_BYTES = 18_000;
const MANY_PARTS = 30;
const SMALL_PART_BYTES = 600;
const FEW_PARTS = 8;
const SHORTEST_QUOTE = 4;
// A small model changes a sign or a word when it copies. More than this, and it is another sentence.
const SAME = 0.85;

const PAGE = /<!--\s*page:\s*(\d+)\s*-->/gi;
// "[4:05] text", "[1:04:05] text", and from the video reader "[12.0s-15.5s] text" or "[visual 3.0s] text"
const CLOCK_LINE = /^\[(?:(\d+):)?(\d{1,3}):(\d{2})\]\s+(.*)$/;
const SECONDS_LINE =
  /^\[(?:visual )?(\d+(?:\.\d+)?)s(?:\s*-\s*\d+(?:\.\d+)?s)?\]\s+(.*)$/;

const bytes = (text) => Buffer.byteLength(text, "utf8");
const wordsIn = (text) => text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0;

function timedLine(line) {
  const clock = CLOCK_LINE.exec(line);
  if (clock)
    return {
      moment:
        Number(clock[1] ?? 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3]),
      text: clock[4],
    };
  const seconds = SECONDS_LINE.exec(line);
  return seconds
    ? { moment: Math.floor(Number(seconds[1])), text: seconds[2] }
    : null;
}

function readPages(text) {
  const marks = [...text.matchAll(PAGE)];
  return marks.map((mark, i) => ({
    page: Number(mark[1]),
    moment: null,
    text: text
      .slice(mark.index + mark[0].length, marks[i + 1]?.index ?? text.length)
      .trim(),
  }));
}

/** The lines with a time. A line without one belongs to the line before it. */
function readTimes(text) {
  const segments = [];
  for (const line of text.split(/\r?\n/)) {
    const timed = timedLine(line);
    if (timed) segments.push({ page: null, ...timed });
    else if (segments.length && line.trim() && !/^#{1,6}\s/.test(line))
      segments.at(-1).text += ` ${line.trim()}`;
  }
  return segments;
}

/** A web page as a person reads it: without pictures, addresses and signs for bold. */
const withoutMarks = (text) =>
  text
    .replace(/!\[[^\]]*\]\((?:[^()\s]|\([^()]*\)|\s)*\)/g, "")
    .replace(/\[([^\]]+)\]\((?:[^()\s]|\([^()]*\)|\s)*\)/g, "$1")
    .replace(/\*\*|__/g, "");

/**
 * @param {string} text - the saved text of a source
 * @returns {{kind: "pages"|"times"|"text", segments: {page: number|null, moment: number|null, text: string}[], unread: number[], references?: number[]}}
 *   unread: the pages without any text, such as a picture of a page. references: the pages with only a list of other works
 */
function readSegments(text) {
  const pages = readPages(text);
  if (pages.length) {
    const own = withoutReferences(pages);
    return {
      kind: "pages",
      segments: own.filter((page) => wordsIn(page.text)),
      references: pages
        .filter(({ text }, i) => wordsIn(text) && !wordsIn(own[i].text))
        .map(({ page }) => page),
      unread: pages
        .filter((page) => !wordsIn(page.text))
        .map(({ page }) => page),
    };
  }
  const times = readTimes(text);
  if (times.length >= 3) return { kind: "times", segments: times, unread: [] };
  return {
    kind: "text",
    segments: withoutMarks(text)
      .split(/\n\s*\n/)
      .map((part) => ({ page: null, moment: null, text: part.trim() }))
      .filter((part) => wordsIn(part.text)),
    unread: [],
  };
}

const REFERENCE = /^\s*(?:\[\d{1,4}\]|\d{1,3}\.)\s+\p{Lu}/u;

/** A page that holds only a list of other works. Its titles are not what this source says. */
function isReferences({ text }) {
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  const entries = lines.filter((line) => REFERENCE.test(line)).length;
  const years = text.match(/\b(?:19|20)\d{2}\b/g)?.length ?? 0;
  return entries >= 8 && entries >= lines.length * 0.12 && years >= entries / 2;
}

const LIST_TITLE =
  /^[#*\s\d.]*(?:references|bibliography|literature|works cited|literature cited)[*:\s]*$/im;
const AFTER_LIST =
  /^[#*\s\d.]*(?:appendix|appendices|annex|supplementary|supplemental|acknowledge?ments?)\b/im;

/** Entries of a list of other works that has no numbers: a year in almost every one. */
const isDense = (text) =>
  (text.match(/\b(?:19|20)\d{2}\b/g)?.length ?? 0) >=
  Math.max(3, wordsIn(text) / 45);

/** The pages with only what this source says itself: the list of other works at the end is cut off, also in the middle of a page. */
function withoutReferences(pages) {
  let inList = false;
  return pages.map((page) => {
    if (isReferences(page) && !LIST_TITLE.test(page.text))
      return { ...page, text: "" };
    let { text } = page;
    let before = "";
    if (!inList) {
      const title = LIST_TITLE.exec(text);
      if (!title) return page;
      before = text.slice(0, title.index);
      text = text.slice(title.index + title[0].length);
    }
    const next = AFTER_LIST.exec(text);
    const list = next ? text.slice(0, next.index) : text;
    // Two columns: what stands under the title can be the text of the source.
    if (wordsIn(list) > 20 && !isDense(list)) {
      inList = false;
      return page;
    }
    inList = !next;
    return { ...page, text: `${before}${next ? text.slice(next.index) : ""}` };
  });
}

/** One segment that is longer than a part, cut between words. */
function* pieces(segment, most) {
  let text = "";
  let size = 0;
  for (const unit of segment.text.match(/\S{1,400}\s*/gu) ?? []) {
    const more = bytes(unit);
    if (text && size + more > most) {
      yield { ...segment, text };
      text = "";
      size = 0;
    }
    text += unit;
    size += more;
  }
  if (text) yield { ...segment, text };
}

/** Every segment ends up in one part. A short source gets small parts: each gives a few points, so its end counts as well. */
function splitParts(segments) {
  const size = segments.reduce((sum, { text }) => sum + bytes(text), 0);
  const most =
    size > MANY_PARTS * PART_BYTES
      ? LARGE_PART_BYTES
      : Math.min(PART_BYTES, Math.max(SMALL_PART_BYTES, size / FEW_PARTS));
  const parts = [];
  let used = Infinity;
  for (const segment of segments)
    for (const piece of pieces(segment, Math.max(most, PART_BYTES))) {
      const more = bytes(piece.text) + 12;
      if (used + more > most) {
        parts.push([]);
        used = 0;
      }
      parts.at(-1).push(piece);
      used += more;
    }
  return parts;
}

// ---------------------------------------------------------------- is it really there?

/** The words of a text with their places. A word that is cut at the end of a line is one word. */
function wordsOf(text) {
  return [
    ...text.matchAll(/[\p{L}\p{N}]+(?:-\s*\n\s*(?=\p{Ll})[\p{L}\p{N}]+)?/gu),
  ].map((match) => ({
    key: match[0]
      .replace(/-\s*\n\s*/, "")
      .normalize("NFKC")
      .toLowerCase(),
    start: match.index,
    end: match.index + match[0].length,
  }));
}

/** Where the words of a quotation stand one after the other in a list of words, or -1. */
function placeOf(quote, words) {
  const exact = words.findIndex(
    (_word, at) =>
      at + quote.length <= words.length &&
      quote.every((key, i) => words[at + i].key === key)
  );
  if (exact >= 0) return exact;
  if (quote.length < 6) return -1;
  const wanted = new Map();
  for (const key of quote) wanted.set(key, (wanted.get(key) ?? 0) + 1);
  let best = { shared: 0, at: -1 };
  for (let at = 0; at + quote.length <= words.length; at += 1) {
    const left = new Map(wanted);
    let shared = 0;
    for (let i = 0; i < quote.length; i += 1) {
      const count = left.get(words[at + i].key) ?? 0;
      if (count) {
        shared += 1;
        left.set(words[at + i].key, count - 1);
      }
    }
    if (shared > best.shared) best = { shared, at };
  }
  return best.shared / quote.length >= SAME ? best.at : -1;
}

/** Numbers as they are written, without the signs between thousands: "140,000" and "140.000" are the same. */
const numbersIn = (text) =>
  (text.match(/\d+(?:[.,\u00a0' ]\d{3})*(?:[.,]\d+)?/g) ?? []).map((number) =>
    number.replace(/[.,\u00a0' ]/g, "")
  );

const NEAR = 350;

/** A passage with the sentences beside it. Only this can prove a point, and not something else on the same page. */
function aroundOf(segments, first, last) {
  const texts = segments.map(({ text }) => text);
  const starts = texts.map((_text, i) =>
    texts.slice(0, i).reduce((sum, text) => sum + text.length + 1, 0)
  );
  return texts
    .join(" ")
    .slice(
      Math.max(0, starts[first.index] + first.start - NEAR),
      starts[last.index] + last.end + NEAR
    )
    .replace(/\s+/g, " ");
}

/**
 * Looks a passage up in the segments of a part. What comes back is the text of the source, and not what the model wrote.
 * @returns {{quote: string, page: number|null, moment: number|null, around: string}|null}
 */
function findPassage(quote, segments) {
  const wanted = wordsOf(String(quote ?? "")).map(({ key }) => key);
  if (wanted.length < SHORTEST_QUOTE) return null;
  const words = segments.flatMap((segment, index) =>
    wordsOf(segment.text).map((word) => ({ ...word, index }))
  );
  const at = placeOf(wanted, words);
  if (at < 0) return null;
  const [first, last] = [words[at], words[at + wanted.length - 1]];
  const { text, page, moment } = segments[first.index];
  // Only the part in the first segment, so that the screen can mark it.
  const end = first.index === last.index ? last.end : text.length;
  return {
    quote: text.slice(first.start, end).replace(/\s+/g, " ").trim(),
    page,
    moment,
    around: aroundOf(segments, first, last),
  };
}

/** Whether every number of a sentence also stands in the text. */
function numbersStand(sentence, text) {
  const there = new Set(numbersIn(text));
  return numbersIn(sentence).every((number) => there.has(number));
}

module.exports = {
  MIN_WORDS,
  findPassage,
  numbersIn,
  numbersStand,
  readSegments,
  splitParts,
  wordsIn,
};
