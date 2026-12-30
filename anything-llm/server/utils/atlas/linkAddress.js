/**
 * Remembers where a source came from when it was added by link: the address
 * that the person typed, the last public address, the date, and a fingerprint
 * of its text. The address inside a document proves nothing, because whoever
 * adds a document can write it.
 *
 * The typed address, without its key, is shown to everyone in the workspace. The public one is
 * for anything that leaves this computer, so it is missing when it may be private.
 *
 * Only the server writes this, right after the collector fetched the link.
 * Kept by the id of the document, which stays when the file is moved.
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { assertPublicUrl } = require("./internetSearch/publicFetch");
const { replaceFile } = require("./replaceFile");
const { shownAddress } = require("./shownAddress");

const LOCAL_NAMES =
  /(^|\.)(local|localhost|localdomain|internal|intranet|private|corp|home|lan|arpa|test|invalid|example|onion)$/;
const KEY_NAMES =
  /token|secret|passw|pwd|signature|credential|apikey|accesskey|authkey|resourcekey|rlkey|session|jwt|ticket/;
const SHORT_KEY_NAMES = ["key", "sig", "auth", "sid", "code", "pass", "pin"];
/** A long run of letters and digits is more likely a key than a word. */
const LIKE_A_KEY = /(?=[A-Za-z]*\d)(?=\d*[A-Za-z])[A-Za-z0-9]{20,}/;

const recordFile = () =>
  path.join(
    process.env.STORAGE_DIR
      ? path.resolve(process.env.STORAGE_DIR)
      : path.resolve(__dirname, "../../storage"),
    "atlas-sources",
    "link-addresses.json"
  );

function hasKey(url) {
  const pairs = [
    ...url.searchParams,
    ...new URLSearchParams(url.hash.replace(/^#/, "")),
  ];
  return (
    LIKE_A_KEY.test(`${url.pathname}${url.search}${url.hash}`) ||
    pairs.some(([name]) => {
      const plain = name.toLowerCase().replace(/[^a-z]/g, "");
      return KEY_NAMES.test(plain) || SHORT_KEY_NAMES.includes(plain);
    })
  );
}

/**
 * The address when it can be shown to anyone, or null. It judges the text of
 * the address only, not where the name leads.
 */
function publicAddress(address) {
  let url;
  try {
    url = new URL(String(address));
  } catch {
    return null;
  }
  const host = url.hostname.replace(/\.+$/, "");
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    // Also refuses every IP address, in any notation, and names without a dot.
    !/\.[a-z][a-z0-9-]*$/.test(host) ||
    LOCAL_NAMES.test(host) ||
    hasKey(url) ||
    shownAddress(url).keyRemoved
  )
    return null;
  return url.href;
}

function readRecords() {
  try {
    return JSON.parse(fs.readFileSync(recordFile(), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
}

/**
 * The addresses to show, read once. For a file from a link, such as a PDF,
 * this is the only place that knows where it came from.
 * It never throws: a source is shown also when the records are damaged.
 * @returns {(id: string) => {address: string, keyRemoved: boolean}|null}
 */
function recordedAddresses() {
  let records = null;
  try {
    records = readRecords();
  } catch (error) {
    console.error(
      `[Atlas] The addresses of links were not read (${error.code ?? error.name}).`
    );
  }
  return (id) => {
    const record = records && Object.hasOwn(records, id) ? records[id] : null;
    const shown = shownAddress(record?.typed ?? record?.address);
    return (
      shown && {
        ...shown,
        keyRemoved: shown.keyRemoved || record.keyRemoved === true,
      }
    );
  };
}

function writeRecords(records) {
  const file = recordFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  replaceFile(file, JSON.stringify(records, null, 2), { mode: 0o600 });
}

/** Where the content came from, or undefined when any address on the way may be private. */
async function lastPublicAddress(addresses, options) {
  const checked = [...new Set(addresses)].map(publicAddress);
  if (checked.includes(null)) return undefined;
  try {
    for (const address of checked) await assertPublicUrl(address, options);
  } catch {
    return undefined;
  }
  return publicAddress(addresses.at(-1));
}

/**
 * Records the address of documents that the collector has just made from a link.
 * It never throws: a source is added also when its address cannot be recorded.
 * @param {object} fetched
 * @param {{id: string, pageContent: string}[]} fetched.documents
 * @param {string[]} fetched.addresses - Every known address on the way, the first
 *   one as typed and the last one where the content came from. When one of them is
 *   not public, only the typed one is kept.
 * @param {boolean} [fetched.withHeaders] - Extra headers were sent, such as a login
 * @returns {Promise<"saved"|"refused"|"failed">} "refused" when the address is
 *   not public, "failed" when a public address could not be saved
 */
async function recordLinkAddress(
  { documents, addresses, withHeaders = false },
  options = {}
) {
  // Without the address in the log, which may be private.
  const log = (error) =>
    console.error(
      `[Atlas] The address of a link was not recorded (${error.code ?? error.name}).`
    );
  let typed;
  let address;
  try {
    typed = shownAddress(addresses[0]);
    if (!documents.length || !typed) return "refused";
    address = withHeaders
      ? undefined
      : await lastPublicAddress(addresses, options);
  } catch (error) {
    log(error);
    return "refused";
  }

  try {
    const records = readRecords();
    for (const { id, pageContent } of documents)
      records[id] = {
        typed: typed.address,
        // Of a name and password nothing is left to see in the address.
        keyRemoved: typed.keyRemoved || undefined,
        address,
        fetchedAt: new Date().toISOString(),
        sha256: crypto
          .createHash("sha256")
          .update(pageContent, "utf8")
          .digest("hex"),
      };
    writeRecords(records);
    return "saved";
  } catch (error) {
    log(error);
    return "failed";
  }
}

/**
 * Removes the addresses of documents that are deleted for good. The same page
 * added a second time is another document with an address of its own.
 * It never throws: a source can be deleted also when its record is damaged.
 * @param {string[]} ids
 */
function forgetLinkAddresses(ids) {
  try {
    const records = readRecords();
    const known = ids.filter((id) => Object.hasOwn(records, id));
    if (!known.length) return;
    for (const id of known) delete records[id];
    writeRecords(records);
  } catch (error) {
    console.error(
      `[Atlas] The address of a deleted source was not removed (${error.code ?? error.name}).`
    );
  }
}

module.exports = {
  publicAddress,
  recordedAddresses,
  recordLinkAddress,
  forgetLinkAddresses,
};
