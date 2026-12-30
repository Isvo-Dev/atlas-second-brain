/**
 * The mark of a temporary chat is its slug, which the server makes together
 * with the chat (server/utils/atlas/temporaryChat.js). The server also leaves
 * temporary chats out of its lists.
 *
 * This device only remembers which ones it opened itself, because for those it
 * can tell at once whether a window still shows them.
 */
const TEMPORARY_SLUG =
  /^atlas-temporary-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const STORAGE_KEY = "atlas.temporary-chats-opened-here.v1";

export const isTempThread = (thread) => TEMPORARY_SLUG.test(thread ?? "");

function deviceStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** The slugs of the temporary chats that were opened on this device. */
export function openedHere(storage = deviceStorage()) {
  try {
    const saved = JSON.parse(storage?.getItem(STORAGE_KEY) || "[]");
    return Array.isArray(saved) ? saved.filter(isTempThread) : [];
  } catch {
    return [];
  }
}

function save(threads, storage) {
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify(threads));
  } catch {
    // Blocked or full. A leftover is then removed a few minutes later.
  }
}

export function rememberOpened(thread, storage = deviceStorage()) {
  save([...new Set([...openedHere(storage), thread])], storage);
}

export function forgetOpened(thread, storage = deviceStorage()) {
  save(
    openedHere(storage).filter((known) => known !== thread),
    storage
  );
}
