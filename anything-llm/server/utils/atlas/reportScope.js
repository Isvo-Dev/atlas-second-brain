/**
 * A report of the analyst can hold passages and file names of several
 * workspaces. Saved as a note it would become searchable in one of them, so a
 * report is only saved where all of it comes from.
 *
 * The server writes every report itself and keeps a record of it: the
 * workspaces it used and a fingerprint of each telling line. No text is kept.
 * A note is compared with these records, whatever the screen says about it.
 *
 * The rule: a note is refused when it is a whole report that used another
 * workspace, or holds one of its telling lines. A telling line names or quotes
 * content. Headings, table heads, counts, remarks, terms without their place
 * and lines under 12 characters are not telling.
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const RECORDS_FILE = "atlas-report-records.jsonl";

const FOREIGN_REPORT =
  "This report uses sources of another workspace, so it cannot be saved as a note here. You can still copy it.";

const fingerprint = (text) =>
  crypto.createHash("sha256").update(text).digest("hex");

const plain = (text) =>
  String(text || "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

// Lines that any text can hold: headings, table heads, counts, remarks and a
// term without its place. They say nothing about where a text comes from.
const COMMON_LINE =
  /^(#|_|sources read:|\|[\s:|-]+$|\| (rank \| item|item \| price) \||- \*\*[^*]+\*\*$)/;

const MIN_LENGTH = 12;

/** The lines that show which report a text comes from. */
function tellingLines(report) {
  // The terms that were not found are single words, which any list can hold.
  const [found] = String(report).split(/^## Not found .*$/m);
  return found
    .split("\n")
    .map(plain)
    .filter((line) => line.length >= MIN_LENGTH && !COMMON_LINE.test(line));
}

function readRecords(folder) {
  let saved;
  try {
    saved = fs.readFileSync(path.join(folder, RECORDS_FILE), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  return saved.split("\n").flatMap((line) => {
    try {
      return line ? [JSON.parse(line)] : [];
    } catch {
      // A line that was cut off belongs to a report nobody received.
      return [];
    }
  });
}

/**
 * Keeps the record of a report. Throws when it cannot: a report without a
 * record must not be given out.
 * @param {string} folder - the storage folder of Atlas
 */
function recordReport(folder, { workspaces, report }) {
  const record = {
    workspaces: [...new Set(workspaces)].sort(),
    whole: fingerprint(plain(report)),
    lines: [...new Set(tellingLines(report).map(fingerprint))],
  };
  const known = readRecords(folder).some(
    ({ whole, workspaces }) =>
      whole === record.whole && String(workspaces) === String(record.workspaces)
  );
  if (known) return;
  fs.mkdirSync(folder, { recursive: true });
  // The first line break ends a line that was cut off earlier.
  fs.appendFileSync(
    path.join(folder, RECORDS_FILE),
    `\n${JSON.stringify(record)}\n`
  );
}

/**
 * True when a text holds a line of a report that used another workspace.
 * @param {string} folder - the storage folder of Atlas
 * @param {{slug: string, text: string, answer: string}} note - `answer` is the
 *   text without the heading and question that Atlas puts around it
 */
function holdsForeignReport(folder, { slug, text, answer }) {
  const records = readRecords(folder);
  const isOwn = ({ workspaces }) => workspaces.every((name) => name === slug);
  // Two reports can share a line. A whole report of this workspace is fine.
  const whole = fingerprint(plain(answer));
  if (records.some((record) => isOwn(record) && record.whole === whole))
    return false;
  const lines = new Set(String(text).split("\n").map(plain).map(fingerprint));
  return records.some(
    (record) =>
      !isOwn(record) &&
      (record.whole === whole || record.lines.some((line) => lines.has(line)))
  );
}

/** Every workspace that a request to the analyst and its answer name. */
function reportWorkspaces(asked, res) {
  const list = (value) => (Array.isArray(value) ? value : []);
  const evidence = [...list(res.items), ...list(res.matches)].flatMap((item) =>
    list(item.evidence)
  );
  return [
    ...new Set(
      [
        ...asked,
        res.workspace,
        res.source_workspace,
        res.target_workspace,
        ...list(res.workspaces_checked),
        ...[...evidence, ...list(res.rows)].map((entry) => entry.workspace),
      ].filter((slug) => typeof slug === "string" && slug)
    ),
  ];
}

module.exports = {
  FOREIGN_REPORT,
  recordReport,
  holdsForeignReport,
  reportWorkspaces,
};
