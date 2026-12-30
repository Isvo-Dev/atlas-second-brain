// The last step of a restore: the restored files take the place of the present
// ones. Atlas has its database open while it runs, so this happens when Atlas
// starts, before anything else. Files are only renamed, never deleted. If one
// step fails, every step before it is undone and Atlas starts as it was.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { hasTable, limitUsers } = require("./restoreUsers");

const DATABASE = "anythingllm.db";
// In a backup, everything of the storage folder is in a folder with this name.
const IN_BACKUP = path.parse(DATABASE).name;
const TRIES = 3;
// What the page sent. A restart makes it useless.
const UPLOAD = ".atlas-restore-upload.zip";
const DAY = 24 * 60 * 60 * 1000;
// The search index and its cache belong to the present sources. They go aside
// too, or a search could find a source that is no longer there. So do the links
// that Atlas found and the yes to an online model in a chat: both name a
// workspace or a chat only by number, and after a restore a number can belong to
// another one. A backup has neither. Atlas finds the links and asks again.
const IN_STORAGE = [
  DATABASE,
  `${DATABASE}-wal`,
  `${DATABASE}-shm`,
  `${DATABASE}-journal`,
  "documents",
  "atlas-sources/link-addresses.json",
  "lancedb",
  "vector-cache",
  "atlas-links",
  "atlas-online-chats.json",
];
const VAULT = "vault";
const DROPPED_FILES = "direct-uploads";
// Files that people dropped into chats, of which a backup holds those that its
// chats read, and files, pictures and speech that Atlas made, which are not in
// a backup. The restored chats find them where they are.
const CHAT_FILES = [
  DROPPED_FILES,
  "generated-files",
  "generated-images",
  "tts-cache",
];

const storageDir = () =>
  process.env.STORAGE_DIR
    ? path.resolve(process.env.STORAGE_DIR)
    : path.resolve(__dirname, "../../storage");
// The plan is there only while a restore waits or runs. If it is damaged, Atlas
// does not start. The result of a finished one is in a file of its own, which
// may be damaged without harm.
const planFile = () => path.join(storageDir(), "atlas-restore", "plan.json");
const lastFile = () => path.join(storageDir(), "atlas-restore", "last.json");

/** Where the restored files wait, and where the present ones go. */
function places(id, vaultRoot) {
  const folder = path.join(storageDir(), "atlas-restore", id);
  return {
    folder,
    fresh: path.join(folder, "new"),
    kept: path.join(folder, "before"),
    freshVault: `${vaultRoot}-restore-${id}`,
    keptVault: `${vaultRoot}-before-${id}`,
  };
}

function itemsOf(id, vaultRoot) {
  const { fresh, kept, freshVault, keptVault } = places(id, vaultRoot);
  return [
    ...IN_STORAGE.map((name) => ({
      name,
      live: path.join(storageDir(), name),
      fresh: path.join(fresh, IN_BACKUP, name),
      kept: path.join(kept, name),
    })),
    { name: VAULT, live: vaultRoot, fresh: freshVault, kept: keptVault },
  ];
}

const STATES = ["ready", "asking", "switching", "done", "failed"];

