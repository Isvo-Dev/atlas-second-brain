const fs = require("fs");
const { renameWhenFree } = require("./renameWhenFree");

/**
 * Replaces a file in one step, so that a crash never leaves half a file. When
 * another program holds the file for too long, the old one stays as it is.
 * @param {string} file
 * @param {string} text
 * @param {Object} options
 * @param {string} [options.part] - where the new text is written first
 * @param {number} [options.mode]
 */
function replaceFile(file, text, { part = `${file}.tmp`, mode } = {}) {
  try {
    const handle = fs.openSync(part, "w", mode);
    try {
      fs.writeFileSync(handle, text);
      // On the disk before it takes the place of the old one: a power cut loses neither.
      fs.fsyncSync(handle);
    } finally {
      fs.closeSync(handle);
    }
    renameWhenFree(part, file);
  } catch (error) {
    fs.rmSync(part, { force: true });
    throw error;
  }
}

module.exports = { replaceFile };
