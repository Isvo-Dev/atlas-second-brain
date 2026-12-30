/** Changes Atlas makes to the message box, and how a chosen skill is kept. */
import { fromMessage } from "./skills/skills.mjs";

/** Dictated words as they go behind the draft: with a space, unless one is there. */
export const dictatedAfter = (draft, words) =>
  /\S$/.test(draft) && /^\S/.test(words) ? ` ${words}` : words;

/** One text for the chip and the draft, to store or to move them together. */
export const joinSkill = (skill, text) =>
  skill ? `${skill.command} ${text}` : text;

/**
 * Takes the skill out of a stored draft again. The rest keeps every space the
 * person typed. Only a command counts: a longer command, or a command further
 * on, is ordinary text.
 */
export function splitSkill(draft, skills) {
  const skill = skills.find(
    ({ command }) => command && draft.startsWith(`${command} `)
  );
  if (!skill) return { skill: null, text: draft };
  return { skill, text: draft.slice(skill.command.length + 1) };
}

/** A sent message as people read it: the name of the skill, not its command. */
export function readableMessage(message, skills) {
  const sent = fromMessage(message, skills);
  if (!sent) return message;
  const { skill, question } = sent;
  return question ? `${skill.name}: ${question}` : skill.name;
}
