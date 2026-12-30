/**
 * Keeps answers and files out of temporary chats that were deleted. An answer that is
 * still being written saves itself when it is done, which can be long after its
 * chat is gone. Messages have no link to their chat in the database, so the
 * database would accept them.
 *
 * Kept in memory: no answer outlives the server, and ids are never used twice.
 */
const deleted = new Set();
/** @type {Map<number, Set<Promise>>} writes that were let through and still run */
const writing = new Map();

/** The chats that a write creates rows for. None when that cannot be told. */
function threadsOf(args) {
  try {
    const rows = [args.data, args.create].flat().filter(Boolean);
    const ids = rows.map((row) => row.thread_id ?? row.threadId);
    return [...new Set(ids.filter(Boolean))];
  } catch {
    return [];
  }
}

/** Runs a write, or refuses it when it belongs to a deleted chat. */
async function guardWrite({ args, query }) {
  const threads = threadsOf(args);
  if (threads.some((id) => deleted.has(id)))
    throw new Error("This chat was deleted, so nothing more is saved in it.");
  const write = query(args);
  if (!threads.length) return write;
  const settled = Promise.resolve(write).catch(() => {});
  for (const id of threads) {
    if (!writing.has(id)) writing.set(id, new Set());
    writing.get(id).add(settled);
  }
  try {
    return await write;
  } finally {
    for (const id of threads) {
      writing.get(id)?.delete(settled);
      if (!writing.get(id)?.size) writing.delete(id);
    }
  }
}

/** From here on nothing is saved in the chat. Waits for writes under way. */
async function closeThread(id) {
  deleted.add(id);
  await Promise.all(writing.get(id) ?? []);
}

/** The chat could not be deleted, so it goes on as before. */
function reopenThread(id) {
  deleted.delete(id);
}

const GUARD = {
  query: {
    workspace_chats: {
      create: guardWrite,
      createMany: guardWrite,
      upsert: guardWrite,
    },
    workspace_agent_invocations: { create: guardWrite },
    workspace_parsed_files: { createManyAndReturn: guardWrite },
  },
};

module.exports = { GUARD, guardWrite, closeThread, reopenThread };
