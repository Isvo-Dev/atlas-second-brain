// Wording and choices of the Meetings page. No "@/" imports here, so node can test it directly.

/** 95 -> "1:35", 3788 -> "1:03:08" */
export function clock(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const pad = (n) => String(n).padStart(2, "0");
  const [h, m] = [Math.floor(s / 3600), Math.floor(s / 60) % 60];
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

export const count = (n, one, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`;

/** "2026-01-12" -> "Mon, 12 Jan 2026" */
export function dateText(date) {
  if (!date) return "Date not known";
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export function lengthText(seconds) {
  if (!seconds) return "";
  if (seconds < 60) return "under 1 min";
  const minutes = Math.round(seconds / 60);
  return minutes < 60
    ? `${minutes} min`
    : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export const aboutMeeting = ({ date, seconds, people }) =>
  [
    dateText(date),
    lengthText(seconds),
    people.length ? count(people.length, "person", "people") : "no names",
  ]
    .filter(Boolean)
    .join(" · ");

/** What the list says under a meeting: what was found, or how far the reading is. */
export function stateText({ state, share, counts }) {
  if (state === "failed") return "The notes could not be made.";
  if (state === "waiting") return "Waiting to be read";
  if (state === "reading") return `Reading, ${Math.round(share * 100)}%`;
  const found = [
    counts.decisions && count(counts.decisions, "decision"),
    counts.actions && count(counts.actions, "action"),
    counts.questions && count(counts.questions, "open question"),
  ].filter(Boolean);
  return found.join(", ") || "No decisions or actions found";
}

/** Which part of a meeting has no notes, in plain words, or "". */
export function missingText(missing = []) {
  if (!missing.length) return "";
  const places = missing.map(({ from, to, lines }) =>
    from === null || to === null
      ? count(lines, "line")
      : from === to
        ? `the line at ${clock(from)}`
        : `${clock(from)} to ${clock(to)}`
  );
  return `Atlas could not make notes from this part: ${places.join(", ")}. Read it in the transcript.`;
}

/** What an answer cannot know: which meetings have no notes, or not yet, and names that two people share. */
export function answerLimits({
  shared = [],
  failed = [],
  partly = [],
  unread = [],
}) {
  const titles = (all) => all.map((title) => `“${title}”`).join(", ");
  return [
    shared.length &&
      `Several people are called ${shared.join(" and ")}, so all of them are shown. Ask with the full name for one.`,
    failed.length &&
      `The notes could not be made for ${titles(failed)}, so decisions and tasks from there are missing.`,
    partly.length &&
      `A part of ${titles(partly)} has no notes, so something from there can be missing.`,
    unread.length &&
      `Still being read: ${titles(unread)}. Ask again later for the full picture.`,
  ].filter(Boolean);
}

/**
 * Which meetings a question goes to: the ticked ones, otherwise the open one, otherwise all.
 * @returns {{ids: string[]|null, text: string}} null means all meetings of the workspace
 */
export function askScope({ meetings, ticked, openId }) {
  const here = meetings.filter(({ id }) => ticked.includes(id));
  if (here.length === 1) return { ids: [here[0].id], text: here[0].title };
  if (here.length)
    return {
      ids: here.map(({ id }) => id),
      text:
        here.length === meetings.length
          ? `all ${meetings.length} meetings`
          : `${here.length} ticked meetings`,
    };
  const open = meetings.find(({ id }) => id === openId);
  if (open) return { ids: [open.id], text: open.title };
  return {
    ids: null,
    text:
      meetings.length === 1
        ? "this meeting"
        : `all ${meetings.length} meetings`,
  };
}

/** What became of a note in a later meeting. */
export function resultText({ kind, result, laterMeetings }) {
  if (result === "changed") return "Changed later";
  if (result === "confirmed") return "Confirmed later";
  if (result === "done") return "Done";
  if (result === "answered") return "Answered later";
  if (result === "still open") return "Still open";
  if (kind === "decisions") return "";
  return laterMeetings ? "Nothing later found" : "";
}

/** The notes of all meetings, in the groups of the overview. */
export function groupNotes(notes) {
  const of = (kind) => notes.filter((note) => note.kind === kind);
  const isDone = ({ result }) => result === "done" || result === "answered";
  return {
    changed: of("decisions").filter(({ result }) => result === "changed"),
    openActions: of("actions").filter((note) => !isDone(note)),
    doneActions: of("actions").filter(isDone),
    openQuestions: of("questions").filter((note) => !isDone(note)),
    answered: of("questions").filter(isDone),
    decisions: of("decisions").filter(({ result }) => result !== "changed"),
  };
}

/** "by next Friday" is shown as it was said, with the day of the meeting beside it. */
export const dueText = (due, date) =>
  due ? `${due} (said on ${date ? dateText(date) : "an unknown date"})` : "";

/** The colour of a speaker: the same person always gets the same one of six. */
export const personIndex = (name, people) =>
  name ? Math.max(0, people.indexOf(name)) % 6 : -1;

/** Only files that Atlas reads as transcripts. */
export const isTranscript = (name) => /\.(vtt|srt|docx|txt)$/i.test(name);
