import { useEffect, useState } from "react";
import {
  ASK_PASSAGE_EVENT,
  heldPassage,
  holdPassage,
  quoteCommand,
  withQuote,
} from "./quote.mjs";

/**
 * The passage the next question is about. It waits in its own chat, like the
 * draft, and never goes along to another chat or workspace.
 * @param {string} chat - names this chat; one mounted component is one chat
 * @param {string} boxId - the id of the message box
 * @param {function} submit - sends what stands in the box, and returns false when it did not
 * @param {function} sendCommand - sends a text without the box, and returns false when it did not
 */
export default function useQuote({ chat, boxId, submit, sendCommand }) {
  const [quote, showQuote] = useState(() => heldPassage(chat));

  function setQuote(text) {
    holdPassage(chat, text);
    showQuote(text);
  }

  useEffect(() => {
    const onAsk = ({ detail }) => {
      setQuote(detail.text);
      document.getElementById(boxId)?.focus();
    };
    window.addEventListener(ASK_PASSAGE_EVENT, onAsk);
    return () => window.removeEventListener(ASK_PASSAGE_EVENT, onAsk);
  }, [chat, boxId]);

  async function submitWithQuote(event) {
    const box = document.getElementById(boxId);
    if (!quote || !box) return submit(event);
    // The page reads the box before it waits for anything, as with a skill.
    const typed = box.value;
    box.value = withQuote(typed, quote);
    const sent = submit(event);
    box.value = typed;
    if ((await sent) !== false) setQuote(null);
  }

  async function sendWithQuote(command) {
    const draft = document.getElementById(boxId)?.value ?? "";
    const quoted = quoteCommand(command, quote, draft);
    const sent = await sendCommand(quoted);
    if (quoted !== command && sent !== false) setQuote(null);
    return sent;
  }

  function removeQuote() {
    setQuote(null);
    document.getElementById(boxId)?.focus();
  }

  return { quote, removeQuote, submitWithQuote, sendWithQuote };
}