/** An error without the names of files, which can tell what somebody works on. */
const reason = (error) =>
  [
    error?.code,
    String(error?.message ?? error)
      .split(/['"`\n]/)[0]
      .trim(),
  ]
    .filter(Boolean)
    .join(" ");

const pause = () =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);

/** Another program, such as a virus scanner, can hold a file for a moment. */
function move(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  for (let attempt = 1; ; attempt++) {
    try {
      return fs.renameSync(from, to);
    } catch (error) {
      if (attempt === 10 || !["EPERM", "EBUSY", "EACCES"].includes(error.code))
        throw error;
      pause();
    }
  }
}

function readNote(file) {
  const plan = JSON.parse(fs.readFileSync(file, "utf8"));
  const known = plan?.id && STATES.includes(plan.state);
  if (!known || !plan.vault || !Array.isArray(plan.fresh))
    throw new Error("the plan is not complete");
  return plan;
}

/** How the last restore ended. */
function readLast() {
  try {
    return readNote(lastFile());
  } catch (error) {
    if (error.code !== "ENOENT")
      console.error(
        `[Atlas] The note on the last restore cannot be read (${error.code ?? "damaged file"}: atlas-restore/last.json). That restore was finished, so Atlas starts without it.`
      );
    return null;
  }
}

/**
 * Only a missing file means that there is no restore. Any other trouble is an
 * error: a plan that cannot be read can belong to a switch that stopped halfway.
 */
function readPlan() {
  for (let attempt = 1; ; attempt++) {
    try {
      return readNote(planFile());
    } catch (error) {
      if (error.code === "ENOENT") return readLast();
      if (attempt === 10) throw error;
      pause();
    }
  }
}

function writeNote(file, plan) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const part = `${file}.part`;
  const handle = fs.openSync(part, "w");
  fs.writeFileSync(handle, JSON.stringify(plan, null, 2));
  fs.fsyncSync(handle);
  fs.closeSync(handle);
  move(part, file);
  return plan;
}
const writePlan = (plan) => writeNote(planFile(), plan);

function removePlan() {
  for (const file of [planFile(), lastFile()]) fs.rmSync(file, { force: true });
}

/**
 * The switch makes the folder for the replaced files before it moves the first
 * one. Without such a folder nothing was moved. One of an earlier restore looks
 * the same, and then the answer is yes, to be safe.
 */
function canHaveMoved(vaultRoot) {
  const folder = path.dirname(planFile());
  const beside = `${path.basename(vaultRoot)}-before-`;
  return (
    fs
      .readdirSync(folder)
      .some((id) => fs.existsSync(path.join(folder, id, "before"))) ||
    fs
      .readdirSync(path.dirname(vaultRoot))
      .some((name) => name.startsWith(beside))
  );
}

/** Whether Atlas may start although it cannot read the plan. */
function startsWithoutPlan(error) {
  try {
    const vault = require("./config").getVaultRoot();
    if (canHaveMoved(vault)) return false;
    if (error.code) {
      console.error(
        `[Atlas] The plan of a restore cannot be read now (${error.code}: atlas-restore/plan.json in the storage folder), but nothing was moved, so Atlas starts. The restore still waits.`
      );
      return true;
    }
    console.error(
      "[Atlas] The plan of a restore is damaged (atlas-restore/plan.json in the storage folder), but nothing was moved, so Atlas starts. The plan is now in plan-damaged.json."
    );
    writeNote(lastFile(), {
      id: "damaged",
      state: "failed",
      vault,
      fresh: [],
      safetyBackup: "",
      error:
        "Atlas could not read its plan of this restore any more. Nothing was changed. Choose the backup again.",
    });
    move(planFile(), path.join(path.dirname(planFile()), "plan-damaged.json"));
    return true;
  } catch (trouble) {
    console.error("[Atlas] restore, damaged plan:", reason(trouble));
    return false;
  }
}

/** Nothing is left to do or to undo, so the plan must not stop a later start. */
function putAside() {
  try {
    if (!fs.existsSync(planFile())) return;
    const plan = readPlan();
    if (!["done", "failed"].includes(plan.state)) return;
    writeNote(lastFile(), plan);
    fs.rmSync(planFile());
  } catch (error) {
    // It stays where it is, and the next start tries again.
    console.error("[Atlas] restore, plan:", reason(error));
  }
}

/** Works from any point at which the switch can have stopped. */
function undo(items, fresh) {
  for (const item of [...items].reverse()) {
    const arrived = fresh.includes(item.name) && !fs.existsSync(item.fresh);
    if (arrived && fs.existsSync(item.live)) move(item.live, item.fresh);
    if (!fs.existsSync(item.kept)) continue;
    // Made by another program after the present one had gone aside.
    if (fs.existsSync(item.live))
      move(item.live, `${item.kept}.stray-${Date.now()}`);
    move(item.kept, item.live);
  }
}

