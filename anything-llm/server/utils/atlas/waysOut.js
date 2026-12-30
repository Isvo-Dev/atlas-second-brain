/**
 * Tools that a person has to set up first, and that then send text to another
 * computer: tool servers (MCP), mail and calendar, databases and added skills.
 * The model fills in their values, so each use shows them and asks.
 *
 * Flows, made pictures and pictures in files ask at their own place, because
 * only there it is known what goes out. The web has its own rule in webAccess.js.
 */
const { NOBODY, askBeforeSending } = require("./webAccess");
const { LOCAL, isOnline, isThisComputer } = require("./onlineAi");

const ACCOUNTS = [
  ["gmail-", "Gmail account"],
  ["outlook-", "Outlook account"],
  ["gcal-", "Google Calendar"],
];
/** These show what they send in a question of their own, such as a whole mail. */
const ASK_THEMSELVES = new Set([
  "gmail-create-draft",
  "gmail-create-draft-reply",
  "gmail-delete-draft",
  "gmail-mark-read",
  "gmail-mark-unread",
  "gmail-move-to-archive",
  "gmail-move-to-inbox",
  "gmail-move-to-trash",
  "gmail-reply-to-thread",
  "gmail-send-draft",
  "gmail-send-email",
  "gmail-update-draft",
  "outlook-create-draft",
  "outlook-delete-draft",
  "outlook-send-draft",
  "outlook-send-email",
  "outlook-update-draft",
  "gcal-create-event",
  "gcal-quick-add",
  "gcal-set-my-status",
  "gcal-update-event",
]);
/** To name who gets the mail, these look it up in the account before their question. */
const LOOK_UP_FIRST = {
  "gmail-create-draft-reply": "threadId",
  "gmail-reply-to-thread": "threadId",
  "gmail-send-draft": "draftId",
  "outlook-create-draft": "replyToMessageId",
  "outlook-send-draft": "draftId",
  "outlook-send-email": "replyToMessageId",
};
const DATABASE_TOOLS = new Set([
  "sql-list-tables",
  "sql-get-table-schema",
  "sql-query",
]);

const accountOf = (name) =>
  ACCOUNTS.find(([start]) => String(name).startsWith(start))?.[1] ?? null;

/** Mail and calendar ask each time, also when the skill is always allowed. */
const asksEveryTime = (skillName) => accountOf(skillName) !== null;

/** All values, with signs that a person cannot see written out. */
function shown(args) {
  const lines = Object.entries(args ?? {}).map(
    ([name, value]) =>
      `${name}: ${typeof value === "string" ? value : JSON.stringify(value)}`
  );
  return lines
    .join("\n")
    .replace(
      /(?<=[\p{Extended_Pictographic}0-9#*])\uFE0F|(?<=\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]?)\u200D(?=\p{Extended_Pictographic})|\r(?=\n)|([^\P{C}\n]|[\p{Zl}\p{Zp}\u2800]|\p{Default_Ignorable_Code_Point})/gu,
      (sign, hidden) =>
        hidden ? `\\u{${sign.codePointAt(0).toString(16)}}` : sign
    );
}

/** The computer of a database, or null when it cannot be read for certain. */
function databaseHost(connectionString) {
  try {
    const url = new URL(connectionString);
    // Some drivers take another computer from behind the question mark, or
    // read a "#" or a "%" in another way.
    return url.hash || /host|server|socket|%/i.test(url.search)
      ? null
      : url.hostname;
  } catch {
    return null;
  }
}

async function databasePlace(id) {
  const {
    listSQLConnections,
  } = require("../agents/aibitat/plugins/sql-agent/SQLConnectors");
  const found = (await listSQLConnections()).find(
    ({ database_id }) => database_id === id
  );
  if (!found) return null; // the tool itself says that there is none
  const host = databaseHost(found.connectionString);
  if (host && isThisComputer(host)) return null;
  return `your database "${id}"${host ? ` on ${host}` : ""}`;
}

/** Who gets the values of this tool, or null when they stay on this computer. */
async function receiverOf(name, fn, args) {
  if (fn.isMCPTool)
    return `the tool server "${fn.server}", a program that can send them on`;
  if (fn.isAddedSkill)
    return `the added skill "${name}", a program that can send them on`;
  if (DATABASE_TOOLS.has(name)) return await databasePlace(args?.database_id);
  const account = accountOf(name);
  return account && `your ${account}`;
}

/**
 * Called before every tool of an agent.
 * @returns {Promise<string|null>} null when the tool may run, else what the model is told
 */
async function askBeforeTool(aibitat, name, fn, args) {
  if (ASK_THEMSELVES.has(name) && !fn.isMCPTool && !fn.isAddedSkill) {
    if (typeof aibitat.requestToolApproval !== "function") return NOBODY;
    const id = LOOK_UP_FIRST[name];
    if (!args?.[id]) return null;
    const receiver = `your ${accountOf(name)}`;
    return await askBeforeSending(aibitat, {
      skillName: name,
      description: `Atlas wants to look up a mail in ${receiver}, to show you who would get the new one. Only this would go there:`,
      payload: { receiver, words: shown({ [id]: args[id] }) },
    });
  }
  const receiver = await receiverOf(name, fn, args);
  if (!receiver) return null;
  return await askBeforeSending(aibitat, {
    skillName: name,
    description: `Atlas wants to use "${name}". These values would go to ${receiver}:`,
    payload: {
      receiver,
      words: shown({ ...args, ...fn.sentAlong }) || "No values",
    },
  });
}

/**
 * The service that makes pictures, or null when it runs on this computer.
 * @returns {string|null}
 */
function pictureService(env = process.env) {
  const provider = env.IMAGE_GEN_PROVIDER;
  const model = env.IMAGE_GEN_MODEL_PREF ?? null;
  if (!isOnline("pictures", { provider, model }, env)) return null;
  const address = env[LOCAL.pictures[provider]];
  return address ? `${provider} (${address})` : provider;
}

module.exports = { askBeforeTool, asksEveryTime, pictureService, shown };
