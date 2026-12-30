import { USER_PROMPT_INPUT_MAP } from "@/utils/constants";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import debounce from "lodash.debounce";
import { safeJsonParse } from "@/utils/request";

/**
 * Fired by clearPromptInputDraft so any mounted hook instance can cancel a
 * still-pending debounced write that would otherwise resurrect the draft
 * right after it was cleared (eg: submitting within the debounce window).
 */
export const PROMPT_DRAFT_CLEARED_EVENT = "prompt_draft_cleared";

/** Words for the draft of one chat. The message box takes them when it is that chat's. */
const PROMPT_DRAFT_ADDED_EVENT = "prompt_draft_added";

function readPromptInputMap() {
  return safeJsonParse(localStorage.getItem(USER_PROMPT_INPUT_MAP) || "{}", {});
}

function writePromptInputMap(map) {
  // Empty drafts are dropped entirely (incl. legacy "" entries) - a missing
  // key already means "no draft", so storing empties is just waste.
  for (const key of Object.keys(map)) if (!map[key]) delete map[key];
  localStorage.setItem(USER_PROMPT_INPUT_MAP, JSON.stringify(map));
}

/**
 * @param {string|null} storageKey - thread slug or workspace slug
 * @returns {string} the stored draft, or nothing
 */
export function readPromptInputDraft(storageKey) {
  return (storageKey && readPromptInputMap()[storageKey]) || "";
}

/**
 * Immediately clears the stored draft for a given thread/workspace key.
 * Used before state updates that may remount PromptInput to prevent
 * stale text from being restored.
 * @param {string} storageKey - thread slug or workspace slug
 * @param {string|null} [movedTo] - the key that a box still open under this one stores its text under from now on
 */
export function clearPromptInputDraft(storageKey, movedTo = null) {
  try {
    const map = readPromptInputMap();
    delete map[storageKey];
    writePromptInputMap(map);
    window.dispatchEvent(
      new CustomEvent(PROMPT_DRAFT_CLEARED_EVENT, {
        detail: { storageKey, movedTo },
      })
    );
  } catch {}
}

/**
 * Moves an unsent draft to another thread/workspace key. Used when a new
 * thread is created mid-draft (eg: attaching a file from the Home page or a
 * workspace's default chat) so the PromptInput hydrating under the new key
 * keeps the text the user already typed.
 * @param {Object} params
 * @param {string|null} params.from - storage key the draft currently lives under, if any
 * @param {string} params.to - storage key to move the draft to
 * @param {string} params.value - current prompt input text
 */
export function movePromptInputDraft({ from = null, to, value = "" }) {
  try {
    if (from) clearPromptInputDraft(from, to);
    if (!to || !value) return;
    const map = readPromptInputMap();
    map[to] = value;
    writePromptInputMap(map);
  } catch {}
}

/**
 * Adds text to the draft of a chat that left the page. When it is open again, its message box shows the text and stores it.
 * @param {string|null} storageKey - thread slug or workspace slug
 * @param {string} text
 * @param {{onlyOpen?: boolean}} [options] - onlyOpen: the words are dropped when the chat is not open
 */
export function addToPromptInputDraft(
  storageKey,
  text,
  { onlyOpen = false } = {}
) {
  if (!storageKey || !text) return;
  const detail = { storageKey, text };
  const added = new CustomEvent(PROMPT_DRAFT_ADDED_EVENT, {
    detail,
    cancelable: true,
  });
  if (!window.dispatchEvent(added) || onlyOpen) return;
  try {
    const map = readPromptInputMap();
    map[storageKey] = (map[storageKey] ?? "") + text;
    writePromptInputMap(map);
  } catch {}
}

