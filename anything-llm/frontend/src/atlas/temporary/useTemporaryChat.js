import { useLayoutEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { API_BASE } from "@/utils/constants";
import { ABORT_STREAM_EVENT } from "@/utils/chat";
import paths from "@/utils/paths";
import showToast from "@/utils/toast";
import { baseHeaders } from "@/utils/request";
import { rememberWorkspaceThread } from "@/utils/lastWorkspaceThread";
import {
  clearPromptInputDraft,
  movePromptInputDraft,
  readPromptInputDraft,
} from "@/hooks/usePromptInputStorage";
import {
  REMOVE_ATTACHMENT_EVENT,
  tellNotAdded,
} from "@/components/WorkspaceChat/ChatContainer/DnDWrapper";
import {
  PROMPT_INPUT_ID,
  announceFiles,
  readDraft,
} from "@/components/WorkspaceChat/ChatContainer/PromptInput";
import {
  forgetOpened,
  isTempThread,
  openedHere,
  rememberOpened,
} from "../tempThreads.mjs";
import {
  endMove,
  hasCopy,
  hasLeft,
  isDictating,
  isOpeningTemporary,
  moveTo,
  partsOf,
  refuseEnter,
  startMove,
} from "./opening.mjs";
import { tellFileStays } from "./copies";
import {
  cleanUp,
  cleanUpTwice,
  deleteForever,
  markInUse,
} from "./temporary.mjs";

const NOT_STARTED = "The temporary chat could not be started. Try again.";
const NOT_DELETED =
  "This chat could not be deleted. It is still here. Try again.";
// The server makes a chat at once. Without an end, the message box would wait for ever.
const MAKE_LIMIT_MS = 30_000;

async function ask(path, options = {}) {
  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: baseHeaders(),
  });
  if (!response.ok) throw new Error(`Status ${response.status}`);
  return response.json();
}

function beat({ workspace, thread }) {
  // A missed sign of life is made up for by the next one.
  fetch(`${API_BASE}/workspace/${workspace}/thread/${thread}/in-use`, {
    method: "POST",
    headers: baseHeaders(),
  }).catch(() => {});
}

// The chats this window has marked as in use: thread slug to "let it go".
const marks = new Map();
// Mounted hooks that show a temporary chat. More than one part can ask.
let viewers = 0;

function keepInUse(chat) {
  if (marks.has(chat.thread)) return;
  const options = { locks: navigator.locks, beat: () => beat(chat) };
  marks.set(chat.thread, markInUse(chat.thread, options));
}

function letGo(thread) {
  marks.get(thread)?.();
  marks.delete(thread);
}

// A closed window uses nothing. One kept by the browser for Back still does.
window.addEventListener("pagehide", (event) => {
  if (!event.persisted) [...marks.keys()].forEach(letGo);
});

function enter(chat) {
  viewers += 1;
  keepInUse(chat);
  document.documentElement.setAttribute("data-temporary-chat", "");
  return () => {
    viewers -= 1;
    if (viewers > 0) return;
    document.documentElement.removeAttribute("data-temporary-chat");
    letGo(chat.thread);
  };
}

function remove(chat) {
  return deleteForever(chat, {
    request: (url, options) => fetch(url, options),
    apiBase: API_BASE,
    headers: baseHeaders(),
  });
}

/** The new temporary chat, or null. */
async function makeChat(workspace) {
  let late = false;
  let timer;
  const answer = ask(`/workspace/${workspace}/thread/new`, {
    method: "POST",
    body: JSON.stringify({ temporary: true }),
  })
    // A chat without the mark would be kept as an ordinary one.
    .then(({ thread }) => (isTempThread(thread?.slug) ? thread.slug : null))
    .catch(() => null)
    .then((thread) => {
      clearTimeout(timer);
      if (late && thread) remove({ workspace, thread });
      return thread;
    });
  const limit = new Promise((resolve) => {
    timer = setTimeout(() => {
      late = true;
      resolve(null);
    }, MAKE_LIMIT_MS);
  });
  const thread = await Promise.race([answer, limit]);
  if (!thread) return null;
  const chat = { workspace, thread };
  rememberOpened(chat.thread);
  keepInUse(chat);
  return chat;
}

/** When this fails, the next start of Atlas removes it. */
async function removeUnused(chat) {
  letGo(chat.thread);
  if ((await remove(chat)) === "deleted") forget(chat);
}

/** Removes what this device still knows about a deleted chat. */
function forget({ thread }) {
  clearPromptInputDraft(thread);
  forgetOpened(thread);
}

async function cleanUpNow() {
  const { chats } = await ask("/atlas/temporary-chats");
  return cleanUp({
    chats,
    openedHere: openedHere(),
    address: window.location.href,
    remove,
    forget,
    locks: navigator.locks,
  });
}

