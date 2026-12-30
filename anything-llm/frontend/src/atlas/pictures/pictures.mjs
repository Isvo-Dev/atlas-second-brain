// A question about a picture, and the model that may read it for this one question.

const READER_MIME = "application/x-atlas-picture-model";
const REPLACES_MIME = "application/x-atlas-replaces";

const LABELS = {
  only: "From your picture, not from your sources",
  sources: "Your picture was read too. These sources were also found",
  chat: "Your picture was read too. Earlier answers in this chat used your sources",
  earlier: "A picture from earlier in this chat was read too",
  tools: "Your picture was read too",
};

const hasPicture = (attachments = []) =>
  attachments.some(({ contentString }) =>
    /^data:image\//i.test(contentString ?? "")
  );

/**
 * What stands under an answer about the picture that went along, or null.
 * @param {string|null} use - what the server says about it
 * @param {object[]} asked - the attachments of the question. A task with tools says nothing itself.
 */
export const pictureLabel = (use, asked) =>
  LABELS[use] ?? (hasPicture(asked) ? LABELS.tools : null);

/**
 * The attachments of a question that is asked again. The server hides the old
 * message when the new answer is saved, and not before.
 */
export const withReplaced = (attachments = [], chatId) =>
  chatId
    ? [...attachments, { name: "replaces", mime: REPLACES_MIME, chatId }]
    : attachments;

/**
 * The attachments of a question that is sent again to the offered model. The mark
 * goes to the server only: the question in the chat keeps its own attachments.
 */
export const withReader = (attachments = [], model) => [
  ...attachments,
  { name: model, mime: READER_MIME, model },
];

/**
 * The last question of the chat, ready to be sent again to the offered model.
 * @returns {object|null} null when there is no question
 */
export function askAgainWith(model, history = []) {
  const at = history.findLastIndex(({ role }) => role === "user");
  if (at === -1) return null;
  const { content, attachments } = history[at];
  // The old answer, or the question that waits, whichever is there.
  const old = history.slice(at).findLast(({ chatId }) => chatId)?.chatId;
  return {
    text: content,
    autoSubmit: true,
    history: history.slice(0, at + 1),
    before: history,
    attachments: withReplaced(withReader(attachments, model), old),
  };
}
