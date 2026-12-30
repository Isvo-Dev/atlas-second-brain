const { workspacePolicy } = require("./workspacePolicy");

/**
 * The agent may use the web only in a workspace where a person allowed it, and
 * asks before each request. The model writes the search words and the
 * addresses, so both can carry text from the chat or from the sources.
 */
const WEB_SKILLS = ["web-browsing", "web-scraping"];
/** Where a person finds the switch. Normal chats have no workspace settings. */
const isNormalChat = (workspace) => workspace?.slug === "general-chat";
const where = (workspace) =>
  isNormalChat(workspace)
    ? 'Settings, under "Privacy and backup"'
    : "the settings of the workspace, under Skills";
const NOBODY =
  "Nothing was sent. Atlas sends something out only after a person says yes, and nobody can answer here.";
const UNKNOWN =
  "Nothing was sent, because Atlas could not read the settings of this workspace.";
const NO =
  "The person said no, so nothing was sent. Do not try again. Answer without it.";
const NO_ANSWER = "Nobody answered, so this was not sent. Do not try again.";

/** Why the web may not be used in this workspace, or null when it may. */
function whyWebIsOff(workspace) {
  if (!workspace?.id) return NOBODY; // a job that belongs to no workspace
  try {
    return workspacePolicy(workspace).webSearch
      ? null
      : `Using the web is off in ${isNormalChat(workspace) ? "normal chats" : "this workspace"}, so nothing was sent. The person can allow it in ${where(workspace)}.`;
  } catch (error) {
    console.error(`[Atlas] ${error.message}`);
    return UNKNOWN;
  }
}

/**
 * The skills without those of the web, where the web is off. The model then does
 * not lose a turn on them. `note` tells it what to say when somebody asks.
 * @param {string[]} skills
 * @returns {{skills: string[], note: string}}
 */
function skillsWithWeb(skills, workspace) {
  if (!whyWebIsOff(workspace)) return { skills, note: "" };
  const kept = skills.filter((skill) => !WEB_SKILLS.includes(skill));
  return {
    skills: kept,
    note:
      kept.length < skills.length
        ? `\n\nYou cannot search the web or read web pages here. Only if the user asks for that, say that a person can allow it in ${where(workspace)}.`
        : "",
  };
}

/** The web skills that are switched off for all workspaces. Then a workspace that allows the web still has none. */
async function webSkillsOff() {
  const { SystemSettings } = require("../../models/systemSettings");
  const saved = await SystemSettings.getValueOrFallback(
    { label: "disabled_agent_skills" },
    "[]"
  );
  try {
    return WEB_SKILLS.filter((skill) => JSON.parse(saved).includes(skill));
  } catch {
    return []; // the agent reads a damaged list as empty too
  }
}

/** Words on one line, without signs that a person cannot see. */
function visibleWords(text) {
  return String(text ?? "")
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\p{C}/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The full address of a web page, or null. */
function webAddress(text) {
  const address = visibleWords(text);
  try {
    const url = new URL(
      /^[a-z][a-z\d+.-]*:/i.test(address) ? address : `https://${address}`
    );
    return ["http:", "https:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

// One question at a time for each chat: the page can only answer the last one.
const queues = new WeakMap();
function inTurn(key, work) {
  const mine = (queues.get(key) ?? Promise.resolve()).then(work);
  queues.set(
    key,
    mine.catch(() => {})
  );
  return mine;
}

/**
 * Shows the person what is going to be sent, and to whom, and waits for a yes.
 * Neither "Always allow" nor an automatic approval counts here.
 * @param {object} aibitat - the running agent
 * @param {{skillName: string, description: string, payload: object}} question
 * @returns {Promise<string|null>} null when the person said yes, else what the model is told
 */
async function askBeforeSending(aibitat, question) {
  const ask = aibitat?.requestToolApproval;
  if (typeof ask !== "function") return NOBODY;
  return inTurn(ask, async () => {
    // Stopped while other questions were open.
    if (aibitat._aborted) return NO_ANSWER;
    const answer = await ask({ ...question, everyTime: true });
    if (answer?.nobody) return NOBODY;
    if (answer?.approved !== true) return answer?.rejected ? NO : NO_ANSWER;
    return null;
  });
}

/** Call this right before each request to the web. The workspace has to allow it too. */
async function askForWeb(aibitat, question) {
  const workspace = aibitat.handlerProps?.invocation?.workspace;
  return (
    whyWebIsOff(workspace) ??
    (await askBeforeSending(aibitat, question)) ??
    // It can have been switched off while the question was open.
    whyWebIsOff(workspace)
  );
}

module.exports = {
  NOBODY,
  askBeforeSending,
  askForWeb,
  skillsWithWeb,
  visibleWords,
  webAddress,
  webSkillsOff,
  whyWebIsOff,
};
