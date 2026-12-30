// Brings a backup back from Settings. A backup file is first checked and shown,
// which changes nothing. Then everything is unpacked beside the present data.
// The next start of Atlas switches to it, see restoreSwitch.js.
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const path = require("path");
const { pipeline } = require("stream/promises");
const { execFile } = require("child_process");
const { promisify } = require("util");
const { renameWhenFree } = require("./renameWhenFree");
const {
  getAnythingLlmDbPath,
  getBackupDir,
  getSidecarUrl,
  getVaultRoot,
} = require("./config");
const { isGeneral } = require("./generalScope");
const { savedValue } = require("./envFile");
const { databaseUrl } = require("../prisma/datasource");
const {
  DATABASE,
  UPLOAD,
  itemsOf,
  places,
  readPlan,
  reason,
  removePlan,
  storageDir,
  writePlan,
} = require("./restoreSwitch");
const { limitsFor, namesOf, readPeopleOf } = require("./restoreUsers");

const SERVER = path.resolve(__dirname, "../..");
const MIGRATIONS = path.join(SERVER, "prisma/migrations");
const IDLE = { state: "idle", found: null, error: null };
let job = IDLE;
let upload = null;

/** A sentence for the person. Everything else goes to the log only. */
class RestoreError extends Error {}

const isWorking = () =>
  ["receiving", "checking", "preparing"].includes(job.state);
/** A damaged plan blocks every step, because it can belong to a half switch. */
function currentPlan() {
  try {
    return readPlan();
  } catch (error) {
    console.error("[Atlas] restore, plan:", reason(error));
    return {
      state: "unreadable",
      error:
        "Atlas cannot read how far the last restore got. Ask for help before you close Atlas, because it may not start again.",
    };
  }
}
/** One restore waits already, or it is not known. */
const isWaiting = () =>
  ["ready", "asking", "unreadable"].includes(currentPlan()?.state);

/** After a restart the plan on the disk tells what happened. */
function restoreStatus() {
  const plan = job.state === "idle" ? currentPlan() : null;
  if (!plan) return { ...job };
  if (plan.state === "unreadable") return { ...IDLE, ...plan };
  const { state, error, found, safetyBackup, id } = plan;
  const { folder, keptVault } = places(id, getVaultRoot());
  return {
    state,
    error,
    found,
    safetyBackup: path.join(getBackupDir(), safetyBackup),
    ...(state === "asking" ? { prepared: plan.prepared } : {}),
    ...(state === "done"
      ? {
          kept: [folder, keptVault],
          keysLeftOut: plan.keysLeftOut,
          turnedOff: plan.turnedOff,
          users: plan.users,
        }
      : {}),
  };
}

/** Without a time limit, because a large library takes long. */
function askSidecar(route, body) {
  return new Promise((resolve, reject) => {
    const request = http.request(
      `${getSidecarUrl()}${route}`,
      { method: "POST", headers: { "Content-Type": "application/json" } },
      (response) => {
        const parts = [];
        response.on("data", (part) => parts.push(part));
        response.on("error", reject);
        response.on("end", () => {
          let data = null;
          try {
            data = JSON.parse(Buffer.concat(parts).toString("utf8"));
          } catch {
            // Told by the missing data.
          }
          resolve({ ok: response.statusCode < 300 && !!data, data });
        });
      }
    );
    request.on("error", reject);
    request.end(JSON.stringify(body));
  });
}

async function sidecar(route, body, sentence) {
  const { ok, data } = await askSidecar(route, body).catch((error) => {
    console.error("[Atlas] restore:", reason(error));
    throw new RestoreError(
      "The part of Atlas that handles backups did not answer. Start Atlas again, then try once more. Nothing was changed."
    );
  });
  if (ok) return data;
  console.error(`[Atlas] restore, ${route}:`, reason(data?.error));
  throw new RestoreError(
    data?.code === "no_space"
      ? "There is not enough free space on the disk. Nothing was changed. Make some space, then try again."
      : sentence
  );
}

function fail(error) {
  if (!(error instanceof RestoreError))
    console.error("[Atlas] restore:", reason(error));
  job = {
    ...IDLE,
    state: "failed",
    error:
      error instanceof RestoreError
        ? error.message
        : "Atlas could not finish. Nothing was changed. Try again.",
  };
}

function removeUpload() {
  if (upload) fs.rmSync(upload, { force: true });
  upload = null;
}

/** What a restore would replace. */
async function present() {
  const prisma = require("../prisma");
  const workspaces = await prisma.workspaces.findMany({
    select: { slug: true },
  });
  return {
    workspaces: workspaces.filter((workspace) => !isGeneral(workspace)).length,
    sources: await prisma.workspace_documents.count(),
    chats: await prisma.workspace_chats.count({ where: { include: true } }),
  };
}

