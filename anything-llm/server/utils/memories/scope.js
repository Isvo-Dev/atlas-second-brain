/**
 * Atlas scope rule for memories: a memory reaches the model only in the workspace it was saved in.
 *
 * AnythingLLM also has "global" memories, which go to every workspace. In Atlas workspaces are separate clients, so
 * global memories are inactive: they stay stored and can be deleted, but are never sent, created or changed.
 * The rule is here and not in models/memory.js, because git ignores every models/ folder.
 */
const GLOBAL_INACTIVE =
  "Atlas does not use global memories, because they would reach every workspace. Save the memory in the workspace where it belongs.";

/**
 * The memories that may be sent to a model on behalf of this workspace.
 * @param {object[]} memories
 * @param {number} workspaceId
 * @returns {object[]}
 */
function fromWorkspace(memories, workspaceId) {
  if (!Number.isInteger(workspaceId)) return [];
  return memories.filter(
    (m) => m.scope === "workspace" && m.workspaceId === workspaceId
  );
}

/**
 * What automatic extraction may save. The scope and the updateId come from a model and are not trusted: everything
 * belongs to the workspace of the chats, and only memories that workspace already has may be updated.
 * @param {object[]} extracted
 * @param {object[]} workspaceMemories - the memories of the workspace the chats are from
 * @returns {object[]}
 */
function extractedForWorkspace(extracted, workspaceMemories) {
  const known = new Set(workspaceMemories.map((m) => m.id));
  return extracted
    .filter((m) => m.action !== "update" || known.has(m.updateId))
    .map((m) => ({ ...m, scope: "WORKSPACE" }));
}

/** Marks memories for a screen that lists them. */
function withActive(memories, active) {
  return memories.map((m) => ({
    ...m,
    active,
    ...(active ? {} : { inactiveReason: GLOBAL_INACTIVE }),
  }));
}

module.exports = {
  GLOBAL_INACTIVE,
  fromWorkspace,
  extractedForWorkspace,
  withActive,
};