/** Every file of one folder also gets into another, without taking up space twice. */
function linkFiles(from, to) {
  if (!fs.existsSync(from)) return;
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const [file, link] = [from, to].map((dir) => path.join(dir, entry.name));
    if (entry.isDirectory()) linkFiles(file, link);
    if (!entry.isFile() || fs.existsSync(link)) continue;
    fs.mkdirSync(to, { recursive: true });
    try {
      fs.linkSync(file, link);
    } catch {
      // Not every disk can do that.
      fs.copyFileSync(file, link, fs.constants.COPYFILE_EXCL);
    }
  }
}

/**
 * Atlas regularly deletes the files that no chat in its database names. After
 * a restore those are the files of the replaced chats. So they are kept with
 * the replaced database, and what an earlier restore kept is there again.
 */
function keepChatFiles(id) {
  const kept = path.dirname(places(id, "").folder);
  for (const name of CHAT_FILES)
    linkFiles(
      path.join(storageDir(), name),
      path.join(places(id, "").kept, name)
    );
  for (const entry of fs.readdirSync(kept, { withFileTypes: true }))
    if (entry.isDirectory() && entry.name !== id)
      for (const name of CHAT_FILES)
        linkFiles(
          path.join(places(entry.name, "").kept, name),
          path.join(storageDir(), name)
        );
}

/**
 * What the chats of the backup read. A file that is there already stays. Only
 * after the switch, so that it is not taken for a file of the replaced chats.
 */
function addDroppedFiles(id) {
  linkFiles(
    path.join(places(id, "").fresh, IN_BACKUP, DROPPED_FILES),
    path.join(storageDir(), DROPPED_FILES)
  );
}

/** The dropped files are linked, not moved, so they are still there twice. */
function removeUnpacked(id) {
  try {
    fs.rmSync(places(id, "").fresh, { recursive: true, force: true });
  } catch (error) {
    // The next restore tries again.
    console.error("[Atlas] restore, unpacked files:", reason(error));
  }
}

const KEYS = [
  { table: "api_keys", columns: ["secret", "scope", "scopeConfig"] },
  { table: "browser_extension_api_keys", columns: ["key"] },
];

/**
 * Somebody can have deleted a key for safety after the backup was made. So a
 * key comes back only if the present Atlas still has it with the same limits.
 * @returns {number} How many keys were left out
 */
function leaveOutOldKeys({ live, fresh }) {
  const Database = require("better-sqlite3");
  const read = (db) =>
    KEYS.map(({ table, columns }) => {
      if (!hasTable(db, table)) return new Map();
      const rows = db.prepare(`SELECT id, ${columns} FROM ${table}`).all();
      return new Map(
        rows.map((row) => [
          JSON.stringify(columns.map((column) => row[column])),
          row.id,
        ])
      );
    });

  let present = KEYS.map(() => new Map());
  if (fs.existsSync(live)) {
    const db = new Database(live, { fileMustExist: true });
    try {
      // Atlas can have been stopped hard. What still waits beside the database
      // goes into it now, so that the file is complete before it is moved.
      db.pragma("wal_checkpoint(TRUNCATE)");
      present = read(db);
    } finally {
      db.close();
    }
  }
  const db = new Database(fresh, { fileMustExist: true });
  try {
    let leftOut = 0;
    db.transaction(() => {
      read(db).forEach((found, index) => {
        for (const [key, id] of found) {
          if (present[index].has(key)) continue;
          db.prepare(`DELETE FROM ${KEYS[index].table} WHERE id = ?`).run(id);
          leftOut++;
        }
      });
    })();
    return leftOut;
  } finally {
    db.close();
  }
}

const SIGN_IN_ROUND = "atlas_sign_in_round";

/**
 * A sign-in names a user only by number, and after a restore a number can
 * belong to somebody else. So a restore begins a new round, and a sign-in from
 * an earlier one no longer counts. The round is in the restored database, so it
 * comes into force together with it.
 */
