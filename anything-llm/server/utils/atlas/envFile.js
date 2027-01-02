const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { parse } = require("dotenv");
const { isSecret } = require("./keyStore");
const { pause } = require("./renameWhenFree");
const { replaceFile } = require("./replaceFile");

/**
 * Who may write server/.env. The file is replaced as a whole with the settings
 * of the process that writes it. A program that has not loaded the file first
 * would lose the model settings and replace the encryption keys, so only the
 * server itself may write it.
 */
const SERVER_FILE = path.resolve(__dirname, "../../index.js");
const ENV_FILE = path.join(path.dirname(SERVER_FILE), ".env");
// Beside it: the settings before the last change. Git ignores all .env.* files.
const LAST_GOOD = `${ENV_FILE}.last-good`;
const PART = `${ENV_FILE}.part`;
const LOCK = `${ENV_FILE}.lock-`;
const FIRST_LINE = "# Auto-dump ENV from system call on";
const HAS_LAST_LINE = "# The last line says that this file is complete.";
const LAST_LINE = "# Complete";

function sameFile(a, b) {
  if (!a || !b) return false;
  const [x, y] = [path.resolve(a), path.resolve(b)];
  return process.platform === "win32"
    ? x.toLowerCase() === y.toLowerCase()
    : x === y;
}

/** The value of a setting in the text of a settings file, or null. */
function savedValue(text, name) {
  const line = new RegExp(`^\\s*${name}=\\s*["']?([^"'\\s]+)`, "m");
  return line.exec(text ?? "")?.[1] ?? null;
}

/** The encryption key in the text of a settings file, or null. */
const savedKey = (text) => savedValue(text, "SIG_KEY");

/**
 * Whether a server on this port is the real Atlas: it uses the usual port, or
 * the one that its settings file names. A second Atlas from the same folder has
 * the same keys and storage, but it needs a port of its own.
 */
const USUAL_PORT = "3001";
function isOwnPort(port, savedPort) {
  return [USUAL_PORT, savedPort].includes(String(port || USUAL_PORT));
}

/**
 * Why this process must not write the file, or null when it may.
 * @param {Object} params
 * @param {NodeJS.ProcessEnv} params.env
 * @param {string|undefined} params.mainFile - the program that was started
 * @param {string|null} params.current - the text of the file now, null when there is none
 * @param {string|null} params.lastGood - the text of the settings before, for when the file lost its key
 */
function whyNotWrite({
  env,
  mainFile,
  current,
  lastGood = null,
  serverFile = SERVER_FILE,
}) {
  if (env.ATLAS_SKIP_ENV_DUMP === "1") return "ATLAS_SKIP_ENV_DUMP is set";
  if (!sameFile(mainFile, serverFile))
    return "this program is not the Atlas server";
  const ownStorage = path.join(path.dirname(serverFile), "storage");
  if (env.STORAGE_DIR && !sameFile(env.STORAGE_DIR, ownStorage))
    return "this server uses the storage of another copy";
  // A damaged file can have lost its port or a part of its key. Then the last
  // whole settings count, or what this program loaded.
  const text = [current, lastGood].find((item) => item && !isDamaged(item));
  const saved = text ? parse(text) : known;
  const port = saved.SERVER_PORT || known.SERVER_PORT;
  if (Object.keys(saved).length && !isOwnPort(env.SERVER_PORT, port))
    return `this server runs on port ${env.SERVER_PORT}, and Atlas on another one. If this is your only Atlas, write SERVER_PORT='${env.SERVER_PORT}' into the file and start it again`;
  const key = saved.SIG_KEY || savedKey(lastGood);
  if (key && key !== env.SIG_KEY)
    return "this server did not load the file, so its settings would be lost";
  return null;
}

/** The text of a file, or null when there is none. */
function read(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Whether a settings file lost a part. A file that a person wrote can lack
 * anything. One that Atlas wrote has both keys, and newer ones a last line.
 */
function isDamaged(text) {
  if (!text.trim() || text.includes("\0")) return true;
  // Only a piece of the first line is left.
  if (FIRST_LINE.startsWith(text.trimEnd())) return true;
  if (!text.startsWith(FIRST_LINE)) return false;
  const lines = text.split(/\r?\n/);
  if (lines.includes(HAS_LAST_LINE)) return !lines.includes(LAST_LINE);
  const { SIG_KEY, SIG_SALT } = parse(text);
  return !SIG_KEY || !SIG_SALT || /^\w+='[^']*$/.test(lines.at(-1));
}

