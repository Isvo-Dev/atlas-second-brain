import { safeJsonParse } from "@/utils/request";

export const FULL_ACCESS = "full";

/**
 * The server lists the scopes a key can hold. A scope with no translation
 * yet is shown by its id.
 * @param {Function} t - i18next translate function
 * @param {string} scope
 * @returns {string}
 */
export const scopeLabel = (t, scope) =>
  t(`api.scopes.${scope}`, { defaultValue: scope });

/**
 * @param {Function} t - i18next translate function
 * @param {string} scope
 * @returns {string}
 */
export const scopeHint = (t, scope) =>
  t(`api.modal.scope.helper.${scope}`, { defaultValue: "" });

// TODO: have the key list endpoints return each key's parsed scopes and
// workspace ids, as GET /v1/auth does, so this parsing can be removed.
/**
 * Stored scopes the server no longer offers grant nothing, so they are left out.
 * @param {{scope: string|null, scopeConfig: string|null}} apiKey
 * @param {{id: string}[]} available - Scopes the server offers
 * @returns {{scopes: string[], workspaceIds: number[]|null}} `workspaceIds` is null when the key can access every workspace
 */
export function parseKeyScopes(apiKey, available) {
  if (apiKey.scope === null || apiKey.scope === undefined)
    return { scopes: [FULL_ACCESS], workspaceIds: null };

  const scopes = safeJsonParse(apiKey.scope, []);
  return {
    scopes: Array.isArray(scopes)
      ? scopes.filter((scope) => available.some(({ id }) => id === scope))
      : [],
    workspaceIds: parseWorkspaceIds(apiKey.scopeConfig),
  };
}

/**
 * Whether a key reaches every workspace. A key that can sign in as any user
 * does, also when it has a workspace list. MCP servers belong to no workspace.
 * @param {{scopes: string[], workspaceIds: number[]|null}} parsed - From parseKeyScopes
 * @returns {boolean}
 */
export function opensEveryWorkspace({ scopes, workspaceIds }) {
  if (scopes.includes(FULL_ACCESS) || scopes.includes("sso")) return true;
  return workspaceIds === null && scopes.some((scope) => scope !== "mcp");
}

function parseWorkspaceIds(scopeConfig) {
  if (scopeConfig === null || scopeConfig === undefined) return null;
  const ids = safeJsonParse(scopeConfig, {})?.workspaceIds;
  return Array.isArray(ids) ? ids : [];
}
