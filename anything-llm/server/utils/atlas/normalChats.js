/**
 * Normal chats belong to no workspace. They are kept in one that is never shown
 * as a workspace. The chat window finds it the same way, in
 * frontend/src/atlas/chatScope.mjs.
 */
const SLUG = "general-chat";
const NAME = "general chat";

function holdsNormalChats(workspace) {
  if (!workspace) return false;
  return (
    workspace.slug === SLUG ||
    String(workspace.name || "")
      .trim()
      .toLowerCase() === NAME
  );
}

const NO_SOURCES_HERE =
  "Normal chats keep no sources of their own. Choose a workspace to save this in.";

/** What a person reads where a list or file names the workspace of a chat. */
const shownWorkspaceName = (workspace) =>
  holdsNormalChats(workspace) ? "Normal chats" : workspace.name;

module.exports = { holdsNormalChats, shownWorkspaceName, NO_SOURCES_HERE };
