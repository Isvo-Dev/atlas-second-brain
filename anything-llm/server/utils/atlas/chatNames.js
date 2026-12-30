const MAX_LETTERS = 80;

/** A name for a chat from its first question. The sidebar cuts it where its own room ends. */
function chatNameFrom(prompt) {
  const text = String(prompt).replace(/\s+/g, " ").trim();
  const letters = [...text];
  if (letters.length <= MAX_LETTERS) return text;
  const start = letters.slice(0, MAX_LETTERS).join("");
  const lastSpace = start.lastIndexOf(" ");
  return `${lastSpace > start.length / 2 ? start.slice(0, lastSpace) : start}…`;
}

/**
 * Names a new chat after its first question. The model decides if the chat still
 * needs a name, but it keeps only 22 letters, so two chats could look the same.
 */
async function nameNewChat(
  { onRename = null, ...chat },
  WorkspaceThread = require("../../models/workspaceThread").WorkspaceThread
) {
  let renamed = null;
  await WorkspaceThread.autoRenameThread({
    ...chat,
    onRename: (thread) => (renamed = thread),
  });
  if (!renamed) return;
  const { thread } = await WorkspaceThread.update(renamed, {
    name: chatNameFrom(chat.prompt),
  });
  onRename?.(thread ?? renamed);
}

module.exports = { chatNameFrom, nameNewChat };
