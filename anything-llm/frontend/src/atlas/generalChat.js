import Workspace from "@/models/workspace";
import paths from "@/utils/paths";
import { REFETCH_WORKSPACES_EVENT } from "@/components/Sidebar/ActiveWorkspaces";
import {
  GENERAL_CHAT_NAME,
  GENERAL_CHAT_SLUG,
  splitWorkspaces,
} from "./chatScope.mjs";

async function findOrCreate() {
  const { general } = splitWorkspaces(await Workspace.all());
  // In query mode a chat without sources could only answer "not found".
  if (general?.chatMode === "query") {
    const { workspace } = await Workspace.update(general.slug, {
      chatMode: "chat",
    });
    return workspace ?? general;
  }
  if (general) return general;

  const { workspace } = await Workspace.new({ name: GENERAL_CHAT_NAME });
  if (!workspace) return null;
  const { workspace: updated } = await Workspace.update(workspace.slug, {
    chatMode: "chat",
    similarityThreshold: 0.5,
    topN: 4,
    openAiTemp: 0.7,
  });
  window.dispatchEvent(new CustomEvent(REFETCH_WORKSPACES_EVENT));
  return updated ?? workspace;
}

let pending = null;

/**
 * The workspace that holds the normal chats, made in the background on first
 * use. Calls at the same time share one request, so only one is ever made.
 * @returns {Promise<object|null>} Null when it could not be made.
 */
export function ensureGeneralChat() {
  pending ??= findOrCreate()
    .catch((e) => {
      console.error("Could not prepare the normal chats:", e);
      return null;
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}

/** Opens Home, where a new normal chat is ready to type in. */
export function openOrCreateGeneralChat({ navigate, setWorkspaceView }) {
  setWorkspaceView("chat");
  navigate(paths.home());
}

/** Opens the Map of all workspaces. It belongs to the normal chats. */
export function openGeneralMap(navigate) {
  navigate(paths.workspace.chat(GENERAL_CHAT_SLUG), { state: { map: true } });
}
