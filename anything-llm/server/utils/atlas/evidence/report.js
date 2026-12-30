/** Finds the citations in a report written in Markdown, and the sentence each one belongs to. */
const { tokenize, wordCount, blank } = require("./text");

const HEADING = /^\s{0,3}(#{1,6})\s+(.*)$/;
// Only as a whole line: "Sources of error" is a part of the report like any other.
const SOURCES_NAME = String.raw`(?:(?:list of |cited |all )?(?:sources|references|citations|literature)(?: cited| used| and notes| and references)?|(?:selected )?bibliography|works cited|footnotes|quellen(?:verzeichnis|angaben)?|literatur(?:verzeichnis)?|bibliographie|références|fuentes|источники|литература|מקורות)`;
const SOURCES_HEADING = new RegExp(
  String.raw`^(?:\d+[.)]?\s*)?[*_]*${SOURCES_NAME}\s*(?:\(\d+\))?\s*:?[*_]*\s*:?\s*#*\s*$`,
  "iu"
);
// The same without a heading mark: "**Sources**" or "Sources:".
const SOURCES_LINE = new RegExp(
  String.raw`^\s*(?:[*_]{2}${SOURCES_NAME}\s*:?[*_]{2}\s*:?|${SOURCES_NAME}\s*:)\s*$`,
  "iu"
);
const ENTRY =
  /^\s*(?:[-*+]\s+)?(?:\[\^?([\w-]{1,20})\]:?|(\d{1,3})[.)])\s+(\S.*)$/;
