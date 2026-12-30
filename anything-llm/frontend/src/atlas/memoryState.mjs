/**
 * What the list shows for a memory. Only the server decides that one is not
 * used; an older server that says nothing leaves every memory as it was.
 * @param {{active?: boolean, inactiveReason?: string}} memory
 * @returns {{active: boolean, reason: string|null, canEdit: boolean}}
 */
export function memoryState({ active, inactiveReason }) {
  if (active !== false) return { active: true, reason: null, canEdit: true };
  return {
    active: false,
    reason: inactiveReason?.trim() || "Atlas does not use this memory.",
    canEdit: false,
  };
}
