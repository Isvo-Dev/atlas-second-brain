/**
 * The file with the topics of one workspace, in its own folder of the vault, so
 * topics never mix and the backup of the vault holds them:
 * { workspaceId, sources: { [sourceId]: { topics, by, at } }, setAside? }.
 * Links between sources can use it later.
 */
const fs = require("fs");
const path = require("path");
const { setTimeout: pause } = require("node:timers/promises");
const { confineWithin, getVaultRoot, validateSlug } = require("./config");

// Another program, such as a backup or a virus scanner, can hold the file for a moment.
const HELD = ["EACCES", "EBUSY", "EPERM"];
const WAITS_MS = [100, 200, 400, 800, 1500, 2000, 2500];
const ASIDE = /^topics\.set-aside-.*\.json$/;

function fileOf({ slug }) {
  const workspaces = path.join(getVaultRoot(), "workspaces");
  return confineWithin(
    workspaces,
    path.join(workspaces, validateSlug(slug), "topics.json")
  );
}

async function patiently(action) {
  for (const wait of WAITS_MS) {
    try {
      return action();
    } catch (error) {
      if (!HELD.includes(error.code)) throw error;
      await pause(wait);
    }
  }
  return action();
}

const isObject = (value) =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const isRecord = (record) =>
  isObject(record) &&
  ["model", "person"].includes(record.by) &&
  Array.isArray(record.topics) &&
  record.topics.every((topic) => typeof topic === "string");

/**
 * What the file holds now. `damaged` is also true for a file of an earlier workspace with the same address. Of a file that
 * is damaged in some places, the good records still count.
 * @returns {{sources: object, setAside: {file: string, at: string}|null, damaged: boolean}}
 */
function readTopicsFile(workspace) {
  let text;
  try {
    text = fs.readFileSync(fileOf(workspace), "utf8");
  } catch (error) {
    if (error.code === "ENOENT")
      return { sources: {}, setAside: null, damaged: false };
    throw error;
  }
  let saved = null;
  try {
    saved = JSON.parse(text);
  } catch {
    // Not whole. It is set aside before the next change.
  }
  if (saved?.workspaceId !== workspace.id || !isObject(saved.sources))
    return { sources: {}, setAside: null, damaged: true };
  const all = Object.entries(saved.sources);
  const good = all.filter(([, record]) => isRecord(record));
  return {
    sources: Object.fromEntries(good),
    setAside: saved.setAside ?? null,
    damaged: good.length < all.length,
  };
}

/** In one step and first on the disk, so that a crash or a power cut never leaves half a file. */
async function write(file, content) {
  const part = `${file}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await patiently(() =>
    fs.writeFileSync(part, JSON.stringify(content, null, 2), { flush: true })
  );
  await patiently(() => fs.renameSync(part, file));
}

/** @type {Map<string, Promise<void>>} the last change of each file */
const turns = new Map();

/** One after the other for each file, so that every change starts from the one before it. */
function inTurn(file, run) {
  const turn = (turns.get(file) ?? Promise.resolve()).then(run);
  const done = turn
    .catch(() => {})
    .then(() => {
      if (turns.get(file) === done) turns.delete(file);
    });
  turns.set(file, done);
  return turn;
}

/**
 * Changes the records. A damaged file is kept under another name first.
 * @param {{id: number, slug: string}} workspace
 * @param {(sources: object) => object|null} edit - the new records, or null to leave them as they are
 */
function changeTopicsFile(workspace, edit) {
  const file = fileOf(workspace);
  return inTurn(file, async () => {
    const now = await patiently(() => readTopicsFile(workspace));
    const sources = edit(now.sources);
    if (!sources && !now.damaged) return;
    let { setAside } = now;
    if (now.damaged) {
      const at = new Date().toISOString();
      const name = `topics.set-aside-${at.replace(/[:.]/g, "-")}.json`;
      await patiently(() =>
        fs.copyFileSync(
          file,
          path.join(path.dirname(file), name),
          fs.constants.COPYFILE_EXCL
        )
      );
      setAside = { file: name, at };
    }
    await write(file, {
      workspaceId: workspace.id,
      sources: sources ?? now.sources,
      ...(setAside ? { setAside } : {}),
    });
  });
}

/** Sets a damaged file aside, unless a change of the file is under way that does it. */
function repairTopicsFile(workspace) {
  if (turns.has(fileOf(workspace))) return;
  changeTopicsFile(workspace, () => null).catch((error) =>
    console.error("[Atlas] A damaged topics file stays:", error.message)
  );
}

/** For a workspace that was deleted: the file and what was set aside. */
function deleteTopicsFile(workspace) {
  const file = fileOf(workspace);
  return inTurn(file, async () => {
    const folder = path.dirname(file);
    if (!fs.existsSync(folder)) return;
    for (const name of fs.readdirSync(folder))
      if (["topics.json", "topics.json.tmp"].includes(name) || ASIDE.test(name))
        await patiently(() => fs.rmSync(path.join(folder, name)));
  });
}

module.exports = {
  changeTopicsFile,
  deleteTopicsFile,
  readTopicsFile,
  repairTopicsFile,
};
