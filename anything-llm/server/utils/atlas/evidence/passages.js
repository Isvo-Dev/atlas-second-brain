/** Finds passages of a report that stand word for word in a source, but are not marked as a quotation. */
const { wordCount } = require("./text");

const COPIED_WORDS = 12; // shorter runs are also written twice by chance
const BASE = 0x01000193;

function hashOf(key) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++)
    hash = Math.imul(hash ^ key.charCodeAt(i), 0x01000193);
  return hash;
}

/** Calls `visit(hash, start)` for every run of words, in one pass. */
function eachRun(keys, visit) {
  let power = 1;
  for (let i = 1; i < COPIED_WORDS; i++) power = Math.imul(power, BASE);
  const hashes = keys.map(hashOf);
  let hash = 0;
  for (let i = 0; i < hashes.length; i++) {
    if (i >= COPIED_WORDS)
      hash = (hash - Math.imul(hashes[i - COPIED_WORDS], power)) | 0;
    hash = (Math.imul(hash, BASE) + hashes[i]) | 0;
    if (i >= COPIED_WORDS - 1) visit(hash, i - COPIED_WORDS + 1);
  }
}

/**
 * @param {{ key: string, text: string, start: number, end: number, line: number }[][]} own - from readReport
 */
function copyFinder(own) {
  const first = new Map(); // where a run of words stands in the report
  own.forEach((words, part) =>
    eachRun(
      words.map((w) => w.key),
      (hash, at) => {
        if (!first.has(hash)) first.set(hash, { part, at });
      }
    )
  );
  const matches = [];

  return {
    /** Notes every passage that this source shares with the report. */
    compare(source, text) {
      const { tokens } = text;
      let next = 0;
      eachRun(
        tokens.map((t) => t.key),
        (hash, at) => {
          if (at < next || !first.has(hash)) return;
          const place = first.get(hash);
          const words = own[place.part];
          let length = 0;
          while (
            place.at + length < words.length &&
            at + length < tokens.length &&
            words[place.at + length].key === tokens[at + length].key
          )
            length++;
          if (wordCount(tokens.slice(at, at + length)) < COPIED_WORDS) return;
          next = at + length;
          const passage = text.passage({ first: at, last: at + length - 1 });
          matches.push({ source, passage, length, ...place });
        }
      );
    },

    /** The longest passages first claim their words, then everything in the order of the report. */
    results() {
      const taken = own.map((words) => Array(words.length).fill(null));
      const kept = [];
      matches.sort((a, b) => b.length - a.length);
      for (const match of matches) {
        const place = taken[match.part].slice(
          match.at,
          match.at + match.length
        );
        const owners = place.filter(Boolean);
        if (owners.length > match.length / 2) {
          const { also, source } = owners[0];
          if (source !== match.source) also.add(match.source);
          continue;
        }
        const entry = { ...match, also: new Set() };
        kept.push(entry);
        for (let i = 0; i < match.length; i++)
          taken[match.part][match.at + i] ??= entry;
      }
      return kept
        .sort((a, b) => a.part - b.part || a.at - b.at)
        .map(({ part, at, length, source, passage, also }) => {
          const words = own[part].slice(at, at + length);
          return {
            text: textOf(words),
            line: words[0].line,
            lastLine: words.at(-1).line,
            words: length,
            source,
            also: [...also].map((s) => s.title),
            passage,
          };
        });
    },
  };
}

/** The words as they stand in the report, line by line. */
function textOf(words) {
  const lines = [];
  for (const { text, start, end, line } of words) {
    const last = lines.at(-1);
    if (last?.line === line) last.end = end;
    else lines.push({ text, start, end, line });
  }
  return lines
    .map(({ text, start, end }) => text.slice(start, end))
    .join(" ")
    .replace(/\s+/g, " ")
    .replace(/ (?=[.,;:!?)])/g, "");
}

module.exports = { copyFinder, COPIED_WORDS };