const FOOTNOTE = /^\s{0,3}\[\^([\w-]{1,20})\]:\s*(\S.*)$/;
const QUOTED_LINE = /^\s*>/;
// "> — Ada Inventa" names who said it. The provenance line is written by Atlas.
const NOT_QUOTED = /^\s*>\s*(?:[—–-]|Provenance: \*\*)/;
const PROVENANCE = /^> Provenance: \*\*/;
const LINE_START = /^\s*(?:(?:#{1,6}|[-*+]|\d{1,3}[.)])\s+|>\s?)+/;
const LIST_ITEM = /^\s*(?:[-*+]|\d{1,3}[.)])\s/;
const TABLE_ROW = /^\s*\|/;
const RULE = /^\s*(?:[-*_=]\s*){3,}$/;
const ADDRESS = String.raw`https?:\/\/(?:[^\s()<>]|\([^\s()<>]*\))+`;
const MARKS = new RegExp(
  [
    String.raw`!\[[^\]\n]*\]\([^)\n]*\)`,
    String.raw`\[((?:[^[\]\n]|\[[^[\]\n]*\])*)\]\((${ADDRESS})(?:\s+"[^"\n]*")?\)`,
    String.raw`<?(${ADDRESS})>?`,
    String.raw`\[(\d{1,3}(?:\s*[,;–-]\s*\d{1,3})*|\^[\w-]{1,20})(?:,?\s*(?:pp?|pages?|S|Seite)\.?\s*\d+(?:\s*[–-]\s*\d+)?)?\]`,
  ].join("|"),
  "g"
);
// Straight and single marks also stand in abbreviations (צה"ל), after inches (5") and as apostrophes. There a quotation
// starts and ends only at the edge of a word.
const QUOTES = new RegExp(
  [
    String.raw`(?<![\p{L}\p{N}])"((?:[^"]|(?<=\p{L})"(?=\p{L}))+?)"(?![\p{L}\p{N}])`,
    "“([^“”]+)[”“]",
    '„([^„“”"]+)[“”"]',
    "”([^“”]+)”",
    "«([^«»]+)»",
    "»([^«»]+)«",
    "「([^「」]+)」",
    "『([^『』]+)』",
    "‹([^‹›]+)›",
    "›([^‹›]+)‹",
    String.raw`‚([^‚‘’]+)[‘’](?!\p{L})`,
    String.raw`(?<![\p{L}\p{N}])‘((?:[^‘’]|(?<=\p{L})’(?=\p{L}))+)’(?!\p{L})`,
    String.raw`(?<![\p{L}\p{N}])'(?=\S)((?:[^']|(?<=\p{L})'(?=\p{L}))+)(?<=\S)'(?![\p{L}\p{N}])`,
    String.raw`(?<![\p{L}\p{N}])’(?=\S)((?:[^’]|(?<=\p{L})’(?=\p{L}))+)(?<=\S)’(?![\p{L}\p{N}])`,
  ].join("|"),
  "gu"
);
const LONE_MARK =
  /[“”„«»「」『』]|(?<![\p{L}\p{N}])"(?=\S)|(?<=[^\s\p{N}])"(?!\p{L})/u;
const ABBREVIATION =
  /(?:^|[\s(])(?:et al|dr|mr|mrs|ms|prof|vs|e\.g|i\.e|fig|approx|ca|cf|bzw|z\.\s?b|etc|inc|ltd|corp|co|dept|est|resp|usw|vgl|no|nos|nr|pp|vol|jr|sr|st|incl|max|min|abb|evtl|ggf|sog)\.\s*$/i;
// "… for 90 days [1]. the crew …": a new sentence can start with a small letter.
const SMALL_START = /[.!?][”"’'»)\]]*\s+(?=\p{Ll})/gu;
const sentences = new Intl.Segmenter("en", { granularity: "sentence" });

/** Blanks code, which holds brackets that are no citations. Every character keeps its place. */
function withoutCode(report, skip) {
  const lines = report.replace(/\r\n?/g, "\n").split("\n");
  let fence = null;
  let told = false;
  return lines.map((line, i) => {
    const mark = line.match(/^\s{0,3}(`{3,}|~{3,})/)?.[1];
    if (fence) {
      if (mark?.startsWith(fence)) fence = null;
      else if (!told && tokenize(line).length) {
        told = true;
        skip(line, i + 1, "code");
      }
      return "";
    }
    if (mark) {
      fence = mark;
      told = false;
      return "";
    }
    return line.replace(/(`+)(?!`).*?[^`]\1(?!`)/g, (code) => {
      if (wordCount(tokenize(code)) >= 3) skip(code, i + 1, "code");
      return blank(code);
    });
  });
}

/** A note saved from a chat starts with the question of the person. That is no part of the report. */
function withoutQuestion(lines) {
  const isHeading = (name) => (line) => line.trim() === `## ${name}`;
  const question = lines.findIndex(isHeading("Question"));
  const answer = lines.findIndex(
    (line, i) => i > question && isHeading("Answer")(line)
  );
  const before = lines.slice(0, Math.max(question, 0));
  const isNote =
    question >= 0 &&
    answer > question &&
    before.every((l) => !l.trim() || /^# /.test(l) || PROVENANCE.test(l));
  return lines.map((line, i) =>
    (isNote && i <= answer) || PROVENANCE.test(line) ? "" : line
  );
}

/** "1, 3-5" → 1, 3, 4, 5 */
function numbers(text) {
  return text.split(/\s*[,;]\s*/).flatMap((part) => {
    const [from, to] = part.split(/\s*[–-]\s*/);
    if (to === undefined || !(+to > +from) || +to - +from > 50)
      return part.split(/\s*[–-]\s*/);
    return Array.from({ length: to - from + 1 }, (_, i) => String(+from + i));
  });
}

const cleanAddress = (address) => address.replace(/[.,;:!?'"*_\]]+$/, "");

/** Splits a text into sentences, never inside a quotation or after an abbreviation. */
function sentenceSpans(text, quotes, marks) {
  const spans = [];
  const isQuoted = (at) => quotes.some((q) => q.start < at && at < q.end);
  const add = (start, end) => {
    const previous = spans.at(-1);
    const joined =
      previous &&
      (isQuoted(start) ||
        ABBREVIATION.test(text.slice(previous.start, previous.end)) ||
        !tokenize(text.slice(start, end)).length);
    if (joined) previous.end = end;
    else spans.push({ start, end });
  };
  for (const { index, segment } of sentences.segment(text)) {
    let from = 0;
    for (const stop of segment.matchAll(SMALL_START)) {
      const before = segment.slice(from, stop.index).trimEnd();
      const next = stop.index + stop[0].length;
      const cites = marks.some(
        ({ at }) => at >= index + from + before.length && at < index + next
      );
      // "z. b. so" is no end of a sentence.
      if (!cites && /(?<![\p{L}\p{N}])\p{L}{1,2}[”"’'»)\]]*$/u.test(before))
        continue;
      add(index + from, index + next);
      from = next;
    }
    add(index + from, index + segment.length);
  }
  return spans;
}

/** One line for the screen. */
const shown = (text) =>
  text
    .replace(/(?<=\p{L})([-‐‑])\s*\n\s*(?=\p{L})/gu, "$1")
    .replace(/\s+/g, " ")
    .replace(/ (?=[.,;:!?)])/g, "")
    .trim();

/**
 * The report without its list of sources, as paragraphs. A sentence or a quotation can run over several lines.
 * @returns {{ entries: Map<string, string>, blocks: { kind: "heading"|"quote"|"text", lines: { line: string, number: number }[] }[] }}
 */
function readBlocks(lines, skip) {
  const entries = new Map();
  const blocks = [];
  let open = null; // the paragraph that the next line can go on with
  let sourcesLevel = 0;
  let entryKey = null;
  let afterGap = true;
  const add = (kind, line, number, goesOn) => {
    const block = { kind, lines: [{ line, number }] };
    blocks.push(block);
    open = goesOn ? block : null;
  };
  lines.forEach((line, i) => {
    const number = i + 1;
    const heading = line.match(HEADING);
    if (heading && (!sourcesLevel || heading[1].length <= sourcesLevel))
      sourcesLevel = SOURCES_HEADING.test(heading[2]) ? heading[1].length : 0;
    else if (!sourcesLevel && SOURCES_LINE.test(line)) sourcesLevel = 7;
    const isGap = !line.trim() || RULE.test(line);
    const entry =
      line.match(FOOTNOTE) ?? (sourcesLevel ? line.match(ENTRY) : null);
    if (entry) {
      entryKey = entry[1] ?? entry[2];
      if (!entries.has(entryKey)) entries.set(entryKey, entry.at(-1));
      else entryKey = null;
      open = null;
    } else if (isGap) {
      open = null;
      entryKey = null;
    } else if (entryKey && !heading) {
      // The address of a source often stands on the next line.
      entries.set(entryKey, `${entries.get(entryKey)} ${line.trim()}`);
    } else if (sourcesLevel && !heading) {
      // A paragraph under the list that cites a source is the report again.
      if (
        afterGap &&
        !LIST_ITEM.test(line) &&
        /\S.*\[\^?\d{1,3}\]/.test(line)
      ) {
        sourcesLevel = 0;
        add("text", line, number, true);
      } else if (!LIST_ITEM.test(line) && !SOURCES_LINE.test(line))
        skip(line, number, "in-sources");
    } else if (sourcesLevel) open = null;
    else if (heading) add("heading", line, number, false);
    else if (QUOTED_LINE.test(line)) {
      const isSaid = !NOT_QUOTED.test(line);
      if (open?.kind === "quote" && isSaid) open.lines.push({ line, number });
      else add(isSaid ? "quote" : "text", line, number, isSaid);
    } else if (open && !LIST_ITEM.test(line) && !TABLE_ROW.test(line))
      open.lines.push({ line, number });
    else add("text", line, number, !TABLE_ROW.test(line));
    afterGap = isGap;
  });
  return { entries, blocks };
}

/** Takes the citations out of a paragraph. Every character keeps its place. */
function takeMarks(text, entries) {
  const marks = [];
  const plain = text.replace(
    MARKS,
    (match, label, linked, bare, bracket, at) => {
      const address = linked ?? bare;
      if (address) {
        marks.push({
          at,
          marker: cleanAddress(address),
          address: cleanAddress(address),
        });
        // The words of a link stay in the sentence, unless they are only the number of a citation.
        const words =
          label && !/^\W*\d{1,3}\W*$/.test(label) ? ` ${label}` : "";
        return words.padEnd(match.length);
      }
      if (!bracket) return blank(match);
      const keys = bracket.startsWith("^")
        ? [bracket.slice(1)]
        : numbers(bracket);
      // Citations count from 1. [0] and [0, 1] are an index or an interval.
      if (keys.some((k) => k.startsWith("0") && !entries.has(k))) return match;
      for (const key of keys) marks.push({ at, marker: `[${key}]`, key });
      return blank(match);
    }
  );
  return { plain, marks };
}

/**
 * @typedef {{ text: string, raw: string, line: number }} Piece - `text` is for the screen, `raw` is to be compared
 * @param {string} report
 * @returns {{ entries: Map<string, string>, sentences: (Piece & { quotes: (Piece & { citedAt?: [number, number] })[], marks: { at: number, marker: string, key?: string, address?: string }[] })[], quotations: Piece[], own: { key: string, text: string, start: number, end: number, line: number }[][], skipped: { text: string, line: number, reason: string }[] }}
 *   `quotations` stand in sentences without a citation. `own` holds the runs of words that are not marked as a quotation.
 *   `skipped` is what cannot be compared, and why.
 */
function readReport(report) {
  const skipped = [];
  const skip = (text, line, reason) =>
    skipped.push({ text: shown(text).slice(0, 300), line, reason });
  const { entries, blocks } = readBlocks(
    withoutQuestion(withoutCode(report, skip)),
    skip
  );
  const found = [];
  const own = [[]];
  for (const { kind, lines } of blocks) {
    const starts = [];
    let length = 0;
    const text = lines
      .map(({ line }, i) => {
        starts.push(length);
        length += line.length + 1;
        return i && kind !== "quote" ? line : line.replace(LINE_START, blank);
      })
      .join("\n");
    const lineAt = (at) => lines[starts.findLastIndex((s) => s <= at)].number;
    const { plain, marks } = takeMarks(text, entries);
    const flat = plain.replace(/\n/g, " ");
    const quotes = [...flat.matchAll(QUOTES)].map((m) => {
      const said = m.slice(1).find(Boolean);
      const start = m.index + m[0].indexOf(said);
      const raw = plain.slice(start, start + said.length);
      return {
        start: m.index,
        end: m.index + m[0].length,
        text: shown(raw),
        raw,
        line: lineAt(start),
        words: wordCount(tokenize(raw)),
      };
    });

    if (kind !== "text") own.push([]);
    else {
      const long = quotes.filter((q) => q.words >= 3);
      let last = null;
      for (const { key, start, end } of tokenize(plain)) {
        const inside = long.find((q) => q.start <= start && end <= q.end);
        if (inside && inside !== last) own.push([]);
        last = inside;
        if (!inside)
          own
            .at(-1)
            .push({ key, text: plain, start, end, line: lineAt(start) });
      }
    }

    // "… [1] and … [2]": the citations right after a quotation are the ones that belong to it.
    quotes.forEach((quote, i) => {
      const until = quotes[i + 1]?.start ?? Infinity;
      quote.citedAt = [quote.end, until];
    });

    const rest = quotes.reduce(
      (left, q) =>
        left.slice(0, q.start) +
        " ".repeat(q.end - q.start) +
        left.slice(q.end),
      flat
    );
    for (const { start, end } of sentenceSpans(flat, quotes, marks)) {
      const here = marks.filter((m) => m.at >= start && m.at < end);
      const raw = plain.slice(start, end);
      const words = wordCount(tokenize(raw));
      // A citation on a line of its own belongs to the sentence before it.
      if (!words) {
        found.at(-1)?.marks.push(...here.map((m) => ({ ...m, at: Infinity })));
        continue;
      }
      const sentence = {
        text: shown(raw),
        raw,
        line: lineAt(start + raw.search(/\S/)),
        quotes: quotes.filter((q) => q.start >= start && q.end <= end),
        marks: here,
        kind,
        words,
      };
      // A line that starts with ">" is a quotation as a whole.
      if (kind === "quote" && !sentence.quotes.length)
        sentence.quotes = [
          { text: sentence.text, raw, line: sentence.line, words },
        ];
      found.push(sentence);
      if (LONE_MARK.test(rest.slice(start, end)))
        skip(sentence.text, sentence.line, "unclosed");
    }
  }
  for (const s of found)
    if (
      s.kind === "text" &&
      !s.marks.length &&
      !s.quotes.length &&
      s.words >= 4
    )
      skip(s.text, s.line, "no-source-named");
  return {
    entries,
    sentences: found.filter((s) => s.marks.length),
    quotations: found.filter((s) => !s.marks.length).flatMap((s) => s.quotes),
    own: own.filter((run) => run.length),
    skipped: skipped.sort((a, b) => a.line - b.line),
  };
}

module.exports = { readReport, cleanAddress, ADDRESS };
