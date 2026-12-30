import { addToPromptInputDraft } from "@/hooks/usePromptInputStorage";
import { isTempThread } from "../tempThreads.mjs";
import { getWaiting, movedFrom, tell } from "./opening.mjs";

/**
 * Words that were spoken into a message box which has left the page go where the rest of that box went.
 * @returns {boolean} false when that box did not move, so that its own page takes the words
 */
export function moveLateWords(box, text) {
  const thread = movedFrom(box);
  if (!thread) return false;
  // A temporary chat that was left again keeps nothing on this device.
  const isKept =
    !isTempThread(thread) || getWaiting().some((one) => one.thread === thread);
  addToPromptInputDraft(thread, text, { onlyOpen: !isKept });
  tell();
  return true;
}
