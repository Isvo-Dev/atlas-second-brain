/**
 * What the server just stored for this very link or file, for the dialog that
 * adds sources. It ticks these and nothing else: other files in the same
 * folder can belong to other workspaces.
 * @param {{id: string, title?: string, location: string}[]} documents - from the collector
 * @returns {{id: string, title: string, name: string, folderName: string, type: "file"}[]}
 */
function storedFiles(documents) {
  return (documents ?? []).map(({ id, title, location }) => {
    const [folderName, name] = location.split(/[\\/]/).slice(-2);
    return { id, title: title || name, name, folderName, type: "file" };
  });
}

module.exports = { storedFiles };
