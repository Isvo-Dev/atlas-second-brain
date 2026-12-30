/**
 * Two kinds of chat: normal chats, which can read all workspaces (see
 * generalScope.mjs), and chats that belong to one workspace. Normal chats are kept in one workspace that is never shown
 * as a workspace. No "@/" imports here, so node can test it directly.
 */
export const GENERAL_CHAT_NAME = "General Chat";
export const GENERAL_CHAT_SLUG = "general-chat";

/** What a person reads where a list names the workspace of a chat. */
export const shownWorkspaceName = (workspace) =>
  isGeneralChat(workspace) ? "Normal chats" : workspace?.name;

/** True for the workspace that holds the normal chats. */
export function isGeneralChat(workspace) {
  if (!workspace) return false;
  return (
    workspace.slug === GENERAL_CHAT_SLUG ||
    (workspace.name || "").trim().toLowerCase() ===
      GENERAL_CHAT_NAME.toLowerCase()
  );
}

/** What a person reads when a workspace cannot have this name. */
export const NAME_TAKEN =
  "Atlas keeps your normal chats under this name. Choose another name.";

/** True for a name that would hide a workspace. The server checks it too. */
export const isReservedName = (name) =>
  /^[\W_]*general[\W_]+chat[\W_]*$/i.test(name ?? "");

/** The holder of the normal chats, or null, and the workspaces to show. */
export function splitWorkspaces(list = []) {
  return {
    general: list.find(isGeneralChat) ?? null,
    workspaces: list.filter((workspace) => !isGeneralChat(workspace)),
  };
}

/** Where a text can be saved: the preferred workspace if it is shown, else the first. */
export function saveTarget(workspaces, preferredSlug) {
  const preferred = workspaces.find(({ slug }) => slug === preferredSlug);
  return (preferred ?? workspaces[0])?.slug ?? "";
}
