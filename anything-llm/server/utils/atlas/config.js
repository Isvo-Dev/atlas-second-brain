const fs = require("fs");
const path = require("path");
const { replaceFile } = require("./replaceFile");
const { isWithin } = require("../files");

const REPO_ROOT = path.resolve(__dirname, "../../../..");
const DEFAULT_CONFIG_PATH = path.resolve(
  REPO_ROOT,
  "atlas-layer",
  "02-settings",
  "atlas.config.json"
);

const ALLOWED_LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const SAFE_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,180}$/;
const SAFE_BACKUP_ZIP_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,160}\.zip$/;
const RESERVED_WIN_NAMES = new Set([
  "CON",
  "PRN",
  "AUX",
  "NUL",
  ...Array.from({ length: 9 }, (_, i) => `COM${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `LPT${i + 1}`),
]);

const DEFAULT_ATLAS_CONFIG = Object.freeze({
  schemaVersion: 1,
  theme: "linear-studio",
  density: "compact",
  simplifiedSettings: true,
  showRawSettings: false,
  onlineAi: false,
  internetSearch: false,
  hardwareProfile: "auto",
  modelMode: "local-qwen",
  activeModel: "qwen3:4b-instruct",
  features: {
    scopeLock: true,
    hardwarePill: true,
    saveNote: true,
    pdfJump: true,
    backup: true,
    visualShelf: true,
    mindmap3d: true,
    silentReels: true,
    mcpBridge: true,
    // "Talk with Atlas". Off hides it. Dictation and reading aloud stay.
    voice: true,
  },
  workspaceCloudMcp: {},
});

const ALLOWED_THEMES = new Set([
  "linear-studio",
  "obsidian-calm",
  "warm-editorial",
  "nordic-slate",
  "swiss-mono",
]);
const ALLOWED_DENSITIES = new Set(["compact", "comfortable"]);
const ALLOWED_PROFILES = new Set([
  "auto",
  "air-compact",
  "air-8gb",
  "balanced-16gb",
  "desktop-gpu",
]);
const ALLOWED_MODEL_MODES = new Set([
  "local-qwen",
  "local-qwen-abliterated",
  "openai-oauth",
]);

function assertLoopbackUrl(rawUrl, fallbackUrl) {
  const candidate = String(rawUrl || fallbackUrl || "").trim();
  if (!candidate) return fallbackUrl;
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(`Invalid loopback URL: ${candidate}`);
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error(`URL must use http or https scheme: ${candidate}`);
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!ALLOWED_LOOPBACK_HOSTS.has(hostname)) {
    throw new Error(
      `Refusing non-loopback upstream URL "${hostname}"; only 127.0.0.1/localhost permitted`
    );
  }
  return candidate.replace(/\/+$/, "");
}

function getSidecarUrl() {
  return assertLoopbackUrl(
    process.env.ATLAS_SIDECAR_URL,
    "http://127.0.0.1:8795"
  );
}

function getOllamaUrl() {
  return assertLoopbackUrl(
    process.env.OLLAMA_BASE_PATH || process.env.ATLAS_OLLAMA_URL,
    "http://127.0.0.1:11435"
  );
}

function getMcpUrl() {
  return assertLoopbackUrl(
    process.env.ATLAS_MCP_URL,
    "http://127.0.0.1:8796"
  );
}

function getConfigPath() {
  return process.env.ATLAS_CONFIG_PATH
    ? path.resolve(process.env.ATLAS_CONFIG_PATH)
    : DEFAULT_CONFIG_PATH;
}

function getVaultRoot() {
  return process.env.ATLAS_VAULT_ROOT
    ? path.resolve(process.env.ATLAS_VAULT_ROOT)
    : path.resolve(REPO_ROOT, ".local", "atlas-vault");
}

function getBackupDir() {
  return process.env.ATLAS_BACKUP_DIR
    ? path.resolve(process.env.ATLAS_BACKUP_DIR)
    : path.resolve(REPO_ROOT, ".local", "backups");
}

function getAnythingLlmDbPath() {
  const storageDir = process.env.STORAGE_DIR
    ? path.resolve(process.env.STORAGE_DIR)
    : path.resolve(__dirname, "../../storage");
  return path.resolve(storageDir, "anythingllm.db");
}

function validateSlug(rawSlug) {
  if (typeof rawSlug !== "string" || !rawSlug.trim()) {
    throw new Error("Workspace slug must be a non-empty string.");
  }
  const clean = rawSlug.trim().toLowerCase();
  if (!SLUG_RE.test(clean) || RESERVED_WIN_NAMES.has(clean.toUpperCase())) {
    throw new Error(`Invalid workspace slug "${rawSlug}".`);
  }
  return clean;
}

function validateSafeFilename(rawName, { allowManifest = false } = {}) {
  if (typeof rawName !== "string" || !rawName.trim()) {
    throw new Error("Filename must be a non-empty string.");
  }
  const clean = rawName.trim();
  if (
    clean.includes("\0") ||
    clean.includes("/") ||
    clean.includes("\\") ||
    clean.includes(":") ||
    clean === "." ||
    clean === ".." ||
    clean.includes("..") ||
    clean.endsWith(".") ||
    !SAFE_FILENAME_RE.test(clean) ||
    RESERVED_WIN_NAMES.has(clean.split(".")[0].toUpperCase())
  ) {
    throw new Error("Unsafe filename rejected.");
  }
  if (!allowManifest && clean === "_manifest.json") {
    throw new Error("Internal manifest file cannot be accessed directly.");
  }
  return clean;
}

function validateBackupZipName(rawName) {
  if (typeof rawName !== "string" || !rawName.trim()) {
    throw new Error("Backup filename must be a non-empty string.");
  }
  const clean = rawName.trim();
  if (
    clean.includes("\0") ||
    clean.includes("/") ||
    clean.includes("\\") ||
    clean.includes("..") ||
    !SAFE_BACKUP_ZIP_RE.test(clean)
  ) {
    throw new Error("Invalid backup archive filename.");
  }
  return clean;
}

async function sidecarFetch(
  routePath,
  { method = "GET", body = undefined, headers = {}, timeoutMs = 15000 } = {}
) {
  const url = `${getSidecarUrl()}${routePath.startsWith("/") ? routePath : `/${routePath}`}`;
  const reqHeaders = { ...headers };
  let serializedBody = body;
  if (
    body !== undefined &&
    typeof body !== "string" &&
    !Buffer.isBuffer(body)
  ) {
    serializedBody = JSON.stringify(body);
    if (!reqHeaders["Content-Type"]) {
      reqHeaders["Content-Type"] = "application/json";
    }
  }
  return await fetch(url, {
    method,
    headers: reqHeaders,
    body: serializedBody,
    signal: AbortSignal.timeout(timeoutMs),
  });
}

async function sidecarJson(routePath, options = {}) {
  try {
    const res = await sidecarFetch(routePath, options);
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { raw: text };
    }
    return {
      ok: res.ok,
      status: res.status,
      data,
      error: res.ok ? null : data?.error || `Sidecar HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      data: null,
      error: err?.message || "Sidecar unreachable",
    };
  }
}

