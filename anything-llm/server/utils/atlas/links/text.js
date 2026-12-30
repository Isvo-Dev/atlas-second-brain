/**
 * The parts of a source that can stand on one side of a link. Every part is an exact piece of the saved text, given by where it
 * starts and ends, so a passage can never be made up. What says nothing about the subject is left out: page headers and footers,
 * tables of contents, technical data of a video, lines that are only an address.
 */
const crypto = require("crypto");

/** Letters in a part: fewer say too little, and more hold several ideas. */
const SHORTEST = 40;
const LONGEST = 700;

const PAGE = /<!--\s*page:\s*(\d+)\s*-->/gi;
const COMMENT = /<!--[\s\S]*?-->/g;
const TIME =
  /\[(?:audio|visual)\s+(\d+(?:\.\d+)?)s?(?:\s*-\s*\d+(?:\.\d+)?s?)?\]/i;
/** Sections that Atlas itself writes into the text of a video or podcast. */
const TECHNICAL =
  /^#{1,6}\s+(?:Media Metadata|Topic Tags|Mentioned GitHub Repositories|Contents|Table of contents|תוכן(?: ה)?עניינים)\s*$/i;
const HEADING = /^#{1,6}\s/;
/** Sentences that Atlas writes into every video, whatever it is about. */
const TEMPLATE =
  /^Key takeaways and top lessons distilled|\*\*MEDIA-\d+ |^- \*\(n(?:o|one) /;
/** "Lending ........ 8" */
const CONTENTS_LINE = /(?:\.\s?){3,}\s*\d+\s*$/;

const lettersIn = (text) => (text.match(/\p{L}/gu) ?? []).length;
const sameLine = (line) =>
  line.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim();

/** The lines with the place where each starts. */
function linesOf(text) {
  const lines = [];
  let start = 0;
  for (const line of text.split("\n")) {
    lines.push({ start, end: start + line.length, text: line });
    start += line.length + 1;
  }
  return lines;
}

/** Lines that come back on several pages or in several places, such as a header with a page number. */
function repeatedLines(lines) {
  const count = new Map();
  for (const { text } of lines) {
    if (lettersIn(text) < 4 || /<!--/.test(text)) continue;
    const key = sameLine(text);
    count.set(key, (count.get(key) ?? 0) + 1);
  }
  const enough = lines.some(({ text }) => /<!--\s*page:/i.test(text)) ? 2 : 3;
  return new Set([...count].filter(([, n]) => n >= enough).map(([key]) => key));
}

function frontMatterEnd(text) {
  const match = /^---\r?\n[\s\S]*?\n---[^\n]*\n/.exec(text);
  return match ? match[0].length : 0;
}

/** Where a long piece is cut: after a sentence, or else at the end of a line, or else between two words. */
function cutsIn(text) {
  const cuts = [];
  let from = 0;
  while (text.length - from > LONGEST) {
    const window = text.slice(from, from + LONGEST);
    const ends = [/[.!?。]["'”’)\]]*\s+/g, /\n/g, /\s+/g].map((mark) => {
      const last = [...window.matchAll(mark)].at(-1);
      return last ? last.index + last[0].length : 0;
    });
    const at = ends.find((end) => end > SHORTEST) ?? LONGEST;
    cuts.push(from + at);
    from += at;
  }
  return cuts;
}

/**
 * @param {string} full - the saved text of a source
 * @returns {{start: number, end: number, text: string}[]} in the order of the text; `text` is exactly that piece
 */
function partsOf(full) {
  const text = String(full ?? "");
  const lines = linesOf(text);
  const repeated = repeatedLines(lines);
  const skipTo = frontMatterEnd(text);
  const pieces = [];
  let open = null;
  let technical = false;
  const close = () => {
    if (open) pieces.push(open);
    open = null;
  };
  for (const line of lines) {
    if (line.start < skipTo) continue;
    const bare = line.text.replace(COMMENT, "").trim();
    const heading = HEADING.test(bare);
    if (heading) technical = TECHNICAL.test(bare);
    // A comment is a page marker: what stands after it is on another page.
    if (!bare || heading || technical) {
      close();
      continue;
    }
    if (
      repeated.has(sameLine(bare)) ||
      CONTENTS_LINE.test(bare) ||
      TEMPLATE.test(bare)
    ) {
      close();
      continue;
    }
    // What was said and what was seen keep their own time, a few lines at a time.
    if (open && TIME.test(bare) && line.end - open.start > LONGEST / 2) close();
    open = open
      ? { start: open.start, end: line.end }
      : { start: line.start, end: line.end };
  }
  close();

  return pieces
    .flatMap(({ start, end }) => {
      const cuts = cutsIn(text.slice(start, end)).map((at) => start + at);
      return [start, ...cuts].map((from, i) => ({
        start: from,
        end: cuts[i] ?? end,
      }));
    })
    .map(({ start, end }) => {
      const piece = text.slice(start, end);
      const from = start + (piece.length - piece.trimStart().length);
      return { start: from, end: from + piece.trim().length };
    })
    .map(({ start, end }) => ({ start, end, text: text.slice(start, end) }))
    .filter(({ text }) => {
      const words = text.replace(/https?:\/\/\S+/g, "");
      const letters = lettersIn(words);
      return letters >= SHORTEST && letters >= words.length * 0.5;
    });
}

/** Where a place in the text stands for a person: a page, a time, or nothing. */
function placeOf(full, start, end = start) {
  let page = null;
  for (const mark of full.matchAll(PAGE)) {
    if (mark.index > start) break;
    page = Number(mark[1]);
  }
  if (page) return { page };
  // A time stands before the first of several sentences, so the last one before this place in the same paragraph counts too.
  const from = Math.max(
    ...[...full.slice(0, start).matchAll(/\r?\n[ \t]*\r?\n/g)]
      .slice(-1)
      .map((gap) => gap.index + gap[0].length),
    0
  );
  const all = new RegExp(TIME.source, "gi");
  const before = [...full.slice(from, start).matchAll(all)].at(-1);
  const inside = TIME.exec(full.slice(start, end));
  const time = inside?.index === 0 ? inside : before ?? inside;
  return time ? { time: Number(time[1]) } : null;
}

/** The passage as a person reads it: without the signs that only a program needs. */
const readable = (text) =>
  text
    .replace(COMMENT, " ")
    .replace(new RegExp(TIME.source, "gi"), " ")
    .replace(/^[ \t]*[-*>][ \t]+:?\s*/gm, "")
    .replace(/[*_`]{1,3}(\S(?:[^*_`\n]*\S)?)[*_`]{1,3}/g, "$1")
    .replace(/[ \t]+/g, " ")
    .trim();

/** The same for two texts that differ only in signs, spaces and capitals. */
const fingerprint = (text) =>
  crypto
    .createHash("sha256")
    .update((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(" "))
    .digest("base64url")
    .slice(0, 16);

module.exports = { partsOf, placeOf, readable, fingerprint, HEADING };
