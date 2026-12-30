/**
 * An answer that is written again (Regenerate), or a question that waited for a
 * model that reads pictures. The old message stays in the chat until the new
 * answer is saved, so that nothing is lost when no new answer comes. The model
 * does not get it: the page names it with the question.
 */
const REPLACES_MIME = "application/x-atlas-replaces";

const isMark = (attachment) => attachment?.mime === REPLACES_MIME;

/** Takes the mark out of the files. `replaces` is the id of the old message, or null. */
function splitReplaced(attachments) {
  const all = Array.isArray(attachments) ? attachments : [];
  const id = Number(all.find(isMark)?.chatId);
  return {
    rest: all.filter((attachment) => !isMark(attachment)),
    replaces: Number.isInteger(id) && id > 0 ? id : null,
  };
}

/** The mark, to hand it on with the files of a task with tools. */
const markReplaced = (chatId) => ({ mime: REPLACES_MIME, chatId });

const withoutReplaced = (rows, replaces) =>
  replaces === null ? rows : rows.filter(({ id }) => id !== replaces);

/** Hides the old message, only in the chat of the new one. It still counts for a daily limit. */
async function hideReplaced(replaces, { workspaceId, userId, threadId }) {
  if (replaces === null) return;
  const { WorkspaceChats } = require("../../models/workspaceChats");
  await WorkspaceChats.markThreadHistoryInvalidV2({
    id: replaces,
    workspaceId: Number(workspaceId),
    user_id: userId ?? null,
    thread_id: threadId ?? null,
  });
}

module.exports = {
  REPLACES_MIME,
  hideReplaced,
  markReplaced,
  splitReplaced,
  withoutReplaced,
};
