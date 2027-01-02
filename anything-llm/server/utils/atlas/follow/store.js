/**
 * What a workspace follows, in its own folder of the vault, so that follows of
 * two workspaces never mix and the backup of the vault holds them:
 * { workspaceId, follows: [...], setAside? }.
 *
 * Each change reads the file, changes it and writes it in one go, without a
 * pause in between. So two changes at the same time cannot lose each other.
 */
const fs = require("fs");
const path = require("path");
const { confineWithin, getVaultRoot, validateSlug } = require("../config");
const { replaceFile } = require("../replaceFile");

const NAME = "following.json";

function fileOf({ slug }) {
  const workspaces = path.join(getVaultRoot(), "workspaces");
  return confineWithin(
    workspaces,
    path.join(workspaces, validateSlug(slug), NAME)
  );
}

/** @returns {{follows: object[], setAside: {file: string, at: string}|null, damaged?: boolean}} */
function read(workspace) {
  let text;
  try {
    text = fs.readFileSync(fileOf(workspace), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return { follows: [], setAside: null };
    throw error;
  }
  try {
    const saved = JSON.parse(text);
    // A file of an earlier workspace with the same address says nothing about this one.
    if (saved.workspaceId !== workspace.id)
      return { follows: [], setAside: null };
    if (
      Array.isArray(saved.follows) &&
      saved.follows.every(
        (one) => one?.id && Array.isArray(one.seen) && Array.isArray(one.pieces)
      )
    )
      return { follows: saved.follows, setAside: saved.setAside ?? null };
  } catch {
    // Not whole.
  }
  return { follows: [], setAside: null, damaged: true };
}

/** What this workspace follows now. */
const readFollows = (workspace) => read(workspace).follows;

/** That the file was damaged, so that a person knows why follows are missing. */
function followNotice(workspace) {
  const { setAside, damaged } = read(workspace);
  return setAside || damaged
    ? "The list of what this workspace follows was damaged, so Atlas started a new one. Follow them again."
    : null;
}

/**
 * @template T
 * @param {(follows: object[]) => T} edit - changes the list itself
 * @returns {T}
 */
function changeFollows(workspace, edit) {
  const file = fileOf(workspace);
  const now = read(workspace);
  let { setAside } = now;
  if (now.damaged) {
    const at = new Date().toISOString();
    const name = `following.set-aside-${at.replace(/[:.]/g, "-")}.json`;
    fs.copyFileSync(file, path.join(path.dirname(file), name));
    setAside = { file: name, at };
  }
  const answer = edit(now.follows);
  if (!now.follows.length) setAside = now.damaged ? setAside : null;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  replaceFile(
    file,
    JSON.stringify({
      workspaceId: workspace.id,
      follows: now.follows,
      ...(setAside && { setAside }),
    })
  );
  return answer;
}

const hasFollow = (workspace, id) =>
  readFollows(workspace).some((one) => one.id === id);

/**
 * Changes one follow. Returns null, and writes nothing, when it is not there: a person stopped it in the meantime, or the workspace
 * was deleted and the list now belongs to a new one with the same name.
 */
const changeFollow = (workspace, id, edit) =>
  hasFollow(workspace, id)
    ? changeFollows(workspace, (follows) => {
        const follow = follows.find((one) => one.id === id);
        edit(follow);
        return follow;
      })
    : null;

/** Takes one follow out of the list and returns it. Null, and nothing is written, when it is not there. */
const takeFollow = (workspace, id) =>
  hasFollow(workspace, id)
    ? changeFollows(
        workspace,
        (follows) =>
          follows.splice(
            follows.findIndex((one) => one.id === id),
            1
          )[0]
      )
    : null;

/** After a workspace was deleted. It never throws: the workspace is gone either way. */
function forgetWorkspaceFollows(workspace) {
  try {
    const folder = path.dirname(fileOf(workspace));
    if (!fs.existsSync(folder)) return;
    for (const name of fs.readdirSync(folder))
      if (/^following\..*json(\.tmp)?$/.test(name))
        fs.rmSync(path.join(folder, name), { force: true });
  } catch (error) {
    console.error("[Atlas] Follows of a deleted workspace:", error.message);
  }
}

module.exports = {
  changeFollow,
  changeFollows,
  followNotice,
  forgetWorkspaceFollows,
  readFollows,
  takeFollow,
};
