/**
 * Reads the transcript of a meeting as Teams, Zoom and similar tools export it: .vtt, .srt, .docx, .txt or pasted text.
 * It says who spoke only when the file does. A line without a name stays without one.
 */
const AdmZip = require("adm-zip");

const KINDS = ["vtt", "srt", "docx", "txt"];
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_LINES = 20_000;
/** Pieces of one sentence are put together up to this length. */
const MAX_LINE = 400;

/** An error whose text is for the user. */
class MeetingProblem extends Error {}

const TIME = String.raw`(?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?`;
const ARROW = /^\s*((?:\d+:)?\d+:\d+[.,]\d+)\s*-->\s*((?:\d+:)?\d+:\d+[.,]\d+)/;
const SMALL_WORDS =
  /^(?:van|von|der|den|de|da|do|dos|del|di|la|le|bin|al|el|zu)$/;
// "Note: ..." and "Monday: ..." are not people.
const LABELS = new Set(
  (
    "agenda note notes date time title topic topics subject action actions decision decisions question questions answer attendees participants " +
    "present people location place meeting summary next steps step update updates todo duration length recording transcript organizer organiser " +
    "monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december " +
    "first second third finally result results risk risks problem reminder important warning example ps status datum thema teilnehmer ort titel dauer"
  ).split(" ")
);
const MONTHS =
  "january february march april may june july august september october november december".split(
    " "
  );
const OTHER_MONTHS = {
  januar: 1,
  februar: 2,
  märz: 3,
  mai: 5,
  juni: 6,
  juli: 7,
  oktober: 10,
  dezember: 12,
};

const tidy = (text) =>
  String(text ?? "")
    .replace(/[\p{C}\p{Z}\s]+/gu, " ")
    .trim();

/** Whether a text has the form of a person's name, or of "Speaker 1". */
function looksLikeName(text) {
  const name = tidy(text).replace(/\s*\([^)]{1,40}\)$/, "");
  if (!name || name.length > 60) return false;
  if (/^(?:unknown )?(?:speaker|sprecher)(?: ?\d+)?$/i.test(name)) return true;
  const words = name.split(" ");
  if (words.length > 5 || LABELS.has(words[0].toLowerCase())) return false;
  return words.every(
    (word, i) =>
      (i > 0 && SMALL_WORDS.test(word)) ||
      /^\p{Lu}[\p{L}\p{M}'’.-]*,?$/u.test(word) ||
      /^\p{Lo}+$/u.test(word)
  );
}

const seconds = (clock) => {
  const parts = clock.split(/[.,]/)[0].split(":").map(Number);
  return parts.reduce((sum, part) => sum * 60 + part, 0);
};

function dateOf(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day));
  return year > 1990 &&
    year < 2100 &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
    ? date.toISOString().slice(0, 10)
    : null;
}

/** The date in a text, as 2026-01-12. Null when there is none, or when day and month could be mixed up, as in 03/04/2026. */
function findDate(text) {
  const line = String(text ?? "");
  const iso =
    line.match(/(?<!\d)(\d{4})[-_.](\d{2})[-_.](\d{2})(?!\d)/) ??
    line.match(/(?<!\d)(20\d{2})(\d{2})(\d{2})(?!\d)/);
  if (iso) return dateOf(+iso[1], +iso[2], +iso[3]);
  const monthOf = (word) => {
    const key = word.toLowerCase();
    const at =
      key.length >= 3 ? MONTHS.findIndex((m) => m.startsWith(key)) : -1;
    return at >= 0 ? at + 1 : (OTHER_MONTHS[key] ?? null);
  };
  for (const [, day, word, year] of line.matchAll(
    /(?<!\d)(\d{1,2})(?:st|nd|rd|th|\.)?\s+(?:of\s+)?(\p{L}+)\.?,?\s+(\d{4})(?!\d)/gu
  ))
    if (monthOf(word)) return dateOf(+year, monthOf(word), +day);
  for (const [, word, day, year] of line.matchAll(
    /(\p{L}+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})(?!\d)/gu
  ))
    if (monthOf(word)) return dateOf(+year, monthOf(word), +day);
  const dotted = line.match(/(?<!\d)(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})(?!\d)/);
  if (dotted) return dateOf(+dotted[3], +dotted[2], +dotted[1]);
  const slashed = line.match(/(?<!\d)(\d{1,2})\/(\d{1,2})\/(\d{4})(?!\d)/);
  if (slashed) {
    const [a, b, year] = slashed.slice(1).map(Number);
    if (a > 12) return dateOf(year, b, a);
    if (b > 12 || a === b) return dateOf(year, a, b);
  }
  return null;
}

