/**
 * AnythingLLM drops the workspace list of a key that has no named permissions or "full", and makes a key for every
 * workspace without saying so. Atlas refuses the request instead. Existing keys are not looked at or changed.
 * The rule is here and not in models/apiKeys.js, because git ignores every models/ folder.
 */
const LIMIT_NEEDS_PERMISSIONS =
  "A key can only be limited to workspaces when you also choose its permissions.";

/**
 * @param {{scopes?: string[]|null, workspaceIds?: number[]|null}} request - the body of a request to make or change a key
 * @returns {string|null} why the request must be refused, or null
 */
function refusedLimit({ scopes = null, workspaceIds = null } = {}) {
  if (workspaceIds === null) return null;
  const fullAccess =
    scopes === null || (Array.isArray(scopes) && scopes.includes("full"));
  return fullAccess ? LIMIT_NEEDS_PERMISSIONS : null;
}

module.exports = { LIMIT_NEEDS_PERMISSIONS, refusedLimit };
