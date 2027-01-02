/** The sentences of a source, each an exact piece of its saved text. A model only names their numbers, so it cannot make one up. */
const { atOnce } = require("../chatFirst");
const { partsOf } = require("./text");

const LONGEST = 420;
const SEGMENTER = new Intl.Segmenter("en", { granularity: "sentence" });
/** "Dr. Berg" and "J. Berg" are not the end of a sentence. */
const GOES_ON =
  /(?:^|[\s(])(?:Dr|Mr|Mrs|Ms|Prof|St|No|vs|approx|Co|\p{Lu})\.\s*$/u;
/** A list item, somebody who speaks, or a time starts a new sentence, also without a full stop before it. */
const NEW_LINE =
  /\n(?=[ \t]*(?:[-*•]\s|\d+[.)]\s|\[|\*\*|\p{Lu}[\p{L}.' -]{1,40}:\s))/u;

function* linesIn(text) {
  let from = 0;
  while (from < text.length) {
    const next = text.slice(from).search(NEW_LINE);
    const end = next < 0 ? text.length : from + next + 1;
    yield { from, text: text.slice(from, end) };
    from = end;
  }
}

/** @returns {{start: number, end: number, text: string}[]} */
const sentencesOf = (full) => atOnce(findSentences(full));

function* findSentences(full) {
  const found = [];
  for (const part of partsOf(full)) {
    for (const line of linesIn(part.text)) {
      let open = null;
      // A line that is broken by a page is one sentence, so breaks count as spaces here. The length stays the same.
      for (const { segment, index } of SEGMENTER.segment(
        line.text.replace(/[\r\n]/g, " ")
      )) {
        open ??= { from: index, text: "" };
        open.text += segment;
        yield;
        if (GOES_ON.test(open.text)) continue;
        push(part.start + line.from + open.from, open.text);
        open = null;
      }
      if (open) push(part.start + line.from + open.from, open.text);
    }
  }
  function push(at, words) {
    const start = at + (words.length - words.trimStart().length);
    const end = start + words.trim().length;
    if (/\p{L}{2}/u.test(words))
      found.push({ start, end, text: full.slice(start, end) });
  }
  return found;
}

/** The piece of a long sentence around one place, cut between words. */
function pieceAround({ start, text }, at, length) {
  if (text.length <= LONGEST) return { start, text };
  const room = Math.floor((LONGEST - length) / 2);
  let from = Math.max(0, at - start - room);
  let to = Math.min(text.length, at - start + length + room);
  while (from > 0 && /\S/.test(text[from - 1]) && from < at - start) from++;
  while (to < text.length && /\S/.test(text[to]) && to > at - start + length)
    to--;
  const piece = text.slice(from, to);
  const lead = piece.length - piece.trimStart().length;
  return { start: start + from + lead, text: piece.trim() };
}

module.exports = { sentencesOf, findSentences, pieceAround, LONGEST };
