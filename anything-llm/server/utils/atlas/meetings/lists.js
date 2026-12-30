/**
 * Questions that ask for a list, such as "What does Tom still have to do?" or "Which decisions changed?". The notes already hold the
 * answer, each with its line, so the model is not asked again: a small model mixes the tasks of different people.
 */
const { outcomes } = require("./connections");
const { askedPeople, stems } = require("./words");

const ABOUT = {
  decisions:
    /\b(?:decid\w*|decisions?|agreed|agreements?)\b|entsch\w*|beschl\w*/i,
  questions: /\bquestions?\b|\bunanswered\b|\bfragen?\b/i,
  actions:
    /\b(?:actions?|tasks?|to-?dos?|(?:have|has|had|need|needs) to do|promis\w+|action items?|responsible|outstanding|aufgaben?)\b/i,
};
const CHANGED = /\bchang\w*|\breplaced?\b|\bmoved\b|geändert/i;
const OPEN =
  /\b(?:open|still|left|outstanding|not (?:yet )?(?:done|finished|answered)|unanswered|have to do|has to do|needs? to do|offen\w*|noch)\b/i;
const DONE = /\b(?:done|finished|completed|answered|closed|erledigt)\b/i;

/** Words that ask, but name no subject. "What did we decide about the tape?" has one, and then the lines have to be searched. */
const ASKING = stems(
  "what which when list show tell give have open still left done finished completed answered unanswered outstanding decisions decided decide decision agreed agreement " +
    "questions question actions action tasks task todos items promised promise promises responsible changed change changes replaced moved later since first meeting meetings " +
    "everyone everybody person name project during between overview summary summarise there were made make need needs without answer answers were taken remain remaining"
);
const COMMON_ASKING = /^(?:first|last|this|that|these|those)$/;

/** @returns {{kind: string, who: string[], state: string|null}|null} null when the question is about something else */
function readQuestion(question, meetings) {
  // "Actions" can stand beside "open questions"; two kinds at once are left to the search.
  const kinds = Object.keys(ABOUT).filter((kind) => ABOUT[kind].test(question));
  if (kinds.length !== 1) return null;
  const [kind] = kinds;
  const people = [...new Set(meetings.flatMap((meeting) => meeting.people))];
  const { who, shared } = askedPeople(question, people);
  const names = stems(who.join(" "));
  const subject = [...stems(question)].filter(
    (word) => !ASKING.has(word) && !names.has(word) && !COMMON_ASKING.test(word)
  );
  if (subject.length) return null;
  if (/\b(?:why|how many|warum|how much|wie viele)\b/i.test(question))
    return null;
  // A capital letter inside the question can be a name that these meetings do not know.
  const unknown = question
    .split(/\s+/)
    .slice(1)
    .some(
      (word) =>
        /^\p{Lu}\p{Ll}/u.test(word) &&
        !who.some((name) => name.includes(word.replace(/[^\p{L}].*$/u, "")))
    );
  if (unknown) return null;
  if (kind === "decisions")
    return {
      kind,
      who,
      shared,
      state: CHANGED.test(question) ? "changed" : null,
    };
  const isOpen = OPEN.test(question);
  return {
    kind,
    who,
    shared,
    state: isOpen ? "open" : DONE.test(question) ? "done" : null,
  };
}

const NONE = {
  decisions: "No decision was found",
  actions: "No task was found",
  questions: "No question was found",
};

/**
 * Only from the meetings that have notes. The answer to a question tells which ones have none.
 * @returns {{found: boolean, points: object[], none?: string, shared: string[]}|null} null when the question asks for no list
 */
function answerFromNotes({ question, meetings: asking, checks }) {
  const asked = readQuestion(question, asking);
  if (!asked) return null;
  const meetings = asking.filter(({ notes }) => notes);
  const { kind, who, shared, state } = asked;
  const isDone = ({ result }) => result === "done" || result === "answered";
  const lineOf = ({ meeting, line }) =>
    meetings.find(({ id }) => id === meeting).lines[line];
  const notes = outcomes(meetings, checks).filter(
    (note) =>
      note.kind === kind &&
      (!who.length ||
        who.includes(kind === "actions" ? note.who : lineOf(note).who)) &&
      (state === "changed"
        ? note.result === "changed"
        : state === "open"
          ? !isDone(note)
          : state === "done"
            ? isDone(note)
            : true)
  );
  const points = notes.map((note) => {
    const lines = [{ meeting: note.meeting, line: note.line }];
    if (note.at) lines.push(note.at);
    if (note.result === "changed")
      return {
        text: `Now: ${lineOf(note.at).text} Before: ${note.text}`,
        lines: lines.reverse(),
      };
    const result =
      kind === "decisions" || !note.result
        ? ""
        : ` (${{ done: "done", answered: "answered later", "still open": "still open" }[note.result]})`;
    const text = note.text.replace(/[.\s]+$/, "");
    const when = note.due && !text.includes(note.due) ? `, ${note.due}` : "";
    return {
      text:
        kind === "actions"
          ? `${note.who ?? "Nobody named"}: ${text}${when}${result}`
          : `${note.text}${result}`,
      lines,
    };
  });
  return points.length
    ? {
        found: true,
        points,
        left: 0,
        fromNotes: true,
        open: state === "open",
        shared,
      }
    : {
        found: false,
        points,
        left: 0,
        fromNotes: true,
        none: NONE[kind],
        shared,
      };
}

module.exports = { answerFromNotes, readQuestion };
