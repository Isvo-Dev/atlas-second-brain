const fs = require("fs");
const path = require("path");
const { v4: uuidv4 } = require("uuid");
const { closeThread, reopenThread } = require("./deletedThreads");

// The mark of a temporary chat is its slug: it is made together with the chat
// and cannot get lost. The chat window reads the same form in tempThreads.mjs.
const TEMPORARY_SLUG =
  /^atlas-temporary-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const PREFIX = "atlas-temporary-";
const temporarySlug = () => `${PREFIX}${uuidv4()}`;
const isTemporary = (thread) => TEMPORARY_SLUG.test(thread?.slug ?? "");

// Browsers slow the timers of a background window down to one a minute.
const QUIET_MS = 3 * 60_000;
const startedAt = Date.now();
/** @type {Map<number, number>} thread id to the last sign of an open window */
const lastSeen = new Map();

/**
 * A filter for messages, with those of temporary chats left out. For every list
 * or job that reads the messages of more than one chat.
 */
async function withoutTemporary(clause = {}) {
  const prisma = require("../prisma");
  const threads = await prisma.workspace_threads.findMany({
    where: { slug: { startsWith: PREFIX } },
    select: { id: true, slug: true },
  });
  const temporary = threads.filter(isTemporary);
  // The main chat of a workspace has no thread, and "not in" skips empty values.
  const notTemporary = [
    { thread_id: null },
    { thread_id: { notIn: temporary.map(({ id }) => id) } },
  ];
  return { AND: [clause, { OR: notTemporary }] };
}

/** An open window shows this chat. */
function markSeen(thread, now = Date.now()) {
  lastSeen.set(thread.id, now);
}

/**
 * True when a window can still have this chat open. Just after a start the
 * server has not heard from the open windows yet, so it cannot tell.
 */
function maybeOpen(thread, now = Date.now()) {
  return now - (lastSeen.get(thread.id) ?? startedAt) < QUIET_MS;
}

/** Full path of the stored copy of a parsed file, or null when it has none. */
function storedFilePath(parsedFile, uploadsPath) {
  try {
    const { location } = JSON.parse(parsedFile.metadata);
    // Only the name counts, so a stored file is never looked for elsewhere.
    return path.join(uploadsPath, path.basename(location));
  } catch {
    return null;
  }
}

function removeStoredFile(filePath) {
  try {
    fs.unlinkSync(filePath);
  } catch (error) {
    if (error.code === "ENOENT") return;
    // No row points at it any more, so cleanup-orphan-documents tries again.
    console.error("A file of a deleted chat could not be removed:", error);
  }
}

/** Removes the stored copies of files that no chat will hold. */
function removeStoredFiles(documents, uploadsPath) {
  documents
    .map((document) =>
      storedFilePath({ metadata: JSON.stringify(document) }, uploadsPath)
    )
    .filter(Boolean)
    .forEach(removeStoredFile);
}

/**
 * Deletes one thread for good: its messages, agent runs, attached files and the
 * thread itself. Rejects, with nothing deleted, when the database fails.
 * @param {Object} params
 * @param {import("@prisma/client").PrismaClient} params.prisma
 * @param {import("@prisma/client").workspace_threads} params.thread
 * @param {string} params.uploadsPath - the folder that holds attached files
 */
async function deleteThreadForever({ prisma, thread, uploadsPath }) {
  const id = thread?.id;
  // In a filter, null means the main chat and undefined means every chat.
  if (!Number.isInteger(id) || id <= 0)
    throw new Error("A thread can only be deleted by its own id.");

  let parsedFiles;
  // First, so that an answer still being written cannot save itself later.
  await closeThread(id);
  try {
    parsedFiles = await prisma.workspace_parsed_files.findMany({
      where: { threadId: id },
    });
    await prisma.$transaction([
      prisma.workspace_chats.deleteMany({ where: { thread_id: id } }),
      prisma.workspace_agent_invocations.deleteMany({
        where: { thread_id: id },
      }),
      prisma.workspace_parsed_files.deleteMany({ where: { threadId: id } }),
      prisma.workspace_threads.deleteMany({ where: { id } }),
    ]);
  } catch (error) {
    reopenThread(id);
    throw error;
  }
  lastSeen.delete(id);

  parsedFiles
    .map((parsedFile) => storedFilePath(parsedFile, uploadsPath))
    .filter(Boolean)
    .forEach(removeStoredFile);
}

module.exports = {
  deleteThreadForever,
  removeStoredFiles,
  temporarySlug,
  isTemporary,
  withoutTemporary,
  markSeen,
  maybeOpen,
};