/**
 * Synchronizes prompt input value with localStorage, scoped to the current thread.
 *
 * Persists unsent prompt text across page refreshes and navigation. Each thread/workspace maintains
 * its own draft state independently, so the input is re-hydrated (or emptied) whenever the
 * thread/workspace changes. Storage key is determined by thread slug (if in a thread) or
 * workspace slug (if in default chat) of the chat that is shown. Never from the route: it is
 * already that of the next chat while this one is still on the page, with this box.
 *
 * Storage format (stored under USER_PROMPT_INPUT_MAP key):
 * ```json
 * {
 *   "thread-slug": "user's draft message...",
 *   "workspace-slug": "another draft message..."
 * }
 * ```
 *
 * @param {Object} props
 * @param {string} props.promptInput - Current prompt input value to sync
 * @param {Function} props.setPromptInput - State setter function for prompt input
 * @param {Function} props.addText - Puts late words for this chat behind the text in the box
 * @param {string|null} [props.workspaceSlug] - workspace of the chat that is shown
 * @param {string|null} [props.threadSlug] - its thread, if it has one
 * @returns {void}
 */
export default function usePromptInputStorage({
  promptInput,
  setPromptInput,
  addText,
  workspaceSlug = null,
  threadSlug = null,
}) {
  const storageKey = threadSlug ?? workspaceSlug ?? null;
  const pendingHydration = useRef(true);
  // The chat that took over the draft while this box is still on the page.
  const movedTo = useRef(null);

  const debouncedWriteToStorage = useMemo(
    () =>
      debounce((value, slug) => {
        const map = readPromptInputMap();
        map[slug] = value;
        writePromptInputMap(map);
      }, 500),
    []
  );

  // Hydrate the input from the stored draft whenever the thread/workspace
  // changes. Always sets (falling back to "") so a draft typed in one thread
  // never carries over into another. In the layout step: late words can come right after it.
  useLayoutEffect(() => {
    if (!storageKey) return;
    pendingHydration.current = true;
    movedTo.current = null;
    setPromptInput(readPromptInputMap()[storageKey] || "");
  }, [storageKey]);

  useEffect(() => {
    if (!storageKey) return;
    // Right after a storageKey change, promptInput still holds the previous
    // thread's text for one render - skip persisting it under the new key
    // and wait for the hydrated value to land.
    if (pendingHydration.current) {
      pendingHydration.current = false;
      return;
    }
    debouncedWriteToStorage(promptInput, movedTo.current ?? storageKey);

    return () => {
      // Runs before the next write (persist-as-you-type) and on key change /
      // unmount, so an in-flight draft is committed under its own key.
      debouncedWriteToStorage.flush();
    };
  }, [promptInput, storageKey, debouncedWriteToStorage]);

  // At the moment the box goes, before late words are added to the stored draft. A write after that would drop them.
  useLayoutEffect(
    () => () => debouncedWriteToStorage.flush(),
    [debouncedWriteToStorage]
  );

  // In the layout step, so that a box that is just taken away no longer takes words.
  useLayoutEffect(() => {
    function takeWords(e) {
      if (!storageKey || e.detail.storageKey !== storageKey) return;
      e.preventDefault();
      addText(e.detail.text);
    }
    window.addEventListener(PROMPT_DRAFT_ADDED_EVENT, takeWords);
    return () =>
      window.removeEventListener(PROMPT_DRAFT_ADDED_EVENT, takeWords);
  }, [storageKey]);

  // A cleared draft must also drop any pending write for that key, otherwise
  // the debounce/flush can write the old text right back.
  useEffect(() => {
    function cancelPendingWrite(e) {
      if (e?.detail?.storageKey && e.detail.storageKey !== storageKey) return;
      debouncedWriteToStorage.cancel();
      movedTo.current = e?.detail?.movedTo ?? null;
    }
    window.addEventListener(PROMPT_DRAFT_CLEARED_EVENT, cancelPendingWrite);
    return () =>
      window.removeEventListener(
        PROMPT_DRAFT_CLEARED_EVENT,
        cancelPendingWrite
      );
  }, [storageKey, debouncedWriteToStorage]);
}
