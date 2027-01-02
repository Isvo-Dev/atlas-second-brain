/**
 * The phone relay and the watched folders can save files for a workspace that does not exist yet. The folder in the vault then looks
 * like the one that a deleted workspace left behind. Only the first may go to a new workspace with that name. So each time the server
 * notes what was saved for nobody, and a new workspace gets the folder only when this proves that no workspace ever had it.
 * Whenever something cannot be proved, the folder counts as one of a deleted workspace.
 */
const fs = require("fs");
const path = require("path");
const { confineWithin, getVaultRoot, validateSlug } = require("./config");
const { replaceFile } = require("./replaceFile");

const NOTE = "saved-for-nobody.json";

const folderOf = (slug) => {
  const all = path.join(getVaultRoot(), "workspaces");
  return confineWithin(all, path.join(all, validateSlug(slug)));
};

function namesIn(folder) {
  try {
    return fs.readdirSync(folder);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

/** @returns {{lastId: number, sources: string[], cards: string[]}|null} */
function readNote(slug) {
  try {
    const note = JSON.parse(
      fs.readFileSync(path.join(folderOf(slug), NOTE), "utf8")
    );
    return Number.isInteger(note.lastId) &&
      Array.isArray(note.sources) &&
      Array.isArray(note.cards)
      ? note
      : null;
  } catch {
    return null;
  }
}

/** The highest number that a workspace ever had, also a deleted one. */
async function lastWorkspaceId(prisma) {
  const [row] =
    await prisma.$queryRaw`SELECT seq FROM sqlite_sequence WHERE name = 'workspaces'`;
  return Number(row?.seq ?? 0);
}

const slugsNow = async (prisma) =>
  new Set(
    (await prisma.workspaces.findMany({ select: { slug: true } })).map(
      ({ slug }) => slug
    )
  );

/**
 * Call it before the file service saves, and the answer of it with what was saved.
 * @returns {Promise<(items: object[]) => Promise<void>>}
 */
async function beforeSync() {
  const prisma = require("../prisma");
  let before;
  try {
    before = {
      lastId: await lastWorkspaceId(prisma),
      slugs: await slugsNow(prisma),
      folders: new Set(namesIn(path.join(getVaultRoot(), "workspaces"))),
    };
  } catch (error) {
    console.error("[Atlas] Before a sync:", error.message);
    return async () => {};
  }
  return async (items) => {
    try {
      const now = await slugsNow(prisma);
      const saved = new Map();
      for (const item of items) {
        // What was there already was not saved by this sync.
        if (!item?.source_id || item.deduplicated) continue;
        if (!["synced", "ingested"].includes(item.status)) continue;
        const { workspace: slug } = item;
        if (!slug || before.slugs.has(slug) || now.has(slug)) continue;
        if (!saved.has(slug)) saved.set(slug, []);
        saved.get(slug).push(item);
      }
      for (const [slug, list] of saved) {
        const note = before.folders.has(slug)
          ? readNote(slug)
          : { lastId: before.lastId, sources: [], cards: [] };
        if (!note) continue;
        note.sources.push(...list.map((item) => item.source_id));
        note.cards.push(
          ...list
            .flatMap((item) => item.repo_cards ?? [])
            .map((card) => card.filename)
        );
        replaceFile(path.join(folderOf(slug), NOTE), JSON.stringify(note));
      }
    } catch (error) {
      console.error("[Atlas] After a sync:", error.message);
    }
  };
}

/** Whether every file in the folder was saved by a sync. Anything else can be from a deleted workspace. */
function holdsOnly(folder, { sources, cards }) {
  const isIn = (name, allowed) =>
    namesIn(path.join(folder, name)).every((file) => allowed.has(file));
  const manifest = JSON.parse(
    fs.readFileSync(path.join(folder, "01-originals/_manifest.json"), "utf8")
  );
  const files = manifest.sources.map((one) => one.stored_filename);
  return (
    manifest.sources.length > 0 &&
    manifest.sources.every((one) => sources.includes(one.source_id)) &&
    isIn(
      ".",
      new Set([
        NOTE,
        "CONTEXT.md",
        "references",
        "01-originals",
        "02-parsed",
        "03-notes",
      ])
    ) &&
    isIn("references", new Set()) &&
    isIn("03-notes", new Set(["_manifest.json"])) &&
    isIn(
      "02-parsed",
      new Set([...sources.map((id) => `${id}.md`), ...cards])
    ) &&
    isIn(
      "01-originals",
      new Set([
        "_manifest.json",
        ...files,
        ...files.map((file) => `${path.parse(file).name}-poster.jpg`),
      ])
    )
  );
}

/**
 * Gives a new workspace the folder that was filled for nobody.
 * @param {{id: number, slug: string}} workspace - just made, not used yet
 * @returns {Promise<string[]|null>} the ids of its sources, or null when somebody else may have had this folder
 */
async function takeSyncedFolder({ id, slug }) {
  try {
    const note = readNote(slug);
    if (!note || id <= note.lastId) return null;
    // A number that is missing belonged to a workspace that was deleted since, and nobody knows its name any more.
    const since = await require("../prisma").workspaces.count({
      where: { id: { gt: note.lastId, lt: id } },
    });
    if (since !== id - note.lastId - 1) return null;
    const folder = folderOf(slug);
    if (!holdsOnly(folder, note)) return null;
    // From now on the folder has an owner. When this fails, the workspace does not get it.
    fs.rmSync(path.join(folder, NOTE));
    return note.sources;
  } catch (error) {
    console.error("[Atlas] A folder from a sync:", error.message);
    return null;
  }
}

module.exports = { beforeSync, takeSyncedFolder };
