/**
 * What the person allowed in each workspace. Everything is off until then, also
 * in workspaces that are older than this file.
 */
const fs = require("fs");
const path = require("path");

const policyFile = () =>
  path.join(
    process.env.STORAGE_DIR
      ? path.resolve(process.env.STORAGE_DIR)
      : path.resolve(__dirname, "../../storage"),
    "atlas-policy",
    "workspaces.json"
  );

const BUSY = ["EPERM", "EACCES", "EBUSY"];

/**
 * Windows refuses to replace a file while another program reads it, such as a
 * virus scanner. That takes a moment, so this tries again for half a second.
 */
function replaceFile(from, to) {
  for (let left = 25; ; left--) {
    try {
      return fs.renameSync(from, to);
    } catch (error) {
      if (!left || !BUSY.includes(error.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
}

/** Writes a JSON file in one step, so that a crash never leaves half a file. */
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(data, null, 2), { mode: 0o600 });
  replaceFile(temporary, file);
}

/** A missing file is empty. A damaged one is an error, never a permission. */
function readJson(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${path.basename(file)} is damaged and cannot be read.`);
  }
}

/**
 * The saved entry of this workspace. After a restore, the same number can belong
 * to another workspace, so the time it was made has to match as well.
 */
function savedEntry(all, { id, createdAt }) {
  const saved = Object.hasOwn(all, String(id)) ? all[id] : null;
  const made = new Date(createdAt ?? NaN).getTime();
  return saved && made && saved.createdAt === made ? saved : {};
}

/**
 * @typedef {object} WorkspacePolicy
 * @property {boolean} webSearch - The agent may ask to search the web and to read web pages
 */

const NAMES = ["webSearch"];

/** @returns {WorkspacePolicy} */
function workspacePolicy(workspace) {
  const saved = savedEntry(readJson(policyFile()), workspace);
  return { webSearch: saved.webSearch === true };
}

/**
 * @param {{id: number, createdAt: Date|string}} workspace
 * @param {Partial<WorkspacePolicy>} changes
 * @returns {WorkspacePolicy}
 */
function changeWorkspacePolicy(workspace, changes) {
  const names = Object.keys(changes ?? {});
  if (
    !names.length ||
    names.some(
      (name) => !NAMES.includes(name) || typeof changes[name] !== "boolean"
    )
  )
    throw new Error(
      `Invalid setting. Use true or false for ${NAMES.join(", ")}.`
    );
  const all = readJson(policyFile());
  writeJson(policyFile(), {
    ...all,
    [workspace.id]: {
      ...savedEntry(all, workspace),
      ...changes,
      createdAt: new Date(workspace.createdAt).getTime(),
    },
  });
  return workspacePolicy(workspace);
}

module.exports = {
  changeWorkspacePolicy,
  readJson,
  workspacePolicy,
  writeJson,
};
