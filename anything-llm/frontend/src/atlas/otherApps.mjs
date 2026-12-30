/** Why a search from another app would find nothing, as the bridge reports it (search_state in mcp_server.py). */
const PROBLEMS = {
  old_bridge:
    "This part of Atlas is still an older version. Stop Atlas and start it again.",
  no_key:
    "Atlas has not made the search key for this computer yet. Stop Atlas and start it again.",
  refused:
    "Atlas refuses the key of this part. Stop Atlas and start it again. If you set an API key for it yourself, check that key.",
  atlas_unreachable:
    "This part does not get an answer from Atlas. Stop Atlas and start it again.",
  files_unreachable:
    "The local file service is not running. Stop Atlas and start it again.",
  unknown:
    "Atlas could not check whether searches work. Reload the page to try again.",
};

/**
 * The state of the card "Other AI apps".
 * @param {object|null} services - from the server, null when it did not answer
 * @param {{slug: string, name: string}[]} workspaces
 * @param {Record<string, boolean>} open - workspaces that outside apps can read
 * @returns {{badge: string, tone: string, problem: string|null, scope: string|null, keyDecides: boolean}}
 */
export function otherAppsState(services, workspaces = [], open = {}) {
  const names = workspaces
    .filter(({ slug }) => open?.[slug] === true)
    .map(({ name }) => name);
  const access = services?.mcpAccess;
  const keyDecides = access === "key";
  const bySwitch = names.length
    ? `Open to other apps: ${names.join(", ")}.`
    : "No workspace is open to other apps, so they find nothing.";
  const scope =
    {
      switches: bySwitch,
      key: "An API key was set for this part. That key decides which workspaces other apps can search and ask. The switches under Privacy and backup do not limit it.",
      both: `${bySwitch} An API key was also set for this part. Other apps reach only what that key opens too.`,
    }[access] ?? null;
  const state = (badge, tone, problem = null) => ({
    badge,
    tone,
    problem,
    scope,
    keyDecides,
  });
  if (!services) return state("Unknown", "");
  if (!services.mcpOnline)
    return state(
      "Not running",
      "is-amber",
      "Other apps cannot search Atlas now, because this part is not running. Stop Atlas and start it again."
    );
  if (services.mcpSearch !== "ok")
    return state(
      Object.hasOwn(PROBLEMS, services.mcpSearch ?? "") &&
        services.mcpSearch !== "unknown"
        ? "Search does not work"
        : "Unknown",
      "is-amber",
      Object.hasOwn(PROBLEMS, services.mcpSearch ?? "")
        ? PROBLEMS[services.mcpSearch]
        : PROBLEMS.unknown
    );
  // Without knowing what decides, the card must not promise anything.
  if (!scope) return state("Unknown", "is-amber", PROBLEMS.unknown);
  return keyDecides || names.length
    ? state("Search works", "is-emerald")
    : state("No workspace open", "is-amber");
}

/**
 * What to say while a closing has not reached the file service.
 * @param {string[]} names
 * @param {string|null} access - what decides, as in otherAppsState
 */
export function closingText(names, access) {
  const now =
    {
      switches: "Other apps already get nothing from there.",
      both: "Other apps already get nothing from there, also with an API key that you set.",
      key: "An API key was set for the part that other apps use, and that key still opens it.",
    }[access] ?? "Atlas could not check what other apps can reach now.";
  return `Not finished closing: ${names.join(", ")}. The local file service did not confirm it yet. ${now} Atlas keeps trying.`;
}

/** What to say once, after the update in which a workspace has to be open in two parts of Atlas. */
export function closedByUpdateText(names) {
  return names.length
    ? `Atlas was updated and turned these off for outside apps: ${names.join(", ")}. Only one of the two parts of Atlas that check this had them on. Turn on below what outside apps may read.`
    : null;
}