function remove(file) {
  try {
    fs.rmSync(file, { force: true });
  } catch {
    // It is held for a moment. The next save removes it.
  }
}

const LOCK_AGE = 15_000;

/** Whether the program that made this lock has stopped, or the lock is too old. */
function isLeft(file) {
  const id = Number(file.slice(LOCK.length).split("-")[0]);
  // This program saves one thing at a time, so another lock of its own is an old one.
  if (id === process.pid) return true;
  try {
    if (Date.now() - fs.statSync(file).mtimeMs > LOCK_AGE) return true;
    process.kill(id, 0);
    return false;
  } catch (error) {
    return ["ENOENT", "ESRCH"].includes(error.code);
  }
}

/** Whether another program is saving. Locks that were left behind are removed. */
function isTaken(mine) {
  const folder = path.dirname(LOCK);
  const others = fs
    .readdirSync(folder)
    .map((name) => path.join(folder, name))
    .filter((file) => file.startsWith(LOCK) && file !== mine);
  const left = others.filter(isLeft);
  left.forEach(remove);
  return others.length > left.length;
}

/**
 * One program at a time. Each makes a lock with a name of its own, then looks
 * for others, and steps back when there is one. No name is used twice, also not
 * by the same program: whoever saw a lock go away may remove that name later.
 */
function alone(work) {
  const until = Date.now() + LOCK_AGE + 5_000;
  while (Date.now() < until) {
    const mine = `${LOCK}${process.pid}-${crypto.randomUUID()}`;
    if (!isTaken()) {
      try {
        fs.writeFileSync(mine, "");
        if (!isTaken(mine)) return work();
      } finally {
        remove(mine);
      }
    }
    // Not all at the same moment again.
    pause(5 + Math.random() * 40);
  }
  throw Object.assign(new Error("locked"), { code: "EBUSY" });
}

/** A line that dotenv reads back as the same value. */
function lineOf(name, value) {
  for (const quote of ["'", '"', "`", ""]) {
    const line = `${name}=${quote}${value}${quote}`;
    const back = parse(`${line}\nNEXT='1'`);
    if (back[name] === value && back.NEXT === "1") return line;
  }
  const error = new Error(
    `Atlas could not save its settings: a value cannot hold all three kinds of quotation marks and a # together (${name}). Change it and save again.`
  );
  error.forPerson = true;
  throw error;
}

