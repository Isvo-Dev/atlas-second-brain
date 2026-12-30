// A backup made by an older version of Atlas has no saved texts. The vault in it still
// holds the text of files added with Add source, and of notes that cite one.
const fs = require("fs");
const path = require("path");
const { safeJsonParse } = require("../http");
const { documentsPath, isWithin } = require("../files");
const { confineWithin } = require("./config");
const {
  parseAtlasDocUrl,
  readWorkspaceVaultState,
  stripFrontmatterBlock,
} = require("./documents");

const ID = /^[\w.-]+$/;

/**
 * Writes the saved text of a source again, from the vault of its own workspace.
 * @param {{docpath: string, metadata: string}} source
 * @param {string} slug - its workspace. Nothing of another workspace is read.
 * @returns {object|null} the saved text, or null when the vault does not have it
 */
function restoreFromVault(source, slug) {
  const metadata = safeJsonParse(source.metadata, {}) ?? {};
  const url = String(metadata.url ?? "");
  if (!url.startsWith(`atlas://${slug}/`)) return null;
  const { atlasSourceId, atlasNoteId } = parseAtlasDocUrl(url);
  const id = atlasNoteId || atlasSourceId;
  const { wsDir } = readWorkspaceVaultState(slug);
  if (!wsDir || !ID.test(id ?? "")) return null;

  const file = confineWithin(
    wsDir,
    path.join(wsDir, atlasNoteId ? "03-notes" : "02-parsed", `${id}.md`)
  );
  if (!fs.existsSync(file) || fs.lstatSync(file).isSymbolicLink()) return null;
  const pageContent = stripFrontmatterBlock(fs.readFileSync(file, "utf8"));
  const target = path.resolve(documentsPath, source.docpath);
  if (!pageContent || !isWithin(documentsPath, target)) return null;

  const data = { ...metadata, pageContent };
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify(data, null, 2), "utf8");
  return data;
}

module.exports = { restoreFromVault };