function endSignIns({ fresh }) {
  const Database = require("better-sqlite3");
  const db = new Database(fresh, { fileMustExist: true });
  try {
    db.transaction(() => {
      if (hasTable(db, "system_settings"))
        db.prepare(
          "INSERT INTO system_settings (label, value) VALUES (?, ?) ON CONFLICT (label) DO UPDATE SET value = excluded.value"
        ).run(SIGN_IN_ROUND, crypto.randomUUID());
      for (const table of ["temporary_auth_tokens", "password_reset_tokens"])
        if (hasTable(db, table)) db.prepare(`DELETE FROM ${table}`).run();
    })();
  } finally {
    db.close();
  }
}

/** Call this after the switch. `makeJWT` and `decodeJWT` use the round. */
function loadSignInRound() {
  const file = path.join(storageDir(), DATABASE);
  let round = "";
  try {
    if (fs.existsSync(file)) {
      const Database = require("better-sqlite3");
      const db = new Database(file, { fileMustExist: true });
      try {
        if (hasTable(db, "system_settings"))
          round =
            db
              .prepare("SELECT value FROM system_settings WHERE label = ?")
              .get(SIGN_IN_ROUND)?.value ?? "";
      } finally {
        db.close();
      }
    }
  } catch (error) {
    // Everybody signs in again, rather than an old sign-in opening Atlas.
    console.error("[Atlas] sign-in round:", error.code ?? error.name);
    round = crypto.randomUUID();
  }
  process.env.ATLAS_SIGN_IN_ROUND = round;
}

const MIGRATIONS = path.join(__dirname, "../../prisma/migrations");