function normalizeConfig(raw = {}) {
  const features = { ...DEFAULT_ATLAS_CONFIG.features };
  if (raw && typeof raw.features === "object" && raw.features !== null) {
    for (const key of Object.keys(DEFAULT_ATLAS_CONFIG.features)) {
      if (typeof raw.features[key] === "boolean") {
        features[key] = raw.features[key];
      }
    }
  }

  const workspaceCloudMcp = {};
  if (
    raw &&
    typeof raw.workspaceCloudMcp === "object" &&
    raw.workspaceCloudMcp !== null
  ) {
    for (const [slugKey, allowed] of Object.entries(raw.workspaceCloudMcp)) {
      try {
        const cleanSlug = validateSlug(slugKey);
        if (typeof allowed === "boolean") {
          workspaceCloudMcp[cleanSlug] = allowed;
        }
      } catch {
        // Skip invalid slug entries silently on load
      }
    }
  }

  const activeModel =
    typeof raw.activeModel === "string" &&
    raw.activeModel.trim() &&
    raw.activeModel.trim().length <= 128 &&
    !/[\r\n\0]/.test(raw.activeModel)
      ? raw.activeModel.trim()
      : DEFAULT_ATLAS_CONFIG.activeModel;

  return {
    schemaVersion: 1,
    theme: ALLOWED_THEMES.has(raw.theme)
      ? raw.theme
      : DEFAULT_ATLAS_CONFIG.theme,
    density: ALLOWED_DENSITIES.has(raw.density)
      ? raw.density
      : DEFAULT_ATLAS_CONFIG.density,
    simplifiedSettings:
      typeof raw.simplifiedSettings === "boolean"
        ? raw.simplifiedSettings
        : DEFAULT_ATLAS_CONFIG.simplifiedSettings,
    showRawSettings:
      typeof raw.showRawSettings === "boolean"
        ? raw.showRawSettings
        : DEFAULT_ATLAS_CONFIG.showRawSettings,
    // Only a clear yes turns it on: missing or damaged means off.
    onlineAi: raw.onlineAi === true,
    internetSearch: raw.internetSearch === true,
    hardwareProfile: ALLOWED_PROFILES.has(raw.hardwareProfile)
      ? raw.hardwareProfile
      : DEFAULT_ATLAS_CONFIG.hardwareProfile,
    modelMode: ALLOWED_MODEL_MODES.has(raw.modelMode)
      ? raw.modelMode
      : DEFAULT_ATLAS_CONFIG.modelMode,
    activeModel,
    features,
    workspaceCloudMcp,
  };
}