/** Call once when Atlas starts: deletes temporary chats no window uses. */
export async function cleanUpTemporaryChats() {
  try {
    await cleanUpTwice(cleanUpNow);
  } catch (error) {
    console.error("Old temporary chats could not be cleaned up:", error);
  }
}

/**
 * The temporary chat of the open thread.
 * @param {Object} props
 * @param {{slug: string}|null} props.workspace
 * @param {string|null} props.threadSlug
 * @param {boolean} [props.isHome] - the message box is that of Home. It can have a thread too, for its files
 * @returns {{active: boolean, start: (getParts: () => import("./opening.mjs").Parts) => Promise<void>, end: () => Promise<void>, ending: boolean, error: string|null}}
 */
export function useTemporaryChat({
  workspace,
  threadSlug = null,
  isHome = false,
}) {
  const navigate = useNavigate();
  const [ending, setEnding] = useState(false);
  const [error, setError] = useState(null);
  const busy = useRef(false);
  const active = isTempThread(threadSlug);
  const slug = workspace?.slug;

  // Before the first paint, so the sidebar does not flash.
  useLayoutEffect(() => {
    if (!active || !slug) return;
    rememberOpened(threadSlug);
    return enter({ workspace: slug, thread: threadSlug });
  }, [active, slug, threadSlug]);

  /**
   * Makes the chat, moves the question, opens the page. Deletes nothing in an ordinary chat. See opening.mjs.
   * @param {() => import("./opening.mjs").Parts} getParts - what stands in the message box beside its text
   */
  async function start(getParts) {
    if (!slug) return;
    // The button keeps the focus, so Enter can press it again meanwhile.
    if (isOpeningTemporary()) return refuseEnter();
    const from = threadSlug ?? slug;
    const box = document.getElementById(PROMPT_INPUT_ID);
    const move = startMove(box, from, getParts);

    const chat = await makeChat(slug);
    const left = hasLeft(move);
    const { files, about } = partsOf(move);
    const text = move.box.isConnected
      ? readDraft()
      : readPromptInputDraft(from);
    // Nobody waits for it, and there is nothing in it.
    const isWanted =
      !left ||
      text ||
      files.length > 0 ||
      about.source ||
      about.quote ||
      isDictating(move);

    const copyIn = hasCopy(from) ? from : null;
    if (chat && isWanted)
      moveQuestion(move, chat, { left, text, files, about, copyIn });

    // Who opened another page stays there.
    if (chat && !left) navigate(paths.workspace.thread(slug, chat.thread));
    endMove(move, chat);

    if (!chat) tellNotStarted({ left, text, files });
    if (chat && !isWanted) removeUnused(chat);
    // Who left reads it in TemporaryNotice.jsx. A message would lie over that notice.
    if (chat && !left && copyIn) tellFileStays(copyIn);
  }

  function moveQuestion(move, chat, parts) {
    const { left, text, files, about, copyIn } = parts;
    const { from, box } = move;
    move.left = left;
    // A box that is open under this key by now is another one, and keeps what is typed in it.
    if (!box.isConnected) clearPromptInputDraft(from);
    movePromptInputDraft({
      from: box.isConnected ? from : null,
      to: chat.thread,
      value: text,
    });
    moveTo(move, chat, { files, about, copyIn });
    about.remove();
    // The box can come back in the same chat, for example after a look at its Shelf.
    if (left)
      files.forEach(({ uid }) =>
        window.dispatchEvent(
          new CustomEvent(REMOVE_ATTACHMENT_EVENT, { detail: { uid } })
        )
      );
    if (files.length)
      announceFiles(chat.thread, { fromThisBox: box.isConnected });
  }

  /** Not through the state: Home can replace this message box right now, for files that waited. */
  function tellNotStarted({ left, text, files }) {
    const place = isHome && !threadSlug ? "on Home" : "in its chat";
    const where = left && text ? ` Your text is still ${place}.` : "";
    showToast(NOT_STARTED + where, "error");
    // A document is read in its chat after all. A picture is only on the page that was left.
    if (left && threadSlug)
      tellNotAdded(
        files
          .map(({ file }) => file)
          .filter(({ type }) => type.startsWith("image/"))
      );
  }

  async function end() {
    if (busy.current || !active) return;
    busy.current = true;
    setEnding(true);
    setError(null);
    // Stop a running answer, or it would be saved after the deletion.
    window.dispatchEvent(new CustomEvent(ABORT_STREAM_EVENT));
    const chat = { workspace: workspace.slug, thread: threadSlug };
    const result = await remove(chat);
    busy.current = false;
    setEnding(false);
    if (result === "failed") return setError(NOT_DELETED);

    rememberWorkspaceThread(chat.workspace, null);
    // Home is always a new chat. Going back would open the deleted one.
    navigate(paths.home(), { replace: true });
    if (result === "deleted") forget(chat);
  }

  return { active, start, end, ending, error };
}
