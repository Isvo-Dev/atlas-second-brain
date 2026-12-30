/**
 * A skill is { id, name, about, command, prompt, steps, own }. Own skills are
 * the saved slash commands of the user. No "@/" imports here, so node can test
 * it directly.
 */

// A prompt that starts like this is worked out in steps, with tools.
const STEPS = /^@agent(?![\w-]):?\s*/;
// Commands Atlas itself uses; the server refuses them for own skills.
const BUILT_IN = ["/reset", "/img"];
const ABOUT_LENGTH = 100;
const COMMAND_LENGTH = 40;

/** What the user wrote, without the mark for working in steps. */
export const instructionOf = (prompt) => prompt.trim().replace(STEPS, "");

/** The instruction as it is saved. */
export const toPrompt = (instruction, steps) =>
  (steps ? "@agent " : "") + instructionOf(instruction);

function firstSentence(text) {
  const line = text.split("\n")[0].trim();
  const sentence = line.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? line;
  if (sentence.length <= ABOUT_LENGTH) return sentence;
  return `${sentence.slice(0, ABOUT_LENGTH).trimEnd()}…`;
}

export function fromPreset({ id, command, prompt, description }) {
  return {
    id,
    name: description?.trim() || command.slice(1),
    about: firstSentence(instructionOf(prompt)),
    command,
    prompt,
    steps: STEPS.test(prompt),
    own: true,
  };
}

/** A command made from the name that is not in `taken` and not built in. */
export function commandFor(name, taken) {
  const slug = name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, COMMAND_LENGTH)
    .replace(/^-|-$/g, "");
  const base = `/${slug || "skill"}`;
  const used = new Set([...taken, ...BUILT_IN]);
  let command = base;
  for (let n = 2; used.has(command); n++) command = `${base}-${n}`;
  return command;
}

/** An own command with the same name wins on the server, so only it is shown. */
export function mergeSkills(ready, own) {
  const taken = new Set(own.map(({ command }) => command));
  return [...ready.filter(({ command }) => !taken.has(command)), ...own];
}

/** The skills that hold every word of the search. */
export function findSkills(skills, search) {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return skills.filter(({ name, about, command }) => {
    const text = `${name} ${about} ${command ?? ""}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** True while a message is only a command that is being typed, like "/sum". */
export const isTypingCommand = (text) => /^\/\S*$/.test(text);

/**
 * What Enter does with a typed command: { send: true } when it is a whole
 * command that needs no question, { choose: skill } for the skill that fits
 * best, or null when no skill fits.
 */
export function onTypedCommand(typed, skills) {
  const text = typed.toLowerCase();
  const exact = skills.find(({ command }) => command?.toLowerCase() === text);
  if (exact) return needsQuestion(exact) ? { choose: exact } : { send: true };
  const found = findSkills(skills, typed.slice(1));
  const best =
    found.find(({ command }) => command?.toLowerCase().startsWith(text)) ??
    found[0];
  return best ? { choose: best } : null;
}

/** False when the skill can be sent, or opened, without a question. */
export const needsQuestion = (skill) =>
  !skill || !(skill.own || skill.questionOptional || skill.opens);

/** The text to send. The server puts the instruction in place of the command. */
export const toMessage = (skill, question) =>
  `${skill?.command ?? ""} ${question.trim()}`.trim();

/**
 * Reads a sent message back as { skill, question }, or null when it is not a
 * skill. Answers in steps are saved with the full instruction instead of the
 * command, so that counts too.
 */
export function fromMessage(text, skills) {
  if (!text) return null;
  for (const skill of skills) {
    if (!skill.command) continue;
    for (const start of [skill.command, instructionOf(skill.prompt)]) {
      if (!start || !text.startsWith(start)) continue;
      const rest = text.slice(start.length);
      if (!rest || /^\s/.test(rest)) return { skill, question: rest.trim() };
    }
  }
  return null;
}

/** Where the menu fits: above or below its button, inside the window. */
export function menuPosition(anchor, menuWidth, { width, height }) {
  const GAP = 6;
  const EDGE = 12;
  const above = anchor.top - GAP - EDGE;
  const below = height - anchor.bottom - GAP - EDGE;
  const left = Math.max(EDGE, Math.min(anchor.left, width - menuWidth - EDGE));
  const maxHeight = Math.min(460, Math.max(above, below));
  return above > below
    ? { left, bottom: height - anchor.top + GAP, maxHeight }
    : { left, top: anchor.bottom + GAP, maxHeight };
}
