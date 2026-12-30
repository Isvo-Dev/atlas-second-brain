// The parts of a voice conversation that need the page: the server, the message box and the voices.
import { flushSync } from "react-dom";
import { matchPath } from "react-router-dom";
import PiperTTSClient from "@/utils/piperTTS";
import {
  PROMPT_INPUT_EVENT,
  PROMPT_INPUT_ID,
  readDraft,
} from "@/components/WorkspaceChat/ChatContainer/PromptInput";
import {
  clearPromptInputDraft,
  movePromptInputDraft,
} from "@/hooks/usePromptInputStorage";
import { isOpeningTemporary } from "../temporary/opening.mjs";
import { hasPendingMessage } from "../pendingMessage.mjs";
import { chatBusy } from "./chatBusy.mjs";
import { createSender } from "./sendQuestion.js";
import {
  createBrowserVoice,
  createSoundVoice,
  piperSounds,
} from "./speaker.js";
import { ask, plainError } from "./voiceServer.js";

export { browserVoicesReady } from "./browserVoices.js";
export { getVoiceStatus, plainError, transcribe } from "./voiceServer.js";

/** The open page is the new chat of a first question, which has not been sent yet. */
export function isOpeningChat() {
  const { pathname } = window.location;
  const { slug, threadSlug } =
    matchPath("/workspace/:slug/t/:threadSlug", pathname)?.params ?? {};
  const chat = { workspace: slug, thread: threadSlug };
  return !!slug && hasPendingMessage(() => sessionStorage, chat);
}

// A chat keeps its draft under its own name, the last part of its address.
const draftName = (place) => place.split("/").pop();

export const createPageSender = () =>
  createSender({
    read() {
      const box = document.getElementById(PROMPT_INPUT_ID);
      if (!box) return null;
      const skill = box.value.trim() ? "" : box.dataset.command;
      return {
        text: box.value,
        draft: readDraft(),
        skill,
        caret: box.selectionStart,
      };
    },
    // flushSync: the box has the text, and the button knows it, before the next line runs.
    write(messageContent, caret = messageContent.length) {
      flushSync(() =>
        window.dispatchEvent(
          new CustomEvent(PROMPT_INPUT_EVENT, {
            detail: { messageContent, writeMode: "replace" },
          })
        )
      );
      document.getElementById(PROMPT_INPUT_ID)?.setSelectionRange(caret, caret);
    },
    submit() {
      const box = document.getElementById(PROMPT_INPUT_ID);
      const button = box
        ?.closest("form")
        ?.querySelector('button[type="submit"]');
      // The box would hold the message back until its files are read, and send the typed draft instead.
      if (!button || button.disabled || box.dataset.filesMissing) return false;
      flushSync(() => button.click());
      return true;
    },
    onType(note) {
      const box = document.getElementById(PROMPT_INPUT_ID);
      const typed = ({ target }) => target === box && note(readDraft());
      window.addEventListener("input", typed);
      return () => window.removeEventListener("input", typed);
    },
    isMoving: () => isOpeningChat() || isOpeningTemporary(),
    where: () => window.location.pathname,
    busy: chatBusy,
    store: (value, place) =>
      movePromptInputDraft({ to: draftName(place), value }),
    clear: (place) => clearPromptInputDraft(draftName(place)),
  });

export const hasPiper = () => PiperTTSClient.isIncluded();

export function makeVoice(status, language) {
  if (status.voice === "browser") {
    const voice = window.speechSynthesis && createBrowserVoice({ language });
    if (voice) return voice;
    throw plainError("This computer has no voice that Atlas can use.");
  }
  if (status.voice === "piper") {
    const voiceId = status.voiceId ?? null;
    return createSoundVoice(
      piperSounds(new PiperTTSClient({ voiceId }), voiceId)
    );
  }
  return createSoundVoice(async (text, signal) => {
    // The voice that the page names. The server refuses when Settings has another one by now.
    const { voice, online } = status;
    const response = await ask("speak", { text, voice, online }, signal);
    return [URL.createObjectURL(await response.blob())];
  });
}
