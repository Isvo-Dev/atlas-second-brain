// A page that is loaded again loses the files in its message box. This remembers the question they belong to, and their
// names, so that the next page can say so. It is kept for this tab only, and only while the box with the files is open.

const KEY = "atlas.unsent-files.v1";

function withStorage(work) {
  try {
    return work(globalThis.sessionStorage);
  } catch {
    // Blocked or full. The question then has only its draft.
    return null;
  }
}

const read = () => withStorage((storage) => JSON.parse(storage.getItem(KEY)));

/**
 * @param {{path: string, thread: string|null, text: string, files: string[]}} question
 *   files: the names of those that would be gone
 */
export const rememberUnsent = (question) =>
  withStorage((storage) => storage.setItem(KEY, JSON.stringify(question)));

export const forgetUnsent = () =>
  withStorage((storage) => storage.removeItem(KEY));

/** The files got a new chat, which can have an address of its own. */
export function moveUnsent(thread) {
  const question = read();
  if (question) rememberUnsent({ ...question, thread });
}

// Read once, when the page is loaded. What is written later belongs to this page.
let left = read();
forgetUnsent();

/** The question that this address had when the page was loaded again, or null. */
export function unsentAt(path) {
  if (!left?.text) return null;
  const moved = left.thread && path.endsWith(`/t/${left.thread}`);
  return path === left.path || moved ? left : null;
}

/** Called when a message box is open, so that no later one takes the question again. */
export function unsentIsShown() {
  left = null;
}
