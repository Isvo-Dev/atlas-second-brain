// Ask about a source, and which workspace it belongs to.

const PENDING_ASK = "atlas_pending_ask";

/**
 * Attaches a source to the chat of its own workspace, and only there. A source of another workspace waits until that workspace is open, so
 * the chat on screen never gets its name.
 * @param {object} doc - `doc.workspace` is the slug it belongs to, "" when unknown
 * @param {string|null} on.openSlug - the workspace whose chat is on screen
 * @param {(doc: object) => void} on.place
 * @param {(slug: string) => void} on.goTo - opens the chat of a workspace
 * @param {() => Storage} on.storage - a function, because reading it can throw
 * @returns {"here"|"there"|null} null when nobody knows the workspace
 */
export function askAbout(doc, { openSlug, place, goTo, storage }) {
  const slug = doc?.workspace;
  if (!slug) return null;
  if (slug === openSlug) {
    place(doc);
    return "here";
  }
  savePendingAsk(storage, slug, doc);
  goTo(slug);
  return "there";
}

export function savePendingAsk(storage, slug, doc) {
  try {
    storage().setItem(PENDING_ASK, JSON.stringify({ slug, doc }));
  } catch {}
}

export function takePendingAsk(storage, slug) {
  try {
    const pending = JSON.parse(storage().getItem(PENDING_ASK));
    if (!pending || pending.slug !== slug) return null;
    storage().removeItem(PENDING_ASK);
    return pending.doc ?? null;
  } catch {
    return null;
  }
}
