/**
 * The rules of temporary chats, without React or the browser: which chats an
 * open window still uses, and how one is deleted.
 * `locks` is the browser's lock manager. It only exists on a secure address.
 */
const BEAT_MS = 20_000;
// Longer than the server waits for a sign of life after its own start.
const SECOND_LOOK_MS = 3.5 * 60_000;

const lockName = (thread) => `atlas.temporary-chat:${thread}`;

/**
 * Marks a chat as open in this window: with a lock for the other windows of
 * this browser, and with a sign of life to the server for other devices.
 * Returns the function that lets it go.
 */
export function markInUse(thread, { locks, beat }) {
  beat();
  const timer = setInterval(beat, BEAT_MS);
  let release = () => {};
  if (locks) {
    const released = new Promise((resolve) => (release = resolve));
    locks
      .request(lockName(thread), { mode: "shared" }, () => released)
      .catch((error) => console.error("Could not mark the chat:", error));
  }
  return () => {
    clearInterval(timer);
    release();
  };
}

/** Runs `task`, unless a window of this browser uses the chat. */
async function whenUnlocked(thread, task, locks) {
  if (!locks) return task();
  return locks.request(lockName(thread), { ifAvailable: true }, (lock) =>
    lock ? task() : null
  );
}

/**
 * Resolves to "deleted", "missing" or "failed". A missing chat is not a deleted
 * one: it can also belong to another person.
 */
export async function deleteForever(
  { workspace, thread },
  { request, apiBase, headers }
) {
  try {
    const response = await request(
      `${apiBase}/workspace/${workspace}/thread/${thread}/forever`,
      { method: "DELETE", headers }
    );
    if (response.ok) return "deleted";
    return response.status === 404 ? "missing" : "failed";
  } catch (error) {
    console.error("The temporary chat could not be deleted:", error);
    return "failed";
  }
}

/**
 * Deletes the chats that no window uses. The one at `address` is about to open
 * in this window, for example after a reload.
 * @param {Object} props
 * @param {{workspace: string, thread: string, maybeOpen: boolean}[]} props.chats - from the server, only those of this user
 * @param {string[]} props.openedHere - chats that this browser opened. Only its locks count for them, so they go at once.
 * @param {(chat: object) => Promise<string>} props.remove
 * @param {(chat: object) => void} props.forget
 * @returns {Promise<number>} how many stay because a window may have them open
 */
export async function cleanUp({
  chats,
  openedHere,
  address,
  remove,
  forget,
  locks,
}) {
  let undecided = 0;
  for (const chat of chats) {
    if (address.includes(`/t/${chat.thread}`)) continue;
    const known = Boolean(locks) && openedHere.includes(chat.thread);
    if (chat.maybeOpen && !known) {
      undecided += 1;
      continue;
    }
    const result = await whenUnlocked(chat.thread, () => remove(chat), locks);
    if (result === "deleted") forget(chat);
  }
  return undecided;
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Just after its own start the server cannot tell which chats are still open.
 * Once it has heard from the open windows, the rest goes too.
 * @param {() => Promise<number>} look - cleans up and says how many it left
 */
export async function cleanUpTwice(look, wait = pause) {
  if (!(await look())) return;
  await wait(SECOND_LOOK_MS);
  await look();
}

export function confirmQuestion(messageCount) {
  const messages =
    messageCount === 1 ? "1 message" : `${messageCount} messages`;
  return `Delete this chat and its ${messages}? It cannot be brought back.`;
}
