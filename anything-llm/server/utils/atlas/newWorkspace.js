/**
 * A new workspace answers only from its own sources until somebody picks another
 * rule. models/workspace.js would pick "automatic", in which a model with tools
 * may answer without looking at the sources. The rule is here because git
 * ignores every models/ folder. Every route that makes a workspace uses it.
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const ANSWER_RULES = ["chat", "query", "automatic"];

function newWorkspaceFields(fields = {}) {
  return {
    ...fields,
    chatMode: ANSWER_RULES.includes(fields?.chatMode)
      ? fields.chatMode
      : "query",
  };
}

/** Only an administrator sets up and starts a sync. With several users, its files do not go to somebody else. */
async function maySeeSynced(creatorId) {
  if (!creatorId) return true;
  const { User } = require("../../models/user");
  return (await User.get({ id: creatorId }))?.role === "admin";
}

/**
 * The files of a deleted workspace stay in the vault, under its short name. A
 * new workspace with that name would show them, also to another person. So it
 * gets a short name that nobody had. The files stay where they are. Only a
 * folder that a sync filled, and that no workspace ever had, goes to it.
 * @returns {Promise<{workspace: object, sources?: string[], message?: string}>} message: what the person should know
 */
async function leaveOldFilesAlone(workspace, creatorId) {
  const { getVaultRoot } = require("./config");
  const taken = (slug) =>
    fs.existsSync(path.join(getVaultRoot(), "workspaces", slug));
  if (!taken(workspace.slug)) return { workspace };
  const { takeSyncedFolder } = require("./syncedFolders");
  const sources =
    (await maySeeSynced(creatorId)) && (await takeSyncedFolder(workspace));
  if (sources) return { workspace, sources };
  const prisma = require("../prisma");
  // The vault takes at most 63 letters. A fresh name that has files too is not taken either.
  let slug;
  do {
    slug = `${workspace.slug.slice(0, 54)}-${crypto.randomBytes(4).toString("hex")}`;
  } while (taken(slug));
  return {
    workspace: await prisma.workspaces.update({
      where: { id: workspace.id },
      data: { slug },
    }),
    message:
      "Your library already holds files under this name. They can be from a deleted workspace, so Atlas keeps them apart and this " +
      "workspace starts empty. If your phone or a folder sends files to this name, choose this workspace there in the settings.",
  };
}

/** Makes what a sync saved searchable. It goes on after the workspace is there. */
function readSynced({ slug }, sources) {
  require("./documents")
    .embedIngestedSidecarItems(
      sources.map((source_id) => ({ workspace: slug, source_id }))
    )
    .catch((error) =>
      console.error("[Atlas] Files from a sync:", error.message)
    );
}

/** Like Workspace.new, with the answer rule of Atlas, and closed to other apps. */
async function createWorkspace(name, creatorId = null, fields = {}) {
  const { Workspace } = require("../../models/workspace");
  const { closeToOtherApps } = require("./config");
  const made = await Workspace.new(name, creatorId, newWorkspaceFields(fields));
  if (!made.workspace) return made;
  try {
    const { workspace, sources, message } = await leaveOldFilesAlone(
      made.workspace,
      creatorId
    );
    made.workspace = workspace;
    await closeToOtherApps(workspace.slug);
    if (sources) readSynced(workspace, sources);
    return { ...made, message: message ?? made.message };
  } catch (error) {
    console.error("[Atlas] New workspace not closed:", error.message);
    await Workspace.delete({ id: made.workspace.id });
    return {
      workspace: null,
      message: "Atlas could not save its settings, so nothing was made.",
    };
  }
}

module.exports = { createWorkspace, newWorkspaceFields };