function readAtlasConfig() {
  const configPath = getConfigPath();
  if (!fs.existsSync(configPath)) {
    return normalizeConfig({});
  }
  try {
    const raw = JSON.parse(fs.readFileSync(configPath, "utf8"));
    return normalizeConfig(raw);
  } catch (err) {
    console.error("[AtlasConfig] Failed to parse atlas.config.json:", err.message);
    return normalizeConfig({});
  }
}

function writeAtlasConfigAtomic(nextConfig) {
  const configPath = getConfigPath();
  const dir = path.dirname(configPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const normalized = normalizeConfig(nextConfig);
  const tmpPath = path.join(
    dir,
    `.atlas.config.${process.pid}.${Date.now()}.tmp`
  );
  const payload = JSON.stringify(normalized, null, 2) + "\n";
  replaceFile(configPath, payload, { part: tmpPath });
  return normalized;
}

async function probeMcpHealth() {
  try {
    const res = await fetch(`${getMcpUrl()}/health`, {
      method: "GET",
      signal: AbortSignal.timeout(1200),
    });
    if (!res.ok) return { online: false, status: res.status };
    const data = await res.json().catch(() => null);
    return {
      online: true,
      status: res.status,
      data,
      bridge: await probeMcpSearch(),
    };
  } catch {
    return { online: false, status: 0 };
  }
}

/**
 * Running is not enough: the bridge can run while Atlas refuses every search. So the bridge tries its sign-in.
 * It also says what decides: the switches per workspace, an API key that a person set, or both.
 */
async function probeMcpSearch() {
  try {
    const res = await fetch(`${getMcpUrl()}/status`, {
      signal: AbortSignal.timeout(6000),
    });
    // A bridge from before this check does not know the address.
    if (res.status === 404) return { search: "old_bridge" };
    return (await res.json()) || {};
  } catch {
    return {};
  }
}

async function getMergedAtlasConfig() {
  const cfg = readAtlasConfig();
  const [healthRes, wsRes, mcpHealth] = await Promise.all([
    sidecarJson("/health", { timeoutMs: 1800 }),
    sidecarJson("/icm/workspaces", { timeoutMs: 1800 }),
    probeMcpHealth(),
  ]);

  const mergedCloudMcp = { ...cfg.workspaceCloudMcp };
  const closing = new Set(unfinished);
  const sidecarWorkspaces = Array.isArray(wsRes.data?.workspaces)
    ? wsRes.data.workspaces
    : [];
  for (const ws of sidecarWorkspaces) {
    if (ws && typeof ws.workspace === "string") {
      const closedHere = cfg.workspaceCloudMcp[ws.workspace] === false;
      mergedCloudMcp[ws.workspace] =
        ws.cloud_mcp_allowed === true &&
        cfg.workspaceCloudMcp[ws.workspace] === true;
      if (closedHere && ws.cloud_mcp_allowed) closing.add(ws.workspace);
      else closing.delete(ws.workspace);
    }
  }
  if (closing.size) finishClosing();
  // A workspace that the file service does not know is not open.
  if (Array.isArray(wsRes.data?.workspaces))
    for (const slug of Object.keys(mergedCloudMcp))
      if (!sidecarWorkspaces.some((ws) => ws?.workspace === slug))
        mergedCloudMcp[slug] = false;

  return {
    ...cfg,
    workspaceCloudMcp: mergedCloudMcp,
    services: {
      sidecarOnline: healthRes.ok,
      sidecarUrl: getSidecarUrl(),
      sidecarVersion: healthRes.data?.version || null,
      parsers: healthRes.data?.parsers || null,
      mediaBinaries: healthRes.data?.media_binaries || null,
      mcpOnline: mcpHealth.online,
      mcpSearch: mcpHealth.online ? mcpHealth.bridge.search || "unknown" : null,
      mcpAccess: mcpHealth.bridge?.access || null,
      closingWorkspaces: [...closing],
      closedByUpdate: closedByUpdate() ?? [],
      mcpUrl: getMcpUrl(),
      ollamaUrl: getOllamaUrl(),
      telemetryDisabled: process.env.DISABLE_TELEMETRY === "true",
    },
  };
}

// Atlas and the file service both keep the switch "Outside apps can read". The file service can be away when a person
// closes a workspace. So a "no" is saved here first and counts at once, and is brought to the file service later.
// A "yes" is saved here only after the file service has it.

/** Closed here, but the file service did not confirm it yet. */
const unfinished = new Set();
const RETRY_MS = 5000;
let retry = null;
let trying = false;

// One change of the switches at a time, or a late "close" could undo a newer "open".
let lastChange = Promise.resolve();
function oneAtATime(change) {
  const result = lastChange.then(change);
  lastChange = result.catch(() => {});
  return result;
}

/** Opened by a person here. Only a saved yes counts: without it, or with unreadable settings, a workspace is closed. */
function isOpenHere(slug) {
  try {
    const { workspaceCloudMcp } = JSON.parse(
      fs.readFileSync(getConfigPath(), "utf8")
    );
    return workspaceCloudMcp?.[slug] === true;
  } catch {
    return false;
  }
}

/** @returns {Promise<string[]|null>} what is open here and in the file service, or null when that does not answer */
async function openToOtherApps() {
  const { ok, data } = await sidecarJson("/icm/workspaces", {
    timeoutMs: 4000,
  });
  if (!ok || !Array.isArray(data?.workspaces)) return null;
  return data.workspaces
    .filter((ws) => ws?.cloud_mcp_allowed === true && isOpenHere(ws.workspace))
    .map((ws) => ws.workspace);
}

/**
 * For every place that makes or deletes a workspace. The vault keeps the folder of a deleted workspace, so a new one
 * with the same name would take over its switch.
 */
const closeToOtherApps = (slug) =>
  oneAtATime(async () => {
    const wasOpen = isOpenHere(slug);
    saveSwitches({ [slug]: false });
    if (await closeInFileService()) return;
    if (wasOpen) unfinished.add(slug);
    // Not awaited: it waits for its turn, which comes after this change.
    finishClosing();
  });

// Before both sides had to say yes, a workspace could be open on one side only. The first start with the new rule turns
// those off and remembers their names in a file, so that Settings can say it once.
const updateFile = () =>
  path.join(
    process.env.ATLAS_CONFIG_PATH
      ? path.dirname(getConfigPath())
      : path.join(REPO_ROOT, ".local"),
    "atlas-closed-by-update.json"
  );

/** @returns {string[]|null} what the update turned off and nobody has seen yet, or null before the check */
function closedByUpdate() {
  try {
    const slugs = JSON.parse(fs.readFileSync(updateFile(), "utf8"));
    return Array.isArray(slugs) ? slugs : [];
  } catch (error) {
    return error.code === "ENOENT" ? null : [];
  }
}

function rememberClosedByUpdate(slugs) {
  fs.mkdirSync(path.dirname(updateFile()), { recursive: true });
  fs.writeFileSync(updateFile(), JSON.stringify(slugs), "utf8");
}

async function closeOneSided(workspaces) {
  if (closedByUpdate() !== null) return;
  try {
    // Throws when the settings cannot be read. Then nothing is open, and the damaged file stays as it is.
    if (fs.existsSync(getConfigPath()))
      JSON.parse(fs.readFileSync(getConfigPath(), "utf8"));
    const saved = readAtlasConfig().workspaceCloudMcp;
    const openThere = workspaces
      .filter((ws) => ws?.cloud_mcp_allowed)
      .map((ws) => ws.workspace);
    const slugs = [
      ...new Set([...Object.keys(saved), ...openThere]),
    ].filter((slug) => openThere.includes(slug) !== (saved[slug] === true));
    if (slugs.length)
      saveSwitches(Object.fromEntries(slugs.map((slug) => [slug, false])));
    const { Workspace } = require("../../models/workspace");
    const known = slugs.length
      ? await Workspace._findMany({
          where: { slug: { in: slugs } },
          select: { slug: true },
        })
      : [];
    rememberClosedByUpdate(known.map(({ slug }) => slug));
  } catch (error) {
    console.error("[Atlas] Switches not checked yet:", error.message);
  }
}

/** @returns {Promise<boolean>} whether the file service has every workspace closed that is closed here */
async function closeInFileService() {
  if (
    closedByUpdate() !== null &&
    !Object.values(readAtlasConfig().workspaceCloudMcp).includes(false)
  ) {
    unfinished.clear();
    return true;
  }
  const { ok, data } = await sidecarJson("/icm/workspaces", {
    timeoutMs: 4000,
  });
  if (!ok || !Array.isArray(data?.workspaces)) return false;
  await closeOneSided(data.workspaces);
  const saved = readAtlasConfig().workspaceCloudMcp;
  let done = true;
  for (const ws of data.workspaces) {
    if (saved[ws?.workspace] !== false || !ws.cloud_mcp_allowed) continue;
    const { synced } = await syncWorkspaceCloudMcpFlag(ws.workspace, false);
    done &&= synced;
  }
  if (done) unfinished.clear();
  return done;
}

/** Tries now, and again every few seconds until it worked. Runs at the start of Atlas and after a change that failed. */
async function finishClosing() {
  if (trying || retry) return;
  trying = true;
  const done = await oneAtATime(closeInFileService).catch(() => false);
  trying = false;
  if (done) return;
  retry = setTimeout(() => {
    retry = null;
    finishClosing();
  }, RETRY_MS);
  retry.unref();
}

async function syncWorkspaceCloudMcpFlag(slug, allowed) {
  const cleanSlug = validateSlug(slug);
  const boolVal = Boolean(allowed);

  // Attempt PUT first; if workspace does not yet exist in ICM vault, create it and update.
  let res = await sidecarJson(`/icm/workspaces/${encodeURIComponent(cleanSlug)}/context`, {
    method: "PUT",
    body: { cloud_mcp_allowed: boolVal },
    timeoutMs: 4000,
  });

  if (!res.ok && res.status === 404) {
    const created = await sidecarJson("/icm/workspaces", {
      method: "POST",
      body: {
        slug: cleanSlug,
        isolated_scope: true,
        cloud_mcp_allowed: boolVal,
      },
      timeoutMs: 4000,
    });
    if (created.ok && created.data?.cloud_mcp_allowed === boolVal) {
      return {
        workspace: cleanSlug,
        cloud_mcp_allowed: Boolean(created.data?.cloud_mcp_allowed),
        synced: true,
        created: true,
      };
    }
    res = created;
  }

  // An answer that does not confirm the change is no success.
  const synced = res.ok && res.data?.cloud_mcp_allowed === boolVal;
  return {
    workspace: cleanSlug,
    cloud_mcp_allowed: synced && boolVal,
    synced,
    error: synced
      ? null
      : res.error || "The file service did not confirm the change.",
  };
}

const updateAtlasConfigAndSync = (patch) =>
  oneAtATime(() => changeAtlasConfig(patch));

function saveSwitches(switches) {
  const now = readAtlasConfig();
  return writeAtlasConfigAtomic({
    ...now,
    workspaceCloudMcp: { ...now.workspaceCloudMcp, ...switches },
  });
}

async function changeAtlasConfig(patch = {}) {
  if (patch.closedByUpdateSeen === true) rememberClosedByUpdate([]);
  const current = readAtlasConfig();
  const next = {
    ...current,
    ...(patch.theme !== undefined ? { theme: patch.theme } : {}),
    ...(patch.density !== undefined ? { density: patch.density } : {}),
    ...(typeof patch.simplifiedSettings === "boolean"
      ? { simplifiedSettings: patch.simplifiedSettings }
      : {}),
    ...(typeof patch.showRawSettings === "boolean"
      ? { showRawSettings: patch.showRawSettings }
      : {}),
    ...(typeof patch.onlineAi === "boolean"
      ? { onlineAi: patch.onlineAi }
      : {}),
    ...(typeof patch.internetSearch === "boolean"
      ? { internetSearch: patch.internetSearch }
      : {}),
    ...(patch.hardwareProfile !== undefined
      ? { hardwareProfile: patch.hardwareProfile }
      : {}),
    ...(patch.modelMode !== undefined
      ? { modelMode: patch.modelMode }
      : {}),
    ...(patch.activeModel !== undefined
      ? { activeModel: patch.activeModel }
      : {}),
    features: {
      ...current.features,
      ...(patch.features && typeof patch.features === "object"
        ? patch.features
        : {}),
    },
    workspaceCloudMcp: {
      ...current.workspaceCloudMcp,
    },
  };

  // Support both { workspaceCloudMcp: { slug: bool } } and { workspaces: { slug: { cloud_mcp_allowed: bool } } }
  const cloudUpdates = {};
  if (patch.workspaceCloudMcp && typeof patch.workspaceCloudMcp === "object") {
    for (const [slug, val] of Object.entries(patch.workspaceCloudMcp)) {
      if (typeof val === "boolean") cloudUpdates[validateSlug(slug)] = val;
    }
  }
  if (patch.workspaces && typeof patch.workspaces === "object") {
    for (const [slug, info] of Object.entries(patch.workspaces)) {
      if (info && typeof info.cloud_mcp_allowed === "boolean")
        cloudUpdates[validateSlug(slug)] = info.cloud_mcp_allowed;
    }
  }
  for (const [slug, allowed] of Object.entries(cloudUpdates))
    if (!allowed) next.workspaceCloudMcp[slug] = false;
  writeAtlasConfigAtomic(next);

  const syncResults = [];
  for (const [slug, allowed] of Object.entries(cloudUpdates)) {
    const result = await syncWorkspaceCloudMcpFlag(slug, allowed);
    syncResults.push({ ...result, wanted: allowed });
    if (result.synced) {
      unfinished.delete(slug);
      if (allowed) saveSwitches({ [slug]: true });
      continue;
    }
    // The file service can have taken an "open" without a proper answer. It was not open before, so it stays closed.
    if (allowed && current.workspaceCloudMcp[slug] !== true)
      saveSwitches({ [slug]: false });
    if (!isOpenHere(slug)) unfinished.add(slug);
  }
  // Not awaited: it waits for its turn, which comes after this change.
  if (unfinished.size) finishClosing();

  return { config: await getMergedAtlasConfig(), syncResults };
}

function confineWithin(rootDir, targetPath) {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  if (resolvedRoot !== resolvedTarget && !isWithin(resolvedRoot, resolvedTarget)) {
    throw new Error("Path escapes permitted directory confinement.");
  }
  return resolvedTarget;
}

module.exports = {
  REPO_ROOT,
  DEFAULT_ATLAS_CONFIG,
  ALLOWED_PROFILES,
  ALLOWED_MODEL_MODES,
  assertLoopbackUrl,
  getSidecarUrl,
  getOllamaUrl,
  getMcpUrl,
  getConfigPath,
  getVaultRoot,
  getBackupDir,
  getAnythingLlmDbPath,
  validateSlug,
  validateSafeFilename,
  validateBackupZipName,
  sidecarFetch,
  sidecarJson,
  readAtlasConfig,
  writeAtlasConfigAtomic,
  getMergedAtlasConfig,
  updateAtlasConfigAndSync,
  syncWorkspaceCloudMcpFlag,
  isOpenHere,
  openToOtherApps,
  closeToOtherApps,
  finishClosing,
  confineWithin,
};
