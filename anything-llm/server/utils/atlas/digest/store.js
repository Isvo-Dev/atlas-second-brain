/**
 * The saved summaries of a workspace, one file for each source, in the folder of that workspace in the vault. So they never
 * mix, and the backup of the vault holds them.
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { confineWithin, getVaultRoot, validateSlug } = require("../config");
const { replaceFile } = require("../replaceFile");

const hashOf = (text) => crypto.createHash("sha256").update(text).digest("hex");

function folderOf({ slug }) {
  const workspaces = path.join(getVaultRoot(), "workspaces");
  return confineWithin(
    workspaces,
    path.join(workspaces, validateSlug(slug), "digests")
  );
}
const fileOf = (workspace, docpath) =>
  path.join(folderOf(workspace), `${hashOf(docpath).slice(0, 32)}.json`);

/** What was saved about this source, or null. A file of an earlier workspace with the same address does not count. */
function readDigest(workspace, docpath) {
  try {
    const saved = JSON.parse(
      fs.readFileSync(fileOf(workspace, docpath), "utf8")
    );
    return saved?.workspaceId === workspace.id &&
      saved.docpath === docpath &&
      Array.isArray(saved.parts)
      ? saved
      : null;
  } catch (error) {
    if (error.code !== "ENOENT")
      console.error("[Atlas] A saved summary cannot be read:", error.message);
    return null;
  }
}

function writeDigest(workspace, digest) {
  const file = fileOf(workspace, digest.docpath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  replaceFile(file, JSON.stringify({ ...digest, workspaceId: workspace.id }));
}

/** For sources that were deleted. It never throws: the source is gone either way. */
function forgetDigests(workspace, docpaths) {
  for (const docpath of docpaths)
    try {
      fs.rmSync(fileOf(workspace, docpath), { force: true });
    } catch (error) {
      console.error(
        "[Atlas] The summary of a deleted source stays:",
        error.message
      );
    }
}

/** For a workspace that was deleted. */
function forgetWorkspaceDigests(workspace) {
  try {
    fs.rmSync(folderOf(workspace), { recursive: true, force: true });
  } catch (error) {
    console.error(
      "[Atlas] The summaries of a deleted workspace stay:",
      error.message
    );
  }
}

module.exports = {
  forgetDigests,
  forgetWorkspaceDigests,
  hashOf,
  readDigest,
  writeDigest,
};
