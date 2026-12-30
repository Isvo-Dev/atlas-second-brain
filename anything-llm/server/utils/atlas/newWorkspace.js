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

/**
 * The files of a deleted workspace stay in the vault, under its short name. A
 * new workspace with that name would show them, also to another person. So it
 * gets a short name that nobody had. The files stay where they are.
 */
async function leaveOldFilesAlone(workspace) {
  const { getVaultRoot } = require("./config");
  const taken = (slug) =>
    fs.existsSync(path.join(getVaultRoot(), "workspaces", slug));
  if (!taken(workspace.slug)) return workspace;
  const prisma = require("../prisma");
  // The vault takes at most 63 letters. A fresh name that has files too is not taken either.
  let slug;
  do {
    slug = `${workspace.slug.slice(0, 54)}-${crypto.randomBytes(4).toString("hex")}`;
  } while (taken(slug));
  return await prisma.workspaces.update({
    where: { id: workspace.id },
    data: { slug },
  });
}

/** Like Workspace.new, with the answer rule of Atlas, and closed to other apps. */
async function createWorkspace(name, creatorId = null, fields = {}) {
  const { Workspace } = require("../../models/workspace");
  const { closeToOtherApps } = require("./config");
  const made = await Workspace.new(name, creatorId, newWorkspaceFields(fields));
  if (!made.workspace) return made;
  try {
    made.workspace = await leaveOldFilesAlone(made.workspace);
    await closeToOtherApps(made.workspace.slug);
    return made;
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