/** "32m 10s", "1h 2m" */
function findLength(text) {
  const match = tidy(text).match(
    /^(?:(\d+)\s*h(?:ours?)?)?\s*(?:(\d+)\s*m(?:in(?:utes)?)?)?\s*(?:(\d+)\s*s(?:ec(?:onds)?)?)?$/i
  );
  const [h, m, s] = (match ?? []).slice(1).map((n) => Number(n ?? 0));
  return h * 3600 + m * 60 + s || null;
}

/** The first words of a line, when a colon stands behind them and they look like a name. */
function namedLine(text) {
  const match = text.match(/^\s*([^:]{1,60}):\s+(\S.*)$/s);
  return match && looksLikeName(match[1])
    ? { who: tidy(match[1]), text: match[2] }
    : null;
}

const decode = (text) =>
  text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_all, code) => String.fromCodePoint(+code))
    .replace(/&#x([\da-f]+);/gi, (_all, code) =>
      String.fromCodePoint(parseInt(code, 16))
    )
    .replace(/&amp;/g, "&");

/** The cues of .vtt and .srt. `named` marks a speaker that the file itself tags. */
function readCues(text) {
  const cues = [];
  const head = [];
  for (const block of text.split(/\n[ \t]*\n+/)) {
    const lines = block.split("\n");
    const at = lines.findIndex((line) => ARROW.test(line));
    if (at < 0) {
      if (!cues.length) head.push(...lines);
      continue;
    }
    const [, start, end] = lines[at].match(ARROW);
    const time = { at: seconds(start), end: seconds(end) };
    const said = lines.slice(at + 1).join(" ");
    const voices = [
      ...said.matchAll(
        /<v(?:\.[^\s>]*)?\s+([^>]+)>([\s\S]*?)(?=<\/v>|<v[\s.]|$)/g
      ),
    ];
    const plain = (part) => tidy(decode(part.replace(/<[^>]*>/g, "")));
    if (voices.length)
      for (const [, who, part] of voices)
        cues.push({
          ...time,
          who: tidy(decode(who)) || null,
          named: true,
          text: plain(part),
        });
    else {
      const line = plain(said);
      cues.push({ ...time, who: null, text: line, ...asked(namedLine(line)) });
    }
  }
  return { head, lines: cues };
}

/** A name before a colon is only a proposal until the whole file is known. */
const asked = (named) =>
  named ? { maybe: named.who, rest: named.text } : undefined;

const TIME_FIRST = new RegExp(
  String.raw`^\s*[\[(]?(${TIME})[\])]?\s*(?:[-–]\s*)?(\S.*)$`
);
const NAME_TIME = new RegExp(
  String.raw`^\s*\[?([^\d\[\]():][^\d\[\]:]{0,60}(?:\s?\d{1,2})?)\]?[\s,]+[\[(]?(${TIME})[\])]?\s*(?::\s*(.*))?$`
);
const NOISE = /^.{0,70}\b(?:started|stopped) (?:the )?transcription\.?$/i;

