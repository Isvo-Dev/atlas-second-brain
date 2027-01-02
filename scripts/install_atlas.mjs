// First-run install: packages, settings file, empty database, Python helper and models.
// Setup Atlas calls it. Safe to run again: it never replaces settings or data that exist.
//   node scripts/install_atlas.mjs [--chat <model>] [--models a,b] [--skip-packages] [--skip-models] [--speech-model]
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SERVER = path.join(ROOT, "anything-llm", "server");
const COLLECTOR = path.join(ROOT, "anything-llm", "collector");
const STORAGE = path.join(SERVER, "storage");
const LOCAL = path.join(ROOT, ".local");
const WINDOWS = process.platform === "win32";
const OLLAMA_HOST = "127.0.0.1:11435"; // the same address and model folder that Start Atlas uses
const args = process.argv.slice(2);
const value = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] || "" : "");

function fail(message) {
  console.error(`\n  [!] ${message}`);
  process.exit(1);
}

function run(what, command, params, options = {}) {
  console.log(`\n${what} ...`);
  const { status } = spawnSync(command, params, { stdio: "inherit", ...options });
  return status === 0;
}

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 13))
  fail(`Atlas needs Node.js 22.13 or newer. This is ${process.version}. Get it from https://nodejs.org and start setup again.`);

// Look for everything before the first download, so that nobody waits for an hour and then has to install something.
const models = args.includes("--skip-models") ? [] : value("--models").split(",").filter(Boolean);
const venv = path.join(LOCAL, "sidecar-venv");
const python = path.join(venv, WINDOWS ? "Scripts/python.exe" : "bin/python");
const works = (command, ...params) => spawnSync(command, params).status === 0;
const needsPython = !args.includes("--skip-packages") && !works(python, "-c", "");
// Only 3.11: the packages for reading scans and Office files were tested with it. The newest Python can be too new for them.
const python311 =
  needsPython &&
  [["py", "-3.11"], ["python3.11"], ["python3"], ["python"], [path.join(process.env.LOCALAPPDATA || "", "Programs/Python/Python311/python.exe")]]
    .find((c) => works(...c, "-c", "import sys; sys.exit(sys.version_info[:2] != (3, 11))"));
const ollama =
  models.length &&
  ["ollama", path.join(process.env.LOCALAPPDATA || "", "Programs/Ollama/ollama.exe"), "/opt/homebrew/bin/ollama"].find((c) => works(c, "--version"));
const missing = [
  needsPython &&
    !python311 &&
    `Python 3.11 was not found. A newer Python does not fit. Get it from https://www.python.org/downloads/release/python-3119/
      Go down to "Files" and take ${WINDOWS ? '"Windows installer (64-bit)". In its first window, tick "Add python.exe to PATH"' : '"macOS 64-bit universal2 installer"'}.`,
  models.length && !ollama && "Ollama was not found. Get it from https://ollama.com/download",
].filter(Boolean);
if (missing.length) fail(`${missing.join("\n  [!] ")}\n\n  Then start Setup Atlas again. Nothing was downloaded yet.`);

const env = { ...process.env, DATABASE_URL: `file:${path.join(STORAGE, "anythingllm.db").replaceAll("\\", "/")}` };
const prisma = (what, ...params) =>
  run(what, process.execPath, [path.join(SERVER, "node_modules/prisma/build/index.js"), ...params], { cwd: SERVER, env }) ||
  fail(`${what} did not work. The message above says why.`);

// On Windows, reading scans and Office files needs short paths: its parts have long names and Windows stops at 260 characters.
if (WINDOWS && ROOT.length > 60)
  console.log(`\n  [!] This folder has a long path (${ROOT.length} characters). Reading PDFs and Office files may not install.\n      If setup stops and says that it is incomplete, move the Atlas folder to a short path, as the README says, and start setup again.`);

if (!args.includes("--skip-packages")) {
  // yarn 1 starts a compile for every package that has a binding.gyp, also when the package brings its ready-made part.
  // A compile needs Visual Studio or Xcode, which most people do not have. So the compile is skipped where the ready-made part
  // is there (today: better-sqlite3), and runs as usual where it is not.
  fs.mkdirSync(LOCAL, { recursive: true });
  const noCompile = path.join(LOCAL, "ready-made-parts.cjs");
  fs.writeFileSync(
    noCompile,
    `const fs = require("fs"), path = require("path"), { spawnSync } = require("child_process");
const ready = path.join(process.cwd(), "prebuilds", process.platform + "-" + process.arch + ".node");
if (fs.existsSync(ready)) { console.log("ready-made part found, no compile: " + path.basename(process.cwd())); process.exit(0); }
const node = path.dirname(process.execPath);
const gyp = ["node_modules/npm/node_modules/node-gyp/bin/node-gyp.js", "../lib/node_modules/npm/node_modules/node-gyp/bin/node-gyp.js"]
  .map((p) => path.join(node, p)).find((p) => fs.existsSync(p));
if (!gyp) { console.error(path.basename(process.cwd()) + " has no ready-made part for this computer and no compiler was found."); process.exit(1); }
process.exit(spawnSync(process.execPath, [gyp, ...process.argv.slice(2)], { stdio: "inherit" }).status ?? 1);
`
  );
  for (const [name, cwd] of [["server", SERVER], ["document reader", COLLECTOR]])
    // npx is a .cmd file on Windows, which only starts through a shell. Nothing from outside goes into this line.
    if (!run(`Installing the ${name}`, "npx --yes yarn@1.22.22 install --frozen-lockfile --production", [], { cwd, shell: true, env: { ...process.env, npm_config_node_gyp: noCompile } }))
      fail(`The ${name} could not be installed. The lines above say why. If they speak of the network, check the internet connection. Then start setup again.`);
  prisma("Preparing the database program", "generate");
}

