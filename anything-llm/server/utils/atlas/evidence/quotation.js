/** Looks one quotation up in one source. When in doubt the answer is "read": a person has to look. */
const { prepare, tokenize, wordCount } = require("./text");

const LONG = 3; // fewer words can stand together by chance, or are only a way of speaking
const LEFT_OUT = 40; // words that "..." may stand for
const CHANGED = 0.4; // the part of the words that may differ, so that it is a changed quotation and not another one
const MAX_PLACES = 300; // of one part of a quotation in one source

// "..." and "[...]", also with nothing inside the brackets.
const DOTS = /[[(]\s*(?:\.{3,}|…|\.\s\.\s\.)?\s*[\])]|\.{3,}|…|\.\s\.\s\./;
const ADDED = /\[[^\]]*\]/;
const PIECES = new RegExp(`${DOTS.source}|${ADDED.source}`);
// Words that turn the sense of a sentence. They may not disappear behind "...".
const TURNS =
  /^(?:not?|never|none|nobody|nothing|neither|nor|without|cannot|hardly|barely|scarcely|rarely|seldom|almost|nearly|unless|except|if|only|false|falsely|wrong|untrue|allegedly|supposedly|may|might|could|would|fail(?:s|ed)?|den(?:y|ies|ied)|refus(?:e|es|ed)|nicht|kein\p{L}*|nie|niemals|ohne|kaum|fast|falls|wenn|nur|weder|ne|pas|jamais|sans|non|sin|nunca|не|нет|ни|никогда|без|לא|אין|אינו|אינה|אינם|בלי|אל|ללא|नहीं|मत|لا|لم|لن|ليس|不|没|没有|未|無|ない)$/iu;

/** "[T]he" is "The" and "[sic]" is no word of the source. Both keep every other word. */
const withoutEditing = (quote) =>
  quote.replace(/\[(\p{L})\](?=\p{L})/gu, "$1").replace(/\s*\[sic!?\]/gi, "");

const plainText = (text) => text.replace(/\s+/g, " ").trim();

/** Where a part stands, without the places where a sign or a word beside it changes a number. */
const placesOf = (text, part) => {
  const places = [];
  for (const match of text.matches(part)) {
    if (!match.cut) places.push(match);
    if (places.length === MAX_PLACES) break;
  }
  return places;
};

/** The places of all parts in their order, each at most `farthest` words after the one before. */
function chainOf(places, farthest) {
  for (const start of places[0]) {
    const chain = [start];
    for (const others of places.slice(1)) {
      const from = chain.at(-1).last;
      const next = others.find((match) => match.first > from);
      if (!next || next.first - from - 1 > farthest) break;
      chain.push(next);
    }
    if (chain.length === places.length) return chain;
  }
  return null;
}

/** The words between the parts, as they stand in the source. */
const leftOut = (text, chain) =>
  chain.slice(1).map((match, i) => {
    const [from, to] = [chain[i].last + 1, match.first];
    const tokens = text.tokens.slice(from, to);
    return {
      words: tokens,
      text: tokens.length
        ? plainText(text.text.slice(tokens[0].start, tokens.at(-1).end))
        : "",
    };
  });

function wholeQuotation(text, quote) {
  const match = text.find(quote);
  if (match?.exact) return { outcome: "found", match };
  if (match)
    return {
      outcome: match.cut ? "changed" : "written",
      match,
      changes: [match.change],
      reason: match.cut ? "cut" : match.numbers ? "number" : "punctuation",
    };
  const change = text.similar(quote, CHANGED);
  return change
    ? {
        outcome: "changed",
        match: change,
        changes: [change],
        share: change.share,
      }
    : { outcome: "not-found" };
}

/**
 * A quotation of the report, ready to be looked up in many sources.
 * @param {string} given - as it stands in the report
 */
function readQuotation(given) {
  const quote = withoutEditing(given);
  const whole = prepare(quote);
  const edits = quote.match(new RegExp(PIECES.source, "g")) ?? [];
  const pieces = quote
    .split(PIECES)
    .map(prepare)
    .filter((piece) => piece.tokens.length);
  return {
    whole,
    words: wordCount(whole.tokens),
    isEdited: edits.length > 0,
    // Dots alone hold no words. Any other bracket holds words of the writer.
    added: edits
      .filter((edit) => tokenize(edit).length)
      .map(plainText)
      .join(" "),
    pieces,
    hasShortPiece: pieces.some((p) => wordCount(p.tokens) < LONG),
  };
}

/**
 * @param {import("./text").SearchableText} text
 * @param {ReturnType<typeof readQuotation>} quotation
 * @returns {{ outcome: "found"|"written"|"changed"|"read"|"not-found", match?: { first: number, last: number }, changes?: object[], share?: number, reason?: string, detail?: string }}
 */
function lookUp(text, quotation) {
  const { whole, words, isEdited, added, pieces, hasShortPiece } = quotation;
  if (words < LONG) {
    const match = text.find(whole);
    return match && !match.cut
      ? { outcome: "read", reason: "short", match }
      : { outcome: "read", reason: "short-missing" };
  }
  if (!isEdited) return wholeQuotation(text, whole);
  if (!pieces.length)
    return { outcome: "read", reason: "added", detail: added };
  // The source can have the same dots or brackets.
  const same = text.find(whole);
  if (same?.exact) return { outcome: "found", match: same };

  const results = pieces.map((part) => wholeQuotation(text, part));
  const wrong = results.filter((r) =>
    ["changed", "not-found"].includes(r.outcome)
  );
  if (wrong.length) {
    if (wrong.some((r) => r.outcome === "not-found"))
      return { outcome: "not-found" };
    return { ...wrong[0], changes: wrong.flatMap((r) => r.changes) };
  }
  const places = pieces.map((part) => placesOf(text, part));
  const near = chainOf(places, LEFT_OUT);
  const chain = near ?? chainOf(places, Infinity);
  const match = chain
    ? { first: chain[0].first, last: (near ? chain.at(-1) : chain[0]).last }
    : results[0].match;
  if (added) return { outcome: "read", reason: "added", detail: added, match };
  const isCommon = places.some((list) => list.length === MAX_PLACES);
  if (!chain && !isCommon)
    return { outcome: "changed", reason: "order", match };
  if (hasShortPiece) return { outcome: "read", reason: "short-parts", match };
  if (!near) return { outcome: "read", reason: "far", match };
  const gaps = leftOut(text, chain);
  const detail = gaps
    .map((gap) => gap.text)
    .filter(Boolean)
    .join(" … ");
  if (
    gaps.some(
      (gap) =>
        gap.words.some((word) => TURNS.test(word.raw)) ||
        /n['’]t(?!\p{L})/iu.test(gap.text)
    )
  )
    return { outcome: "read", reason: "sense", detail, match };
  const odd = chain.find((part) => !part.exact);
  return {
    outcome: odd ? "written" : "found",
    match,
    ...(odd && {
      changes: [odd.change],
      reason: odd.numbers ? "number" : "punctuation",
    }),
    ...(!odd && detail && { reason: "left-out", detail }),
  };
}

module.exports = { readQuotation, lookUp };
