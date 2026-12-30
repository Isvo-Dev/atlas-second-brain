/**
 * A passage of an answer that the next question is about. No "@/" imports
 * here, so node can test it directly.
 */

export const ASK_PASSAGE_EVENT = "atlas:ask-passage";
export const MAX_QUOTE = 1200;

const INTRO = "About this passage:";
// These work only when nothing else is in the message.
const BUILT_IN = /^\/reset$/i;

// Not in the browser's storage: a passage is text of a source.
const held = new Map();

/** The passage that waits in a chat, until it is sent, removed or the page is loaded again. */
export const heldPassage = (chat) => held.get(chat) ?? null;

export function holdPassage(chat, text) {
  if (text) held.set(chat, text);
  else held.delete(chat);
}

export function cleanQuote(selected) {
  const text = String(selected ?? "")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
  if (text.length <= MAX_QUOTE) return text;
  const cut = text.slice(0, MAX_QUOTE);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), MAX_QUOTE / 2)).trimEnd()}…`;
}

const block = (quote) =>
  `\n\n${INTRO}\n\n${quote
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n")}`;

/** The message to send. The question stays in front: a skill is told by its start. */
export function withQuote(message, quote) {
  const question = message.trim();
  if (!quote || !question || BUILT_IN.test(question)) return message;
  return question + block(quote);
}

/**
 * The same for words that are sent without the box, such as speech.
 * @param {{text: string, autoSubmit?: boolean, writeMode?: string, spoken?: string}} command
 * @param {string} draft - what stands in the box, which goes along unless it is replaced
 */
export function quoteCommand(command, quote, draft = "") {
  const { text = "", autoSubmit, writeMode = "replace", spoken } = command;
  const sent = (writeMode === "replace" ? "" : draft) + text;
  if (!quote || !autoSubmit || !sent.trim() || BUILT_IN.test(sent.trim()))
    return command;
  return {
    ...command,
    text: text.trimEnd() + block(quote),
    // What is kept as a draft when it cannot be sent now.
    spoken: spoken ?? text,
  };
}