for (const dir of [STORAGE, path.join(COLLECTOR, "hotdir"), LOCAL]) fs.mkdirSync(dir, { recursive: true });

const envFile = path.join(SERVER, ".env");
if (!fs.existsSync(envFile)) {
  const chat = value("--chat");
  const secret = () => crypto.randomBytes(32).toString("hex");
  const lines = {
    SIG_KEY: secret(),
    SIG_SALT: secret(),
    ...(chat && { LLM_PROVIDER: "ollama", OLLAMA_MODEL_PREF: chat, OLLAMA_MODEL_TOKEN_LIMIT: "8192" }),
    OLLAMA_BASE_PATH: `http://${OLLAMA_HOST}`,
    EMBEDDING_ENGINE: "ollama",
    EMBEDDING_BASE_PATH: `http://${OLLAMA_HOST}`,
    EMBEDDING_MODEL_PREF: "bge-m3:latest",
    EMBEDDING_MODEL_MAX_CHUNK_LENGTH: "8192",
    VECTOR_DB: "lancedb",
    DISABLE_TELEMETRY: "true",
  };
  fs.writeFileSync(envFile, Object.entries(lines).map(([k, v]) => `${k}='${v}'\n`).join(""), { mode: 0o600 });
}

prisma("Creating or updating the database", "migrate", "deploy");
const Database = createRequire(path.join(SERVER, "package.json"))("better-sqlite3");
const db = new Database(path.join(STORAGE, "anythingllm.db"));
for (const [label, setting] of [["text_splitter_chunk_size", "1600"], ["text_splitter_chunk_overlap", "350"]])
  if (!db.prepare("select 1 from system_settings where label = ?").get(label))
    db.prepare("insert into system_settings (label, value) values (?, ?)").run(label, setting);
db.close();

if (!args.includes("--skip-packages")) {
  if (needsPython && !run("Preparing Python", python311[0], [...python311.slice(1), "-m", "venv", "--clear", venv]))
    fail("Python could not be prepared.");
  const list = path.join(ROOT, "atlas-layer/03-icm-vault-sidecar/requirements.txt");
  if (!run("Installing the scan and Office readers", python, ["-m", "pip", "install", "--disable-pip-version-check", "-r", list]))
    fail("Setup is incomplete. The scan, Office and speech readers did not install. Check the connection and folder path, then run setup again.");
  // Packages can install without a complaint and still be unable to open sound. Then Dictate, Talk and podcasts are dead
  // until a person tries them, so both ways of opening sound are tried here on a generated tone.
  if (!run("Checking that sound can be opened", python, [path.join(ROOT, "atlas-layer/03-icm-vault-sidecar/sound_check.py")]))
    fail("Setup is incomplete. The installed parts cannot open sound, so dictation, voice conversations and podcasts would not work. The lines above say why. Run setup again.");
}

// Podcasts and sound files are turned into text by a small speech model. Atlas never fetches it by itself, so setup offers it.
// It goes into the Atlas folder, where the part that listens looks first.
if (args.includes("--speech-model")) {
  const folder = path.join(LOCAL, "whisper-models");
  fs.mkdirSync(folder, { recursive: true });
  const fetchIt =
    "import sys\nfrom faster_whisper import WhisperModel\nWhisperModel('tiny', device='cpu', compute_type='int8', download_root=sys.argv[1])";
  if (!run("Downloading the speech model (Whisper tiny, about 75 MB, from Hugging Face)", python, ["-c", fetchIt, folder])) {
    // A folder without a finished model would hide a model that is somewhere else on this computer, and setup would not ask again.
    const finished = fs.readdirSync(folder, { recursive: true }).some((name) => path.basename(String(name)) === "model.bin");
    if (!finished) fs.rmSync(folder, { recursive: true, force: true });
    console.log("  [!] The speech model could not be fetched. Atlas works without it, but local dictation, podcasts and sound transcription need this model. Start setup again to retry.");
  }
}

if (models.length) {
  const oenv = { ...process.env, OLLAMA_HOST, OLLAMA_NO_CLOUD: "1", OLLAMA_MODELS: path.join(LOCAL, "diagnostics/models") };
  const up = () => fetch(`http://${OLLAMA_HOST}/api/tags`).then((r) => r.ok, () => false);
  let mine = null;
  if (!(await up())) {
    fs.mkdirSync(oenv.OLLAMA_MODELS, { recursive: true });
    mine = spawn(ollama, ["serve"], { env: oenv, stdio: "ignore", windowsHide: true });
    for (let i = 0; i < 60 && !(await up()); i++) await new Promise((r) => setTimeout(r, 500));
  }
  const failed = models.filter((m) => !run(`Downloading the model ${m}`, ollama, ["pull", m], { env: oenv }));
  mine?.kill();
  if (failed.length) fail(`These models are missing: ${failed.join(", ")}. Check the internet connection and start setup again.`);
}
console.log("\nAtlas is installed.");
process.exit(0);
