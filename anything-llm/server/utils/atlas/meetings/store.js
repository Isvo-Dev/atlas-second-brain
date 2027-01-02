/**
 * The meetings of one workspace, in its own folder of the vault, so that names and words never mix with another workspace and the
 * backup of the vault holds them. One file for each meeting, one with its vectors, and one for what was compared.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { confineWithin, getVaultRoot, validateSlug } = require("../config");

const ID = /^[0-9a-f]{8}-[0-9a-f-]{27}$/;
const HELD = ["EACCES", "EBUSY", "EPERM"];

function folderOf({ slug }) {
  const workspaces = path.join(getVaultRoot(), "workspaces");
  return confineWithin(
    workspaces,
    path.join(workspaces, validateSlug(slug), "meetings")
  );
}

const fileOf = (workspace, name) => path.join(folderOf(workspace), name);

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT")
      console.error("[Atlas] A file of a meeting:", error.message);
    return null;
  }
}

/** In one step, so that a crash never leaves half a file. Windows can hold a file for a moment. */
function writeJson(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const part = `${file}.${crypto.randomUUID().slice(0, 8)}.tmp`;
  fs.writeFileSync(part, JSON.stringify(content));
  for (let tries = 0; ; tries += 1) {
    try {
      return fs.renameSync(part, file);
    } catch (error) {
      if (!HELD.includes(error.code) || tries >= 20) {
        fs.rmSync(part, { force: true });
        throw error;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

/** A meeting of this workspace, or null. A file of an earlier workspace with the same address does not count. */
function readMeetingFile(workspace, id) {
  if (typeof id !== "string" || !ID.test(id)) return null;
  const meeting = readJson(fileOf(workspace, `${id}.json`));
  return meeting?.workspaceId === workspace.id && Array.isArray(meeting.lines)
    ? meeting
    : null;
}

/** The oldest first. Meetings without a date come last. */
function sortMeetings(meetings) {
  const key = ({ date, addedAt }) => `${date ?? "9999"} ${addedAt}`;
  return [...meetings].sort((a, b) => (key(a) < key(b) ? -1 : 1));
}

function listMeetingFiles(workspace) {
  let names = [];
  try {
    names = fs.readdirSync(folderOf(workspace));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return sortMeetings(
    names
      .filter((name) => name.endsWith(".json") && ID.test(name.slice(0, -5)))
      .map((name) => readMeetingFile(workspace, name.slice(0, -5)))
      .filter(Boolean)
  );
}

function saveMeetingFile(workspace, meeting) {
  writeJson(fileOf(workspace, `${meeting.id}.json`), meeting);
  return meeting;
}

const newMeeting = (workspace, meeting) => ({
  id: crypto.randomUUID(),
  workspaceId: workspace.id,
  addedAt: new Date().toISOString(),
  notes: null,
  ...meeting,
});

/** Changes one meeting from what is saved now. Null when it is gone. */
function changeMeetingFile(workspace, id, change) {
  const now = readMeetingFile(workspace, id);
  return now ? saveMeetingFile(workspace, { ...now, ...change(now) }) : null;
}

const readVectors = (workspace, id) =>
  readJson(fileOf(workspace, `${id}.vectors.json`));
const saveVectors = (workspace, id, vectors) =>
  writeJson(fileOf(workspace, `${id}.vectors.json`), vectors);

const readChecks = (workspace) => {
  const saved = readJson(fileOf(workspace, "compared.json"));
  return saved?.workspaceId === workspace.id ? (saved.checks ?? {}) : {};
};
const saveChecks = (workspace, checks) =>
  writeJson(fileOf(workspace, "compared.json"), {
    workspaceId: workspace.id,
    checks,
  });

function deleteMeetingFiles(workspace, id) {
  if (!ID.test(id)) return;
  for (const name of [`${id}.json`, `${id}.vectors.json`])
    fs.rmSync(fileOf(workspace, name), {
      force: true,
      recursive: true, // without it, node does not try a held file again
      maxRetries: 5,
      retryDelay: 200,
    });
  const checks = readChecks(workspace);
  const left = Object.entries(checks).filter(([key]) => !key.includes(id));
  if (left.length < Object.keys(checks).length)
    saveChecks(workspace, Object.fromEntries(left));
}

/**
 * After sources were removed, on any screen: a meeting goes with its text. A corrected meeting already names its new text when the
 * older one goes, so it stays. Never throws: the source is gone either way.
 */
function forgetMeetings(workspace, docpaths) {
  try {
    for (const { id, docpath } of listMeetingFiles(workspace))
      if (docpaths.includes(docpath)) deleteMeetingFiles(workspace, id);
  } catch (error) {
    console.error("[Atlas] The files of a removed meeting:", error.message);
  }
}

/** After a workspace was deleted. Never throws: the workspace is gone either way. */
function forgetWorkspaceMeetings(workspace) {
  try {
    fs.rmSync(folderOf(workspace), {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 200,
    });
  } catch (error) {
    console.error("[Atlas] Meetings of a deleted workspace:", error.message);
  }
}

module.exports = {
  changeMeetingFile,
  deleteMeetingFiles,
  forgetMeetings,
  forgetWorkspaceMeetings,
  listMeetingFiles,
  newMeeting,
  readChecks,
  readMeetingFile,
  readVectors,
  saveChecks,
  saveMeetingFile,
  saveVectors,
  sortMeetings,
};
