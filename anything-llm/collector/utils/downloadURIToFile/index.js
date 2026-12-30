const { WATCH_DIRECTORY } = require("../constants");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { pipeline } = require("stream/promises");
const { validURL } = require("../url");
const { shownAddress } = require("../shownAddress");
const { visitFetch } = require("../publicVisit");
const { filenameFromURL } = require("./utils");
const { default: slugify } = require("slugify");

// Add a custom slugify extension for slashing to handle URLs with paths.
slugify.extend({ "/": "-" });

/** No download takes longer. The server waits longer than this, see CollectorApi.linkTimeout. */
const LONGEST_DOWNLOAD_MS = 10 * 60_000;

/**
 * Download a file to the hotdir
 * @param {string} url - The URL of the file to download
 * @param {Object} [limits]
 * @param {number} [limits.firstAnswer] - The longest wait for the answer, in milliseconds
 * @param {number} [limits.nextPart] - The longest wait for each next part
 * @param {number} [limits.total] - The longest download
 * @param {string|null} [limits.contentType] - What the file is, when the site may call it something else
 * @returns {Promise<{success: boolean, fileLocation: string|null, originalFilename?: string, reason: string|null, addresses?: string[]}>} - The path to the downloaded file, and the address that was asked for and the one that answered
 */
async function downloadURIToFile(
  url,
  {
    firstAnswer = 30_000,
    nextPart = 10_000,
    total = LONGEST_DOWNLOAD_MS,
    contentType = null,
  } = {}
) {
  if (!url || typeof url !== "string" || !validURL(url))
    return { success: false, reason: "Not a valid URL.", fileLocation: null };

  let timeout;
  let longest;
  let localFilePath;
  try {
    const abortController = new AbortController();
    const stopAfter = (ms, reason) =>
      setTimeout(() => abortController.abort(new Error(reason)), ms);
    timeout = stopAfter(firstAnswer, "The site did not answer.");
    longest = stopAfter(
      total,
      `The download took longer than ${Math.round(total / 60_000)} minutes.`
    );

    const res = await visitFetch(url, { signal: abortController.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    clearTimeout(timeout);
    timeout = stopAfter(nextPart, "The site stopped sending the file.");

    // The Content-Type supplies the extension for paths without one
    // (eg: https://arxiv.org/pdf/2307.10265 is served as application/pdf).
    const { parseContentType } = require("../../processLink/helpers");
    const filename = filenameFromURL(
      new URL(shownAddress(url).address),
      contentType ?? parseContentType(res.headers.get("Content-Type"))
    );

    // A name of its own, so that the same link twice at once is two files.
    localFilePath = path.join(
      WATCH_DIRECTORY,
      `${crypto.randomUUID()}${path.extname(filename)}`
    );
    const writeStream = fs.createWriteStream(localFilePath);
    // A large file may take long, as long as it keeps coming.
    await pipeline(
      res.body,
      async function* (parts) {
        for await (const part of parts) {
          timeout.refresh();
          yield part;
        }
      },
      writeStream
    );

    console.log(`[SUCCESS]: File ${localFilePath} downloaded to hotdir.`);
    return {
      success: true,
      fileLocation: localFilePath,
      originalFilename: filename,
      reason: null,
      addresses: [url, res.url],
    };
  } catch (error) {
    console.error(
      `Error writing to hotdir: ${error} for URL: ${shownAddress(url).address}`
    );
    if (localFilePath) fs.rmSync(localFilePath, { force: true });
    return { success: false, reason: error.message, fileLocation: null };
  } finally {
    clearTimeout(timeout);
    clearTimeout(longest);
  }
}

module.exports = {
  LONGEST_DOWNLOAD_MS,
  downloadURIToFile,
};
