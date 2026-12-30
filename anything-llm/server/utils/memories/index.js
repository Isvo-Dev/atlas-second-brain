/**
 * Memory Injection
 *
 * Used by chat handlers (streaming, sync, API) to enrich the system prompt with
 * the user's stored memories so the model has the user's context at every turn.
 *
 * Exports `promptWithMemories(opts)`. Given a base system prompt, it looks up
 * the memories of this workspace, reranks the workspace set against
 * the current prompt + recent history (only when there are more than
 * Memory.MAX_INJECTED_WORKSPACE_LIMIT to choose from), formats the selected memories as
 * a markdown section, and appends it to the system prompt. Returns the
 * original prompt unchanged when memories are disabled or the user has none.
 */
const { Memory } = require("../../models/memory");
const { SystemSettings } = require("../../models/systemSettings");
const { fromWorkspace } = require("./scope");

/**
 * Fetches and formats relevant memories for injection into the system prompt.
 * Returns the top 5 memories of this workspace (reranked if >5 exist). Global memories are never sent, see ./scope.js.
 * @param {number|null} userId
 * @param {number} workspaceId
 * @param {string} prompt - The current user message
 * @param {object[]} rawHistory - Recent chat history objects with .prompt field
 * @returns {Promise<string>} Formatted memory section or empty string
 */
async function getMemoriesForPrompt(userId, workspaceId, prompt, rawHistory) {
  try {
    const enabled = await SystemSettings.memoriesEnabled();
    if (!enabled) return "";

    const workspaceMemories = fromWorkspace(
      await Memory.forUserWorkspace(userId ?? null, workspaceId),
      workspaceId
    );
    if (workspaceMemories.length === 0) return "";

    let selectedWorkspace = workspaceMemories;
    if (workspaceMemories.length > Memory.MAX_INJECTED_WORKSPACE_LIMIT) {
      const hasContext = prompt?.trim() || rawHistory?.length > 0;
      selectedWorkspace = hasContext
        ? await rerankMemories(workspaceMemories, prompt, rawHistory)
        : workspaceMemories.slice(0, Memory.MAX_INJECTED_WORKSPACE_LIMIT);
    }

    Memory.updateLastUsed(selectedWorkspace.map((m) => m.id));

    return formatMemories(selectedWorkspace);
  } catch (error) {
    console.error("[Memory Injection] Error:", error.message);
    return "";
  }
}

/**
 * Reranks workspace memories against the current prompt + recent history.
 * Falls back to most recently created memories if reranker fails.
 * @param {object[]} memories
 * @param {string} prompt
 * @param {object[]} rawHistory
 * @returns {Promise<object[]>}
 */
async function rerankMemories(memories, prompt, rawHistory) {
  try {
    const {
      NativeEmbeddingReranker,
    } = require("../EmbeddingRerankers/native/index.js");
    const reranker = new NativeEmbeddingReranker();

    const recentMessages = (rawHistory || [])
      .slice(-3)
      .map((m) => m.prompt)
      .filter(Boolean)
      .join(" ");
    const query = `${prompt} ${recentMessages}`.trim();
    const documents = memories.map((m) => ({ text: m.content }));

    const reranked = await reranker.rerank(query, documents, {
      topK: Memory.MAX_INJECTED_WORKSPACE_LIMIT,
    });

    return reranked.map((r) => memories[r.rerank_corpus_id]);
  } catch (error) {
    console.error(
      "[Memory Injection] Reranker failed, falling back to recent:",
      error.message
    );
    return memories.slice(0, Memory.MAX_INJECTED_WORKSPACE_LIMIT);
  }
}

/**
 * Formats memories into a prompt section string.
 * @param {object[]} memories
 * @returns {string}
 */
function formatMemories(memories) {
  const lines = memories.map((m) => `- ${m.content}`);
  if (lines.length === 0) return "";
  return `## Things I Remember About You\n${lines.join("\n")}`;
}

/**
 * Appends any relevant memories onto a base system prompt.
 * @param {Object} opts
 * @param {string} opts.systemPrompt - The base system prompt
 * @param {number|null} opts.userId
 * @param {number} opts.workspaceId
 * @param {string} [opts.prompt] - Current user message (used for reranking)
 * @param {object[]} [opts.rawHistory] - Recent chat history (used for reranking)
 * @returns {Promise<string>} The system prompt with memories appended (if any)
 */
async function promptWithMemories({
  systemPrompt,
  userId,
  workspaceId,
  prompt = "",
  rawHistory = [],
}) {
  const memoriesContext = await getMemoriesForPrompt(
    userId,
    workspaceId,
    prompt,
    rawHistory
  );
  return memoriesContext
    ? `${systemPrompt}\n\n${memoriesContext}`
    : systemPrompt;
}

module.exports = { promptWithMemories };
