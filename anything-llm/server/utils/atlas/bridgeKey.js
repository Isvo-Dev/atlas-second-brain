const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { REPO_ROOT, isOpenHere, sidecarJson } = require("./config");

// The bridge for other apps (atlas-layer/05-mcp-bridge) is a program of its own and signs in to the developer API.
// Nobody gave it a key, so every search was refused. Atlas now writes a key to a file on this computer and the bridge
// reads it. This key is not a normal API key: it can only search, and only in a workspace that is open to other apps
// (Settings, Privacy and backup). To make a new one, delete the file and start Atlas again.
const SEARCH = "POST /v1/workspace/:slug/vector-search";
const CHECKS = ["GET /v1/auth", "GET /v1/auth/open-workspaces"];

const keyFile = () =>
  process.env.ATLAS_BRIDGE_KEY_FILE ||
  path.join(REPO_ROOT, ".local", "atlas-bridge.key");

function readKey() {
  try {
    const key = fs.readFileSync(keyFile(), "utf8").trim();
    return key.length >= 40 ? key : null;
  } catch {
    return null;
  }
}

/** Makes the key when there is none. Without it Atlas still works, only the search from other apps does not. */
function ensureBridgeKey() {
  if (readKey()) return;
  try {
    fs.mkdirSync(path.dirname(keyFile()), { recursive: true });
    const key = `atlas-bridge-${crypto.randomBytes(32).toString("base64url")}`;
    fs.writeFileSync(keyFile(), key, { encoding: "utf8", mode: 0o600 });
  } catch (error) {
    console.error("[Atlas] No search key for other apps:", error.message);
  }
}

const digest = (text) => crypto.createHash("sha256").update(text).digest();

function isBridgeKey(secret) {
  const key = readKey();
  return !!key && crypto.timingSafeEqual(digest(secret), digest(key));
}

const deny = (status, code, error) => ({ status, body: { code, error } });

/**
 * What the bridge may do with its key. Asked for every request, so closing a workspace works at once.
 * @returns {Promise<{status: number, body: object}|null>} why the request is refused, or null
 */
async function authorizeBridge(request, response) {
  // For code further on: a key that opens nothing by itself.
  response.locals.apiKey = { scope: "[]", scopeConfig: '{"workspaceIds":[]}' };
  const route = `${request.method} ${request.route?.path}`;
  response.locals.isBridgeKey = true;
  if (CHECKS.includes(route)) return null;
  if (route !== SEARCH)
    return deny(
      403,
      "SEARCH_ONLY",
      "Other apps can only search with the key that Atlas made. For more, make an API key in Settings and start the bridge with it."
    );

  // The same answer for a closed workspace and for one that does not exist.
  const closed = deny(
    403,
    "WORKSPACE_NOT_OPEN",
    "This workspace is not open to other apps. You can open it in Settings, Privacy and backup."
  );
  const { Workspace } = require("../../models/workspace");
  const slug = String(request.params.slug);
  const workspace = await Workspace.get({ slug });
  if (!workspace) return closed;
  const { ok, data } = await sidecarJson(
    `/icm/workspaces/${encodeURIComponent(workspace.slug)}/context`,
    { timeoutMs: 4000 }
  );
  if (
    !ok ||
    data?.workspace !== workspace.slug ||
    data.cloud_mcp_allowed !== true ||
    // Last, because a person can close it while the file service answers. What is closed here counts at once.
    !isOpenHere(workspace.slug)
  )
    return closed;

  response.locals.workspace = workspace;
  return null;
}

module.exports = { authorizeBridge, ensureBridgeKey, isBridgeKey };
