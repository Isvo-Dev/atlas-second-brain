const { v4: uuidv4 } = require("uuid");
const { WorkspaceChats } = require("../../models/workspaceChats");
const { resetMemory } = require("./commands/reset");
const { generateImage } = require("./commands/img");
const { convertToPromptHistory } = require("../helpers/chat/responses");
const { SlashCommandPresets } = require("../../models/slashCommandsPresets");
const { SystemPromptVariables } = require("../../models/systemPromptVariables");
const { READY_SKILLS } = require("../atlas/skills");
const { withinScope, withoutPictures } = require("../atlas/generalScope");
const { assertTalkMayGo } = require("../atlas/earlierTalk");

const VALID_COMMANDS = {
  "/reset": resetMemory,
  "/img": generateImage,
};

/**
 * Checks if a command exactly matches a built-in system command (eg: /reset)
 * so a preset cannot shadow it. Commands that merely extend a built-in name
 * (eg: /reset-all) are valid user-defined presets.
 * @param {string} command - the formatted command to check (eg: /reset)
 * @returns {boolean}
 */
function isReservedCommand(command = "") {
  return Object.keys(VALID_COMMANDS).includes(String(command).toLowerCase());
}

async function grepCommand(message, user = null) {
  const userPresets = await SlashCommandPresets.getUserPresets(user?.id);
  const availableCommands = Object.keys(VALID_COMMANDS);

  // Check if the message starts with any built-in command. Like the preset
  // matching below, require the command to not be part of a longer command
  // (e.g. don't match /reset in /reset-all) so preset commands that extend a
  // built-in name are not hijacked.
  for (let i = 0; i < availableCommands.length; i++) {
    const cmd = availableCommands[i];
    const re = new RegExp(`^(${cmd})(?![a-z0-9_-])`, "i");
    if (re.test(message)) {
      return cmd;
    }
  }

  // The ready-made skills go first, so text inside a user's own prompt is never
  // expanded. A user's own command with the same name wins.
  const readySkills = READY_SKILLS.filter(
    ({ command }) =>
      command && !userPresets.some((preset) => preset.command === command)
  );
  return expandPresetCommands(
    expandPresetCommands(message, readySkills),
    userPresets
  );
}

/**
 * @description This function will do recursive replacement of all slash commands with their corresponding prompts.
 * @notice This function is used for API calls and is not user-scoped. THIS FUNCTION DOES NOT SUPPORT PRESET COMMANDS.
 * @returns {Promise<string>}
 */
async function grepAllSlashCommands(message) {
  return expandPresetCommands(message, await SlashCommandPresets.where({}));
}

/**
 * Replaces only the given user's preset commands with their prompts. Built-in
 * commands like /reset are left as typed.
 * @param {string} message
 * @param {import("@prisma/client").users|null} user - null in single-user mode
 * @returns {Promise<string>}
 */
async function grepUserSlashCommands(message, user = null) {
  return expandPresetCommands(
    message,
    await SlashCommandPresets.getUserPresets(user?.id)
  );
}

/**
 * Replaces every preset command in the message with its prompt. Allows
 * multiple commands in one message.
 * @param {string} message
 * @param {{command: string, prompt: string}[]} presets
 * @returns {string}
 */
function expandPresetCommands(message, presets = []) {
  let updatedMessage = message;
  for (const preset of presets) {
    // Match the command when it starts the message or follows a space (`lead`),
    // and is not part of a longer command (e.g. don't match /weather in /weatherman).
    // `lead` is captured so we can keep the space when swapping in the prompt.
    const regex = new RegExp(`(^|\\s)(${preset.command})(?![a-z0-9_-])`, "g");
    updatedMessage = updatedMessage.replace(
      regex,
      (_match, lead) => `${lead}${preset.prompt}`
    );
  }

  return updatedMessage;
}

async function recentChatHistory({
  user = null,
  workspace,
  thread = null,
  messageLimit = 20,
  apiSessionId = null,
  scope = [],
  scopeRequest = null,
}) {
  // A session of the API is no chat that a person sees, so nobody can say yes in it.
  if (!apiSessionId) await assertTalkMayGo({ workspace, thread, user });
  const saved = (
    await WorkspaceChats.where(
      {
        workspaceId: workspace.id,
        user_id: user?.id || null,
        thread_id: thread?.id || null,
        api_session_id: apiSessionId || null,
        include: true,
      },
      messageLimit,
      { id: "desc" }
    )
  ).reverse();
  // Answers of the general chat stay out when they used a workspace that is
  // not in the scope of this question, or a picture that may not go to this model.
  const rawHistory = await withoutPictures(withinScope(saved, scope), {
    workspace,
    request: scopeRequest,
  });
  return { rawHistory, chatHistory: convertToPromptHistory(rawHistory) };
}

/**
 * @typedef {Object} ChatPromptOptions
 * @property {string} [prompt] - The current user message. Used to rerank injected memories.
 * @property {object[]} [rawHistory] - Recent chat history rows. Used to rerank injected memories.
 * @property {boolean} [skipMemories] - When true, no stored memories are looked up or injected.
 * Set this for unauthenticated contexts (eg: embeds) where there is no real user identity.
 */

/**
 * Returns the base prompt for the chat with memories appended (when enabled).
 * Also does variable substitution on the prompt if there are any defined variables.
 * @param {Object|null} workspace - the workspace object
 * @param {Object|null} user - the user object
 * @param {ChatPromptOptions} [opts]
 * @returns {Promise<string>}
 */
async function chatPrompt(workspace, user = null, opts = {}) {
  const { SystemSettings } = require("../../models/systemSettings");
  const { promptWithMemories } = require("../memories");
  const basePrompt =
    workspace?.openAiPrompt ?? SystemSettings.saneDefaultSystemPrompt;
  const systemPrompt = await SystemPromptVariables.expandSystemPromptVariables(
    basePrompt,
    user?.id,
    workspace?.id
  );

  // Memories are scoped per-user, but in single-user mode they are stored with a
  // null userId. Never inject them into anonymous/unauthenticated contexts.
  if (opts.skipMemories === true) return systemPrompt;

  return promptWithMemories({
    systemPrompt,
    userId: user?.id ?? null,
    workspaceId: workspace?.id,
    prompt: opts.prompt ?? "",
    rawHistory: opts.rawHistory ?? [],
  });
}

// We use this util function to deduplicate sources from similarity searching
// if the document is already pinned.
// Eg: You pin a csv, if we RAG + full-text that you will get the same data
// points both in the full-text and possibly from RAG - result in bad results
// even if the LLM was not even going to hallucinate.
function sourceIdentifier(sourceDocument) {
  const { title, published, url } = sourceDocument ?? {};
  if (!title || !published) return uuidv4();
  // Same-name uploads can share a timestamp but have distinct stored URLs.
  if (typeof url === "string" && url)
    return JSON.stringify([title, published, url]);
  return `title:${title}-timestamp:${published}`;
}

module.exports = {
  sourceIdentifier,
  recentChatHistory,
  chatPrompt,
  grepCommand,
  grepAllSlashCommands,
  grepUserSlashCommands,
  isReservedCommand,
  VALID_COMMANDS,
};
