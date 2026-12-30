const fs = require("fs");
const path = require("path");
const {
  purgeVectorCache,
  purgeSourceDocument,
  fileData,
  normalizePath,
  isWithin,
  documentsPath,
} = require(".");
const { Document } = require("../../models/documents");
const { Workspace } = require("../../models/workspace");
const { forgetLinkAddresses } = require("../atlas/linkAddress");
const { removeWithTopics } = require("../atlas/topics");

/**
 * The ids of documents, read before their files are deleted.
 * @param {string[]} docpaths
 * @returns {Promise<string[]>}
 */
async function documentIds(docpaths) {
  const ids = [];
  for (const docpath of docpaths) {
    const document = await fileData(docpath).catch(() => null);
    if (document?.id) ids.push(document.id);
  }
  return ids;
}

/**
 * Find the workspaces that have at least one of the given documents embedded,
 * so a purge only visits those instead of every workspace in the instance.
 * @param {string[]} docpaths - Document paths relative to the documents folder.
 * @returns {Promise<import("@prisma/client").workspaces[]>}
 */
async function workspacesWithDocuments(docpaths = []) {
  if (docpaths.length === 0) return [];
  const documents = await Document.where(
    { docpath: { in: docpaths } },
    null,
    null,
    null,
    { workspaceId: true }
  );
  const workspaceIds = [...new Set(documents.map((doc) => doc.workspaceId))];
  if (workspaceIds.length === 0) return [];
  return await Workspace.where({ id: { in: workspaceIds } });
}

async function purgeDocument(filename = null) {
  return await purgeDocuments([filename]);
}

/**
 * Purge documents and remove them from the workspaces that have them embedded,
 * one removal per workspace instead of one per document.
 * @param {string[]} filenames - Document paths relative to the documents folder.
 * @returns {Promise<void>}
 */
async function purgeDocuments(filenames = []) {
  const valid = filenames.filter(
    (filename) => filename && normalizePath(filename)
  );

  const ids = await documentIds(valid);
  for (const filename of valid) {
    await purgeVectorCache(filename);
    await purgeSourceDocument(filename);
  }
  forgetLinkAddresses(ids);
  const workspaces = await workspacesWithDocuments(valid);
  for (const workspace of workspaces) {
    await removeWithTopics(workspace, valid, () =>
      Document.removeDocuments(workspace, valid)
    );
  }
  return;
}

/**
 * Purge a folder and all its contents. This will also remove all vector-cache files and workspace document associations
 * for the documents within the folder.
 * @notice This function is not recursive. It only purges the contents of the specified folder.
 * @notice You cannot purge the `custom-documents` folder.
 * @param {string} folderName - The name/path of the folder to purge.
 * @returns {Promise<void>}
 */
async function purgeFolder(folderName = null) {
  if (!folderName) return;
  const subFolder = normalizePath(folderName);
  const subFolderPath = path.resolve(documentsPath, subFolder);
  const validRemovableSubFolders = fs
    .readdirSync(documentsPath)
    .map((folder) => {
      // Filter out any results which are not folders or
      // are the protected custom-documents folder.
      if (folder === "custom-documents") return null;
      const subfolderPath = path.resolve(documentsPath, folder);
      if (!fs.lstatSync(subfolderPath).isDirectory()) return null;
      return folder;
    })
    .filter((subFolder) => !!subFolder);

  if (
    !validRemovableSubFolders.includes(subFolder) ||
    !fs.existsSync(subFolderPath) ||
    !isWithin(documentsPath, subFolderPath)
  )
    return;

  const filenames = fs
    .readdirSync(subFolderPath)
    .map((file) => `${subFolder}/${file}`);
  const workspaces = await workspacesWithDocuments(filenames);
  const ids = await documentIds(filenames);

  await Promise.all(filenames.map((filename) => purgeVectorCache(filename)));

  // One workspace at a time: concurrent SQLite deletes time out on the write
  // lock and leave workspace_documents rows for files that no longer exist.
  for (const workspace of workspaces) {
    await removeWithTopics(workspace, filenames, () =>
      Document.removeDocuments(workspace, filenames)
    );
  }

  fs.rmSync(subFolderPath, { recursive: true }); // Delete target document-folder and source files.
  forgetLinkAddresses(ids);

  return;
}

module.exports = {
  purgeDocument,
  purgeDocuments,
  purgeFolder,
};
