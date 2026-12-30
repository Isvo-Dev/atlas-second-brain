const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

/**
 * Keys and passwords of other services, locked to the Windows account.
 * They lie in server/.env.keys and not in server/.env. A copied folder, a backup
 * or another account cannot open them. A program that runs under the same
 * account can, and so can Atlas while it runs.
 */
const KEYS_FILE = path.resolve(__dirname, "../../.env.keys");
const FORM = "atlas-keys-1";
const TIMEOUT_MS = 30_000;

// These two are checked in the settings file before anything is unlocked, and
// the third is the name of a field.
const NOT_LOCKED = [
  "AUTH_TOKEN",
  "SIG_KEY",
  "GENERIC_OPEN_AI_MODEL_MAX_TOKEN_KEY",
];
const isSecret = (name) =>
  /(_KEY|_TOKEN|_PASSWORD|_CUSTOM_HEADERS|_CONNECTION_STRING)$/.test(name) &&
  !NOT_LOCKED.includes(name);

/** The protection that Windows has for each account. The bytes go in and out through pipes. */
function askWindows(verb, bytes) {
  if (process.platform !== "win32")
    throw new Error("Atlas can lock keys only on Windows so far.");
  const root = process.env.SystemRoot || "C:\\Windows";
  const run = spawnSync(
    path.join(root, "System32/WindowsPowerShell/v1.0/powershell.exe"),
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); [Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${verb}($b,$null,'CurrentUser')))`,
    ],
    {
      input: Buffer.from(bytes).toString("base64"),
      encoding: "utf8",
      env: { SystemRoot: root }, // the other keys of Atlas are not its business
      timeout: TIMEOUT_MS,
      windowsHide: true,
    }
  );
  const answer = Buffer.from(run.stdout || "", "base64");
  if (run.status !== 0 || !answer.length)
    throw new Error("Windows did not lock or open the keys.");
  return answer;
}
const windowsAccount = {
  lock: (bytes) => askWindows("Protect", bytes),
  unlock: (bytes) => askWindows("Unprotect", bytes),
};

function seal(master, keys) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", master, iv);
  cipher.setAAD(Buffer.from(FORM));
  const text = Buffer.concat([
    cipher.update(JSON.stringify(keys), "utf8"),
    cipher.final(),
  ]);
  return {
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    keys: text.toString("base64"),
  };
}

function unseal(master, { iv, tag, keys }) {
  const bytes = (text) => Buffer.from(text, "base64");
  const decipher = crypto.createDecipheriv("aes-256-gcm", master, bytes(iv), {
    authTagLength: 16,
  });
  decipher.setAAD(Buffer.from(FORM));
  decipher.setAuthTag(bytes(tag));
  const text = Buffer.concat([decipher.update(bytes(keys)), decipher.final()]);
  return JSON.parse(text.toString("utf8"));
}

/** Replaces the file in one step. A stop leaves the old one or the new one. */
function replaceFile(file, text) {
  const part = `${file}.part`;
  try {
    fs.writeFileSync(part, text, { mode: 0o600, flush: true });
    fs.renameSync(part, file);
  } finally {
    fs.rmSync(part, { force: true });
  }
}

const same = (a, b) =>
  Object.keys(a).length === Object.keys(b).length &&
  Object.entries(a).every(([name, value]) => b[name] === value);

function createKeyStore({ file = KEYS_FILE, windows = windowsAccount } = {}) {
  let master = null; // the key of the file, open in memory
  let lockedMaster = null;
  let saved = {}; // what the file holds
  let closed = false; // there is a file, and this account cannot open it
  let lockAll = false;

  /** Puts the locked keys into `env`. A readable one was written later, so it stays. */
  function open(env) {
    let text;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return;
      closed = true;
      return console.error("[Atlas] The locked keys could not be read.");
    }
    try {
      const content = JSON.parse(text);
      if (content.form !== FORM) throw new Error("unknown form");
      const key = windows.unlock(Buffer.from(content.master, "base64"));
      saved = unseal(key, content);
      master = key;
      lockedMaster = content.master;
    } catch {
      closed = true;
      return console.error(
        "[Atlas] The locked keys could not be opened. Atlas goes on without them and keeps the file."
      );
    }
    for (const [name, value] of Object.entries(saved))
      if (isSecret(name) && !env[name]) env[name] = value;
  }

  /** Stops with a sentence for the person when a new key could not be locked. */
  function assertReady() {
    if (closed)
      throw new Error(
        "Atlas cannot open the keys that are already locked, so it did not save this one."
      );
    if (master) return;
    try {
      const key = crypto.randomBytes(32);
      const locked = windows.lock(key);
      if (!windows.unlock(locked).equals(key)) throw new Error("not the same");
      master = key;
      lockedMaster = locked.toString("base64");
    } catch {
      throw new Error(
        "Atlas cannot lock keys on this computer, so it did not save this one."
      );
    }
  }

  function write(keys) {
    assertReady();
    replaceFile(
      file,
      JSON.stringify({
        form: FORM,
        master: lockedMaster,
        ...seal(master, keys),
      })
    );
    const again = unseal(master, JSON.parse(fs.readFileSync(file, "utf8")));
    if (!same(again, keys)) throw new Error("The file differs.");
    saved = keys;
  }

  /**
   * Locks the keys among these settings. What it does not return has to stay in
   * the settings file, so a key is never in neither place.
   * @param {Record<string, string>} settings - all settings that are being saved
   * @param {string|null} current - the text of the settings file now
   * @returns {Set<string>} the names that are safe in the locked file
   */
  function keep(settings, current) {
    const secrets = Object.entries(settings).filter(
      ([name, value]) => value && isSecret(name)
    );
    const isReadable = (name, value) =>
      !Object.hasOwn(saved, name) &&
      String(current ?? "")
        .split(/\r?\n/)
        .some((line) => line === `${name}='${value}'`);
    const wanted = Object.fromEntries(
      secrets.filter(([name, value]) => lockAll || !isReadable(name, value))
    );
    if (closed) return new Set();
    if (!same(wanted, saved)) {
      try {
        write(wanted);
      } catch {
        console.error(
          "[Atlas] New keys could not be locked, so they stay in the settings file."
        );
      }
    }
    return new Set(
      secrets
        .filter(([name, value]) => saved[name] === value)
        .map(([name]) => name)
    );
  }

  return {
    open,
    assertReady,
    keep,
    /** From now on, also keys that lay in the settings file before are locked. */
    lockReadable() {
      assertReady();
      lockAll = true;
    },
    /** Puts a file that cannot be opened aside. It is not deleted. */
    startAgain() {
      if (!closed) return;
      fs.renameSync(file, `${file}.${Date.now()}.old`);
      closed = false;
      saved = {};
    },
    /** "closed" when there is a file that this account cannot open. */
    state: () => (closed ? "closed" : "open"),
    /** Whether the text of a settings file holds a key that anybody can read. */
    hasReadable: (text) =>
      [
        ...String(text ?? "").matchAll(/^\s*(\w+)=\s*(["']?)(.*?)\2\s*$/gm),
      ].some(([, name, , value]) => value && isSecret(name)),
    isLocked: (name, value) =>
      Object.hasOwn(saved, name) && saved[name] === value,
  };
}

module.exports = {
  createKeyStore,
  isSecret,
  keyStore: createKeyStore(),
  windowsAccount,
};
