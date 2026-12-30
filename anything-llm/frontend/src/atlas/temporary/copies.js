// A file that was read in an ordinary chat stays there when its question moves to a temporary one. The person decides what becomes of it.
import showToast from "@/utils/toast";
import { isMadeForFiles } from "./opening.mjs";

/** @param {string} chat - the key of its draft */
export const fileStays = (chat) =>
  isMadeForFiles(chat)
    ? "Your file is still in an ordinary chat that Atlas made for it. To remove it, open that new chat in the list and delete the file under the paper clip, or delete the chat."
    : "Your file is still in the ordinary chat you came from. To remove it, open that chat and delete the file under the paper clip, or delete the chat.";
export const tellFileStays = (chat) =>
  showToast(fileStays(chat), "warning", { autoClose: 20_000 });
