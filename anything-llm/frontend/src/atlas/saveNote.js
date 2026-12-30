import AtlasAPI from "./api";

/**
 * Saves a note. When it holds content of other workspaces, the person first
 * reads which ones. Resolves to null when they decide not to save it.
 */
export async function saveNoteAfterWarning(slug, note) {
  try {
    return await AtlasAPI.saveNote(slug, note);
  } catch (error) {
    if (error.status !== 409 || !error.data?.other_workspaces) throw error;
    if (!window.confirm(`${error.message}\n\nSave it anyway?`)) return null;
    return AtlasAPI.saveNote(slug, { ...note, acceptOtherWorkspaces: true });
  }
}