// One setting as dotenv reads it. Its value can go over more than one line.
const SETTING =
  /^\s*(?:export\s+)?[\w.-]+(?:\s*=\s*?|:\s+?)(?:\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*`(?:\\`|[^`])*`|[^#\r\n]+)?[^\S\r\n]*(?:#.*)?$/gm;

/** The settings of before, without each key that was locked, removed or replaced since. */
function withoutOldKeys(text, next) {
  return text.replace(SETTING, (setting) =>
    Object.entries(parse(setting)).every(
      ([name, value]) => !value || !isSecret(name) || next[name] === value
    )
      ? setting
      : ""
  );
}

/** The settings of before can hold an old key from an earlier save. The new settings are saved already, so a failure here is no failed save. */
function cleanLastGood(next) {
  try {
    const good = read(LAST_GOOD);
    const clear = good && withoutOldKeys(good, next);
    if (clear === good) return;
    const { mode } = fs.statSync(LAST_GOOD);
    replaceFile(LAST_GOOD, clear, { part: PART, mode });
  } catch (error) {
    console.warn(
      `[Atlas] An old key can still be readable in server/.env.last-good (${error.code ?? error.name}). The next save tries again.`
    );
  }
}

// What this process knows to be in the file. Whatever differs from it in the
// file was written by a person or another program, and stays.
let known = parse(read(ENV_FILE) ?? "");

/**
 * The only place that writes server/.env.
 * @param {Object<string, string|null>} mine - every setting that Atlas manages, null when it is not set
 * @param {(value: string) => string} clean
 * @param {{keep: Function}} [keyStore] - locks keys. What it holds safely leaves this file
 * @returns {boolean} false when this program may not write it
 */
function saveSettings(mine, clean, keyStore = null) {
  const refuse = (current) => {
    const why = whyNotWrite({
      env: process.env,
      mainFile: require.main?.filename,
      current,
      lastGood: read(LAST_GOOD),
    });
    if (why) console.warn(`[Atlas] server/.env was not written: ${why}.`);
    return !!why;
  };
  if (refuse(read(ENV_FILE))) return false;
  try {
    return alone(() => {
      // Read again: another program can have saved while this one waited.
      const current = read(ENV_FILE);
      if (refuse(current)) return false;
      const whole = current !== null && !isDamaged(current);
      const saved = whole ? parse(current) : known;
      const next = { ...saved };
      const asSet = { ...saved };
      for (const [name, value] of Object.entries(mine)) {
        if ((value || null) === (known[name] || null)) continue;
        asSet[name] = value || null;
        if (value) next[name] = clean(value);
        else delete next[name];
      }
      // Only settings that Atlas manages: another one would not be locked again at the next save.
      const managed = Object.keys(mine).map((name) => [name, asSet[name]]);
      const locked =
        keyStore?.keep(Object.fromEntries(managed), current) ?? new Set();
      for (const name of locked) delete next[name];
      const lines = Object.entries(next).map((item) => lineOf(...item));
      const before = Object.entries(saved).map((item) => lineOf(...item));
      if (!whole || lines.sort().join() !== before.sort().join()) {
        const mode =
          fs.statSync(ENV_FILE, { throwIfNoEntry: false })?.mode ?? 0o600;
        if (whole)
          replaceFile(LAST_GOOD, withoutOldKeys(current, next), {
            part: PART,
            mode,
          });
        const text = [
          `${FIRST_LINE} ${new Date().toTimeString()}`,
          HAS_LAST_LINE,
          ...lines,
          LAST_LINE,
          "",
        ].join("\n");
        replaceFile(ENV_FILE, text, { part: PART, mode });
        // Only what is really there counts as saved.
        if (read(ENV_FILE) !== text)
          throw Object.assign(new Error("not saved"), { code: "EIO" });
      }
      known = { ...known, ...mine };
      // A setting that is not set has no line, also when a damaged file is written again.
      // A locked key is not in the file, so the next save has to hand it on again.
      for (const name of Object.keys(known))
        if (known[name] === null || locked.has(name)) delete known[name];
      cleanLastGood(next);
      return true;
    });
  } catch (error) {
    if (error.forPerson) throw error;
    // Without the text of the error: it can hold a path or a part of a value.
    throw new Error(
      `Atlas could not save its settings (${error.code ?? error.name}). Nothing was lost. Try again in a moment.`
    );
  }
}

/** Whether this start would make new keys, although there were keys before. */
function wouldReplaceKeys(text, good) {
  const { SIG_KEY, SIG_SALT } = process.env;
  if (SIG_KEY && SIG_SALT) return false;
  // A copy that never writes the file cannot do harm to it.
  const mainFile = require.main?.filename;
  if (whyNotWrite({ env: process.env, mainFile, current: text })) return false;
  // The server makes this folder when it runs for the first time.
  const used = path.join(path.dirname(SERVER_FILE), "storage", "comkey");
  return !!savedKey(good) || fs.existsSync(used);
}

/**
 * Call this when the server starts, before anything makes new keys. New keys in
 * the place of lost ones would make everything unreadable that the old ones protect.
 * The start scripts look for the first sentence and show this line to the person.
 * @param {Object<string, string>} [loaded] - the settings as this start read them. The
 *   file can have changed since, and that is then the work of another program.
 */
function stopIfDamaged(loaded = known) {
  known = loaded;
  const text = read(ENV_FILE);
  const good = read(LAST_GOOD);
  let what = null;
  if (text === null) what = good !== null && "is missing";
  else if (isDamaged(text)) what = "is empty or lost a part";
  const keysAreGone = wouldReplaceKeys(text, good);
  if (keysAreGone) what ||= text === null ? "is missing" : "has lost its keys";
  if (!what) return;

  let help =
    "If this Atlas is new and was never used, delete the file and start Atlas again. If not, do not delete it, and ask for help.";
  if (good !== null)
    help =
      "The settings from before the last change are beside it in .env.last-good. To use them, give the file .env another name, if it is there, and rename .env.last-good to .env. A password that was set last is not in them, and neither is a key that was removed or replaced. Then start Atlas again.";
  else if (keysAreGone)
    help =
      "If you have a copy of this file, put it back and start Atlas again. If not, ask for help.";
  console.error(
    `[Atlas] Atlas cannot use its settings file: server/.env ${what}. Atlas does not start, so that no new keys take the place of the old ones. Nothing was changed. ${help}`
  );
  process.exit(1);
}

module.exports = {
  whyNotWrite,
  savedKey,
  savedValue,
  saveSettings,
  stopIfDamaged,
};
