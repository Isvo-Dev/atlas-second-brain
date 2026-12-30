/**
 * All workspaces share one folder of documents. A role can have the
 * right to manage documents without the right to reach every workspace. Such a
 * person gets only the documents of their own workspaces.
 */
const fs = require("fs");
const path = require("path");
const { PERMISSIONS, userCan } = require("../permissions");
const { multiUserMode, userFromSession } = require("../http");

const NOT_YOURS = "This document is not in one of your workspaces.";

/**
 * True when this is the exact place of a document. Windows also finds a file by
 * another spelling, and that one would not be found in the list of documents.
 */
function isExactPath(docpath) {
  const { documentsPath } = require("../files");
  try {
    if (typeof docpath !== "string") return false;
    const root = fs.realpathSync.native(documentsPath);
    const real = fs.realpathSync.native(path.join(root, docpath));
    return path.relative(root, real).replaceAll("\\", "/") === docpath;
  } catch {
    return false;
  }
}

/**
 * Which of these documents the person may use, or null when they may use all.
 * `read`: it is in one of their workspaces. `remove`: and in no other one, because it
 * is removed everywhere. `add`: like read, or it is in no workspace yet, as just after
 * an upload. Its name holds a random part, and only `read` would tell it.
 * @returns {Promise<{read: string[], add: string[], remove: string[]}|null>}
 */
async function ownDocuments(docpaths, request, response) {
  if (!multiUserMode(response)) return null;
  const user = await userFromSession(request, response);
  if (userCan(user, PERMISSIONS.workspacesViewAll)) return null;

  const { Document } = require("../../models/documents");
  const { Workspace } = require("../../models/workspace");
  const exact = [docpaths].flat().filter(isExactPath);
  const own = new Set(
    (await Workspace.whereWithUser(user)).map(({ id }) => id)
  );
  const rows = await Document.where({ docpath: { in: exact } });
  const places = (docpath) =>
    rows
      .filter((row) => row.docpath === docpath)
      .map(({ workspaceId }) => own.has(workspaceId));
  const read = exact.filter((docpath) => places(docpath).includes(true));
  return {
    read,
    add: exact.filter(
      (docpath) => read.includes(docpath) || !places(docpath).length
    ),
    remove: read.filter((docpath) => !places(docpath).includes(false)),
  };
}

/** Answers 403 and returns true when one of these documents is not the person's own. */
async function refusesDocuments(action, docpaths, request, response) {
  const own = await ownDocuments(docpaths, request, response);
  if (!own || [docpaths].flat().every((one) => own[action].includes(one)))
    return false;
  response
    .status(403)
    .json({ success: false, error: NOT_YOURS, message: NOT_YOURS });
  return true;
}

/** Answers 403 and returns true when this workspace, or all of them, is not the person's own. */
async function refusesVectors(slug, request, response) {
  if (!multiUserMode(response)) return false;
  const { Workspace } = require("../../models/workspace");
  const user = await userFromSession(request, response);
  if (userCan(user, PERMISSIONS.workspacesViewAll)) return false;
  if (slug && (await Workspace.getWithUser(user, { slug }))) return false;
  response.status(403).json({ success: false, error: "Not your workspace." });
  return true;
}

module.exports = { ownDocuments, refusesDocuments, refusesVectors };