/** Why the restored database must not take its place here, or null. */
function whyNotSwitch(file) {
  const Database = require("better-sqlite3");
  const db = new Database(file, { fileMustExist: true });
  try {
    if (hasTable(db, "_prisma_migrations")) {
      const inBackup = db
        .prepare("SELECT DISTINCT migration_name FROM _prisma_migrations")
        .pluck()
        .all();
      const here = fs
        .readdirSync(MIGRATIONS, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map(({ name }) => name);
      if (inBackup.sort().join() !== here.sort().join())
        return "Atlas was updated after this restore was prepared. Nothing was changed. Prepare the restore again: choose the backup once more.";
    }
    // Somebody can have turned the password off since the preparation, and
    // with several users nobody can sign in without this key.
    const severalUsers =
      hasTable(db, "system_settings") &&
      db
        .prepare(
          "SELECT 1 FROM system_settings WHERE label = 'multi_user_mode' AND value = 'true'"
        )
        .get();
    if (severalUsers && !process.env.JWT_SECRET)
      return "This backup has several users, but Atlas no longer has the key it needs for signing in, for example because its password was turned off. Nothing was changed. Choose the backup again.";
    return null;
  } finally {
    db.close();
  }
}

function switchOver(plan, items) {
  const missing = items.filter(
    ({ name, fresh }) => plan.fresh.includes(name) && !fs.existsSync(fresh)
  );
  if (missing.length || !plan.fresh.includes(DATABASE)) {
    writePlan({
      ...plan,
      state: "failed",
      error:
        "The prepared files are no longer there. Nothing was changed. Choose the backup again.",
    });
    return;
  }

  writePlan({ ...plan, state: "switching" });
  try {
    const database = items.find(({ name }) => name === DATABASE);
    const refusal = whyNotSwitch(database.fresh);
    if (refusal) {
      writePlan({ ...plan, state: "failed", error: refusal });
      return;
    }
    // Before the first move, see `canHaveMoved`.
    fs.mkdirSync(places(plan.id, "").kept, { recursive: true });
    keepChatFiles(plan.id);
    // A second attempt finds none left, so what the first one found still counts.
    const keysLeftOut = (plan.keysLeftOut ?? 0) + leaveOutOldKeys(database);
    const users = limitUsers(database);
    for (const [kind, names] of Object.entries(plan.users ?? {}))
      users[kind] = [...new Set([...names, ...users[kind]])];
    endSignIns(database);
    plan = { ...plan, keysLeftOut, users };
    writePlan({ ...plan, state: "switching" });
    for (const { name, live, fresh, kept } of items) {
      if (fs.existsSync(live)) move(live, kept);
      if (plan.fresh.includes(name)) move(fresh, live);
    }
    addDroppedFiles(plan.id);
    writePlan({ ...plan, state: "done", error: null });
    console.log("[Atlas] The backup was restored.");
    removeUnpacked(plan.id);
  } catch (error) {
    console.error("[Atlas] restore, switch:", reason(error));
    undo(items, plan.fresh);
    writePlan({
      ...plan,
      state: "ready",
      error:
        "Atlas could not put the backup in place, because another program still used its files. Nothing was changed. Close Atlas completely, then start it again.",
    });
  }
}

/** Call this before anything opens the database. */
function switchAtStart() {
  switchIfPrepared();
  putAside();
}

function stillReady() {
  try {
    return readPlan()?.state === "ready";
  } catch {
    return false;
  }
}

function switchIfPrepared() {
  try {
    fs.rmSync(path.join(require("./config").getBackupDir(), UPLOAD), {
      force: true,
    });
  } catch (error) {
    console.error("[Atlas] restore, sent file:", reason(error));
  }
  let plan;
  try {
    plan = readPlan();
  } catch (error) {
    if (startsWithoutPlan(error)) return;
    console.error(
      `[Atlas] Atlas cannot read how far a restore got (${error.code ?? "damaged file"}: atlas-restore/plan.json in its storage folder). It does not start, so that old and new data are not mixed. Nothing was deleted. Restart the computer, then start Atlas again. If this message stays, do not delete the file, and ask for help.`
    );
    process.exit(1);
  }
  if (!["ready", "switching"].includes(plan?.state)) return;
  try {
    const items = itemsOf(plan.id, require("./config").getVaultRoot());
    // Atlas or the computer stopped in the middle of the last attempt.
    // The vault of that attempt, because the settings can name another one now.
    if (plan.state === "switching")
      undo(itemsOf(plan.id, plan.vault), plan.fresh);
    if (plan.storage !== storageDir() || plan.vault !== items.at(-1).live) {
      writePlan({
        ...plan,
        state: "failed",
        error:
          "Atlas now keeps its data in another folder. Nothing was changed. Choose the backup again.",
      });
      return;
    }
    if (plan.tries >= TRIES) {
      writePlan({
        ...plan,
        state: "failed",
        error:
          "Atlas tried three times to put the backup in place. Nothing was changed. Restart the computer, then choose the backup again.",
      });
      return;
    }
    // Somebody who starts Atlas days later no longer expects it.
    const age = Date.now() - plan.prepared;
    if (!(age > -DAY / 24 && age < DAY)) {
      writePlan({ ...plan, state: "asking" });
      return;
    }
    plan = writePlan({ ...plan, state: "ready", tries: plan.tries + 1 });
    switchOver(plan, items);
  } catch (error) {
    // Before the first move the plan says "switching", and it says "ready" again
    // only when all is back. So here nothing was moved.
    if (stillReady()) {
      console.error(
        `[Atlas] Atlas could not begin the restore (${reason(error)}: atlas-restore/plan.json in its storage folder). Nothing was changed. The restore still waits.`
      );
      return;
    }
    // Only when even going back failed. Starting now could write into a mix of
    // old and new files. The next start goes back first.
    console.error(
      `[Atlas] A restore stopped halfway and could not be undone (${reason(error)}). Atlas does not start, so that nothing is lost. Close every program that uses Atlas, then start it again. Your data is in the folder atlas-restore of its storage folder and beside the vault.`
    );
    process.exit(1);
  }
}

module.exports = {
  DATABASE,
  UPLOAD,
  VAULT,
  itemsOf,
  loadSignInRound,
  places,
  readPlan,
  reason,
  removePlan,
  storageDir,
  switchAtStart,
  writePlan,
};