function assertNotNewer(migrations) {
  if (migrations.some((name) => !fs.existsSync(path.join(MIGRATIONS, name))))
    throw new RestoreError(
      "This backup was made by a newer Atlas. Update this Atlas first. Nothing was changed."
    );
}

/** How people get into this Atlas, now or with the users of a backup. */
const signInWith = (severalUsers) => {
  if (severalUsers) return "users";
  return process.env.AUTH_TOKEN && process.env.JWT_SECRET ? "password" : "none";
};

/** Without this key nobody could sign in to an Atlas with several users. */
async function ensureSignInKey(found) {
  if (found.signIn.after !== "users" || process.env.JWT_SECRET) return;
  const { updateENV } = require("../helpers/updateENV");
  try {
    await updateENV({ JWTSecret: crypto.randomUUID() }, true);
  } catch (error) {
    console.error("[Atlas] restore, key for signing in:", reason(error));
  }
  const file = path.join(SERVER, ".env");
  const saved = fs.existsSync(file)
    ? savedValue(fs.readFileSync(file, "utf8"), "JWT_SECRET")
    : null;
  if (saved && saved === process.env.JWT_SECRET) return;
  delete process.env.JWT_SECRET;
  throw new RestoreError(
    "This backup has several users, but Atlas could not save the key it needs for signing in. Nothing was changed."
  );
}

async function check(file) {
  const seen = await sidecar(
    "/backup/check",
    { backup_zip: file },
    "This file is damaged, or it is not an Atlas backup. Nothing was changed. Choose another backup."
  );
  assertNotNewer(seen.migrations);
  const { SystemSettings } = require("../../models/systemSettings");
  job = {
    ...IDLE,
    state: "checked",
    found: {
      date: seen.created_at,
      bytes: seen.bytes,
      sources: seen.sources,
      markedIncomplete: seen.marked_incomplete,
      sourcesWithoutText: seen.sources_without_text,
      chatFilesMissing: seen.chat_files_missing,
      workspaces: seen.workspaces
        .filter((workspace) => !isGeneral(workspace))
        .map(({ name }) => name),
      chats: seen.chats,
      signIn: {
        now: signInWith(await SystemSettings.isMultiUserMode()),
        after: signInWith(seen.several_users),
      },
      users: namesOf(
        limitsFor(
          seen.several_users ? seen.people : { users: [] },
          readPeopleOf(getAnythingLlmDbPath())
        )
      ),
      present: await present(),
    },
  };
}

/**
 * Takes the file that the page sends and checks it. Answers when the file has
 * arrived. The check goes on, see `restoreStatus`.
 * @param {import("express").Request} request - The file is its body
 */
async function receiveBackup(request) {
  if (isWorking() || isWaiting()) return restoreStatus();
  job = { ...IDLE, state: "receiving" };
  try {
    removeUpload();
    const folder = getBackupDir();
    fs.mkdirSync(folder, { recursive: true });
    upload = path.join(folder, UPLOAD);
    await pipeline(request, fs.createWriteStream(upload));
  } catch (error) {
    console.error("[Atlas] restore, receiving:", reason(error));
    removeUpload();
    fail(
      new RestoreError(
        error.code === "ENOSPC"
          ? "There is not enough free space for this file. Nothing was changed."
          : "The file did not arrive completely. Nothing was changed. Try again."
      )
    );
    return restoreStatus();
  }
  job = { ...IDLE, state: "checking" };
  check(upload).catch((error) => {
    removeUpload();
    fail(error);
  });
  return restoreStatus();
}

const stamp = () =>
  new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");

/** The present state as a normal backup, read once more after it was written. */
async function makeSafetyBackup(id) {
  const name = `atlas-before-restore-${id}.zip`;
  const file = path.join(getBackupDir(), name);
  const sentence =
    "Atlas could not make a backup of the present state, so it did not restore anything. Try again.";
  try {
    await sidecar(
      "/backup/export",
      { output_zip: file, anythingllm_db_path: getAnythingLlmDbPath() },
      sentence
    );
    await sidecar("/backup/check", { backup_zip: file }, sentence);
  } catch (error) {
    fs.rmSync(file, { force: true });
    throw error;
  }
  return name;
}

/** An older backup gets the tables that this Atlas needs. */
async function updateDatabase(file) {
  try {
    await promisify(execFile)(
      process.execPath,
      [require.resolve("prisma/build/index.js"), "migrate", "deploy"],
      {
        cwd: SERVER,
        env: {
          ...process.env,
          DATABASE_URL: `file:${file.replaceAll("\\", "/")}`,
          CHECKPOINT_DISABLE: "1",
        },
        windowsHide: true,
      }
    );
  } catch (error) {
    const [code] = /P\d{4}/.exec(error.stderr) ?? [error.code];
    console.error("[Atlas] restore, database update:", code);
    throw new RestoreError(
      "Atlas could not bring the database of this backup up to date. Nothing was changed."
    );
  }
}

