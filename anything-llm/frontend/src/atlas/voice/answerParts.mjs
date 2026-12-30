export const ANSWER_PART_EVENT = "atlas_answer_part";

/**
 * What one message of a chat stream adds to the answer: {text}, {failed}, or null for nothing to hear.
 * When the answer ends is known from chatBusy, not from here.
 */
export function chatPart({ type, textResponse, error } = {}) {
  if (type === "abort" || (error && type?.startsWith("textResponse")))
    return { failed: true };
  if (type === "textResponseChunk" || type === "textResponse")
    return { text: textResponse ?? "" };
  return null;
}

/**
 * The same for a message of an agent. waits: it needs the person before it goes on.
 * streamed: this agent already sent its answer in pieces, so the whole text is a copy.
 */
export function agentPart(data, streamed = false) {
  if (!data) return null;
  if (data.type === "wssFailure") return { failed: true };
  if (["toolApprovalRequest", "clarificationRequest"].includes(data.type))
    return { waits: true };
  if (!data.type && typeof data.content === "string")
    return streamed ? null : { text: data.content };
  if (data.type !== "reportStreamEvent") return null;
  const { type, content } = data.content ?? {};
  return type === "textResponseChunk" || type === "fullTextResponse"
    ? { text: content ?? "" }
    : null;
}

export function announceAnswerPart(part) {
  if (part)
    window.dispatchEvent(new CustomEvent(ANSWER_PART_EVENT, { detail: part }));
}