/** Lines of text: "[0:05] Ines: ...", "Ines: ...", "Ines (0:05): ..." or a line with name and time above what was said. */
function readText(text) {
  const lines = [];
  let marked = false; // whether a line with a time or a name came before
  let open = null; // what the next line without a mark belongs to
  let blank = false;
  let arrow = null;
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      blank = true;
      continue;
    }
    if (NOISE.test(line.trim())) continue;
    const add = (entry) => {
      lines.push(entry);
      open = entry;
      blank = false;
      marked ||= entry.at !== null || Boolean(entry.maybe);
    };
    if (ARROW.test(line)) {
      arrow = { at: seconds(line.match(ARROW)[1]) };
      open = null;
      continue;
    }
    if (arrow) {
      // The older form of Teams: a time, a name on its own line, and then the words.
      const isName = looksLikeName(line);
      add({
        at: arrow.at,
        who: isName ? tidy(line) : null,
        named: isName,
        header: isName,
        text: isName ? "" : tidy(line),
      });
      arrow = null;
      continue;
    }
    const above = line.match(NAME_TIME);
    if (above && looksLikeName(above[1])) {
      add({
        at: seconds(above[2]),
        who: tidy(above[1]),
        named: true,
        header: true,
        text: tidy(above[3]),
      });
      continue;
    }
    const timed = line.match(TIME_FIRST);
    if (timed) {
      add({
        at: seconds(timed[1]),
        who: null,
        text: tidy(timed[2]),
        ...asked(namedLine(timed[2])),
      });
      continue;
    }
    const named = namedLine(line);
    if (named) {
      add({ at: null, who: null, text: tidy(line), ...asked(named) });
      continue;
    }
    // Above the first speaker every line stands for itself: title, date, people.
    if (open && marked && (open.header || !blank)) {
      const more = tidy(line);
      open.text = `${open.text} ${more}`.trim();
      if (open.rest) open.rest = `${open.rest} ${more}`;
      blank = false;
      continue;
    }
    add({ at: null, who: null, text: tidy(line), loose: true });
  }
  return { head: [], lines };
}

/** The text of a Word file, one line for each paragraph or line break. */
function readDocx(buffer) {
  let xml;
  try {
    const entry = new AdmZip(buffer).getEntry("word/document.xml");
    if (!entry || entry.header.size > 60 * 1024 * 1024) throw new Error("size");
    xml = entry.getData().toString("utf8");
  } catch {
    throw new MeetingProblem(
      "This Word file cannot be opened. Save it again as .docx, or paste the text."
    );
  }
  return [...xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)]
    .map(([paragraph]) =>
      decode(
        [
          ...paragraph.matchAll(
            /<w:t(?: [^>]*)?>([\s\S]*?)<\/w:t>|<w:(br|cr|tab)(?: [^>]*)?\/>/g
          ),
        ]
          .map(([, text, mark]) => text ?? (mark === "tab" ? "\t" : "\n"))
          .join("")
      )
    )
    .join("\n\n");
}

/** What stands above the first spoken line: title, date, people, length. */
function readHead(head) {
  const found = { title: null, date: null, people: [], length: null };
  for (const raw of head) {
    const line = tidy(raw);
    if (!line || /^WEBVTT\b/.test(line)) continue;
    const [, label, value] =
      line.match(/^(?:NOTE\s+)?([\p{L} ]{3,20}):\s*(.+)$/u) ?? [];
    const key = label?.toLowerCase().trim();
    if (/^(attendees|participants|present|people|teilnehmer)$/.test(key)) {
      found.people.push(
        ...value
          .split(/[,;]| and /)
          .map(tidy)
          .filter(looksLikeName)
      );
      continue;
    }
    if (/^(title|subject|meeting|topic|thema|titel)$/.test(key))
      found.title ??= value;
    else if (/^(duration|length|dauer)$/.test(key))
      found.length ??= findLength(value);
    else if (findLength(line)) found.length ??= findLength(line);
    else if (findDate(line)) {
      found.date ??= findDate(line);
      // A line can hold both: "Kick-off 2026-01-12".
      const rest = titleFrom(line);
      if (!key && /\p{L}{3}/u.test(rest) && !found.title && rest.length > 12)
        found.title = rest;
    } else if (line.length <= 120) found.title ??= line;
  }
  return found;
}

/** A title without the date and the marks of a file name. */
function titleFrom(name) {
  return tidy(
    String(name ?? "")
      .replace(/\.(?:vtt|srt|docx|txt|transcript)$/gi, "")
      .replace(/[-_ ]*(?:meeting recording|transcript)$/i, "")
      .replace(/(?:GMT)?\d{4}[-_.]?\d{2}[-_.]?\d{2}(?:[-_T]?\d{4,6})?/g, " ")
      .replace(/\b(?:\d{1,2}\.? \p{L}+ \d{4}|\p{L}+ \d{1,2}, \d{4})\b.*$/u, " ")
      .replace(/_/g, " ")
  )
    .replace(/^[-–,\s]+|[-–,\s]+$/g, "")
    .slice(0, 160);
}