function moveFolder(from, to) {
  try {
    // Windows can hold a file that was just unpacked.
    renameWhenFree(from, to);
  } catch (error) {
    if (error.code !== "EXDEV") throw error;
    // The vault is on another disk.
    fs.cpSync(from, to, { recursive: true, errorOnExist: true, force: false });
  }
}

/** Removes what was unpacked. The present state is never in these folders. */
function removePrepared(id) {
  const { folder, fresh, kept, freshVault } = places(id, getVaultRoot());
  fs.rmSync(fresh, { recursive: true, force: true });
  fs.rmSync(freshVault, { recursive: true, force: true });
  // Only when they are empty.
  try {
    if (fs.existsSync(kept)) fs.rmdirSync(kept);
    fs.rmdirSync(folder);
  } catch {
    // Something was kept there.
  }
}

/** What an earlier restore left behind, also one that was stopped halfway. */
function removeLeftovers() {
  const folder = path.join(storageDir(), "atlas-restore");
  if (!fs.existsSync(folder)) return;
  for (const entry of fs.readdirSync(folder, { withFileTypes: true }))
    if (entry.isDirectory()) removePrepared(entry.name);
}

async function prepare(found) {
  const id = stamp();
  const vault = getVaultRoot();
  if (
    path.relative(databaseUrl().slice("file:".length), getAnythingLlmDbPath())
  )
    throw new RestoreError(
      "This Atlas keeps its database in an unusual place, so it cannot restore from here. Nothing was changed."
    );

  await ensureSignInKey(found);
  job.step = "safety";
  removeLeftovers();
  const safetyBackup = await makeSafetyBackup(id);

  job.step = "unpack";
  try {
    const { fresh, freshVault } = places(id, vault);
    const unpacked = await sidecar(
      "/backup/restore",
      { backup_zip: upload, restore_dir: fresh, turn_off_connections: true },
      "Atlas could not unpack the backup. Nothing was changed. Check the free space on the disk, then try again."
    );
    job.step = "database";
    await updateDatabase(unpacked.anythingllm_db_path);
    moveFolder(unpacked.restored_vault_root, freshVault);
    writePlan({
      id,
      state: "ready",
      error: null,
      tries: 0,
      prepared: Date.now(),
      storage: storageDir(),
      vault,
      fresh: itemsOf(id, vault)
        .filter((item) => fs.existsSync(item.fresh))
        .map(({ name }) => name),
      safetyBackup,
      turnedOff: unpacked.turned_off,
      found,
    });
  } catch (error) {
    removePrepared(id);
    throw error;
  }
  removeUpload();
  // From now on the plan tells the state.
  job = IDLE;
}

/** It waited too long. The present state has changed since, so it is saved again. */
async function prepareAgain(plan) {
  try {
    await ensureSignInKey(plan.found);
    // Atlas can have been updated since then.
    const database = itemsOf(plan.id, plan.vault).find(
      ({ name }) => name === DATABASE
    );
    if (fs.existsSync(database.fresh)) await updateDatabase(database.fresh);
    const safetyBackup = await makeSafetyBackup(stamp());
    writePlan({
      ...plan,
      state: "ready",
      error: null,
      tries: 0,
      prepared: Date.now(),
      safetyBackup,
    });
  } catch (error) {
    fail(error);
    // It still waits, and the person can try again.
    writePlan({ ...plan, error: job.error });
  }
  job = IDLE;
}

/**
 * Prepares the checked backup, or the one that waited too long. Returns at once,
 * see `restoreStatus`.
 * @param {boolean} withoutMissing - Yes to a backup that is marked as not complete
 */
function startRestore(withoutMissing = false) {
  const plan = currentPlan();
  if (job.state === "idle" && plan?.state === "asking") {
    job = { ...IDLE, state: "preparing", step: "safety", found: plan.found };
    prepareAgain(plan).catch(fail);
    return restoreStatus();
  }
  if (job.state !== "checked" || isWaiting()) return restoreStatus();
  const { found } = job;
  if (found.markedIncomplete && withoutMissing !== true) {
    job.error =
      "This backup is not complete. Say first that you want it without the missing text. Nothing was changed.";
    return restoreStatus();
  }
  job = { ...IDLE, state: "preparing", step: "safety", found };
  prepare(found).catch((error) => {
    removeUpload();
    fail(error);
  });
  return restoreStatus();
}

/** Forgets the chosen file, or a prepared restore before Atlas is restarted. */
function cancelRestore() {
  if (isWorking()) return restoreStatus();
  removeUpload();
  const plan = currentPlan();
  if (["ready", "asking", "failed"].includes(plan?.state)) {
    removePlan();
    removePrepared(plan.id);
  }
  job = IDLE;
  return restoreStatus();
}

module.exports = {
  receiveBackup,
  startRestore,
  cancelRestore,
  restoreStatus,
};