/** Decides which words before a colon are speakers: those of the attendees, those that come back, or when nearly every line has one. */
function settleNames(lines, attendees) {
  const counts = new Map();
  for (const { maybe } of lines)
    if (maybe) counts.set(maybe, (counts.get(maybe) ?? 0) + 1);
  const spoken = lines.filter(({ loose }) => !loose);
  const share =
    spoken.filter(({ maybe }) => maybe).length / Math.max(1, spoken.length);
  const isSpeaker = (name) =>
    attendees.includes(name) ||
    counts.get(name) >= 2 ||
    (spoken.length >= 3 && share >= 0.8) ||
    (spoken.length === 2 && counts.size === 2);
  return lines.map(({ at, end, who, named, maybe, rest, text }) => ({
    at,
    end: end ?? null,
    who: named ? who : maybe && isSpeaker(maybe) ? maybe : null,
    text: tidy(maybe && isSpeaker(maybe) ? rest : text),
  }));
}

/** Captions cut a sentence in pieces. They are put together again while the same person goes on. */
function joinPieces(lines) {
  const joined = [];
  for (const line of lines) {
    if (!line.text) continue;
    const last = joined.at(-1);
    if (
      last?.who &&
      last.who === line.who &&
      last.end !== null &&
      line.at - last.end <= 3 &&
      !/[.?!…]["”']?$/.test(last.text) &&
      last.text.length + line.text.length < MAX_LINE
    ) {
      last.text += ` ${line.text}`;
      last.end = line.end;
    } else joined.push({ ...line });
  }
  return joined;
}

const kindOf = (filename) => {
  const ending = String(filename ?? "")
    .toLowerCase()
    .split(".")
    .at(-1);
  return KINDS.includes(ending) ? ending : null;
};

function toText(buffer) {
  if (buffer[0] === 0xff && buffer[1] === 0xfe)
    return new TextDecoder("utf-16le").decode(buffer);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder("windows-1252").decode(buffer);
  }
}

/**
 * @param {{filename?: string, buffer?: Buffer, text?: string}} given - a file, or pasted text
 * @returns {{title: string, date: string|null, seconds: number|null, people: string[], lines: {at: number|null, who: string|null, text: string}[]}}
 */
function parseTranscript({ filename = "", buffer, text }) {
  const kind = buffer ? kindOf(filename) : "txt";
  if (!kind)
    throw new MeetingProblem(
      "Atlas reads transcripts as .vtt, .srt, .docx or .txt."
    );
  if ((buffer?.length ?? Buffer.byteLength(text ?? "")) > MAX_BYTES)
    throw new MeetingProblem("This transcript is larger than 10 MB.");
  const content = (
    buffer ? (kind === "docx" ? readDocx(buffer) : toText(buffer)) : text
  )
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n");
  const isCues =
    kind === "vtt" ||
    kind === "srt" ||
    /^WEBVTT\b/.test(content) ||
    /^\s*\d+\n[\d:,.]+ --> /.test(content);
  const read = isCues ? readCues(content) : readText(content);
  // The lines above the first speaker are about the meeting, not said in it.
  const first = settleNames(read.lines, []).findIndex(
    ({ at, who }) => at !== null || who
  );
  const above = read.lines.slice(0, Math.max(0, first)).map((l) => l.text);
  const head = readHead([...read.head, ...above].slice(0, 15));
  const lines = joinPieces(
    settleNames(read.lines.slice(Math.max(0, first)), head.people)
  );
  if (!lines.length)
    throw new MeetingProblem("There is no transcript text in this.");
  if (lines.length > MAX_LINES)
    throw new MeetingProblem("This transcript has more than 20,000 lines.");
  const times = lines.filter(({ at }) => at !== null);
  const start = times[0]?.at ?? 0;
  const last = times.at(-1);
  // Some tools write the time of day. Then the length counts from the first line.
  const measured = last
    ? (last.end ?? last.at) - (start >= 3600 ? start : 0)
    : null;
  return {
    title: head.title || titleFrom(filename) || "Meeting",
    date: head.date ?? findDate(filename),
    seconds: head.length ?? (measured > 0 ? measured : null),
    people: [
      ...new Set([...lines.map(({ who }) => who), ...head.people]),
    ].filter(Boolean),
    lines: lines.map(({ at, who, text }) => ({ at, who, text })),
  };
}

module.exports = {
  KINDS,
  MAX_BYTES,
  MeetingProblem,
  findDate,
  looksLikeName,
  parseTranscript,
  tidy,
};
