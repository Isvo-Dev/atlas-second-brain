import { useEffect, useRef, useState } from "react";
import { Quotes } from "@phosphor-icons/react";
import { ASK_PASSAGE_EVENT, cleanQuote } from "./quote.mjs";
import "./quote.css";

const BUTTON_WIDTH = 160;

/** Where the button goes and what is quoted, or null when nothing of `answer` is selected. */
function readSelection(answer) {
  const selection = window.getSelection();
  if (!answer || !selection?.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (!answer.contains(range.startContainer)) return null;
  // Three clicks select a paragraph up to the start of what follows it.
  if (!answer.contains(range.endContainer)) {
    if (range.endOffset > 0) return null;
    // The button is placed right there. The selection ends before it, so its
    // words are never quoted or copied.
    range.setEnd(answer, answer.childNodes.length);
  }
  const text = cleanQuote(selection.toString());
  if (!text) return null;
  const lines = [...range.getClientRects()].filter(({ width }) => width > 0);
  const box = answer.getBoundingClientRect();
  const last =
    lines.findLast(({ bottom }) => bottom <= box.bottom + 1) ?? lines[0];
  if (!last) return null;
  const furthest = Math.max(0, box.width - BUTTON_WIDTH);
  return {
    text,
    top: last.bottom - box.top + 6,
    left: Math.min(Math.max(0, last.left - box.left), furthest),
  };
}

/**
 * An answer in which a passage can be selected and asked about. The button
 * comes right after the answer in the page, so Tab reaches it from there.
 */
export default function AskPassage({ children }) {
  const answerRef = useRef(null);
  const buttonRef = useRef(null);
  const [passage, setPassage] = useState(null);

  useEffect(() => {
    let pressed = false;
    const read = () => {
      if (!pressed) setPassage(readSelection(answerRef.current));
    };
    const onDown = ({ target }) => {
      if (buttonRef.current?.contains(target)) return;
      pressed = true;
      setPassage(null);
    };
    // The browser drops an old selection only after the pointer is up.
    const onUp = () => {
      pressed = false;
      setTimeout(read, 0);
    };
    const onKey = ({ key }) => {
      if (key === "Escape") setPassage(null);
    };
    document.addEventListener("selectionchange", read);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("pointerup", onUp);
    document.addEventListener("pointercancel", onUp);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("selectionchange", read);
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("pointercancel", onUp);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  function ask() {
    const { text } = passage;
    setPassage(null);
    window.getSelection()?.removeAllRanges();
    window.dispatchEvent(
      new CustomEvent(ASK_PASSAGE_EVENT, { detail: { text } })
    );
  }

  return (
    <div className="atlas-passage">
      <div ref={answerRef}>{children}</div>
      {passage && (
        <button
          type="button"
          ref={buttonRef}
          className="atlas-btn atlas-passage-ask"
          style={{ top: passage.top, left: passage.left }}
          // Pressing the button must not take the selection away first.
          onMouseDown={(event) => event.preventDefault()}
          onClick={ask}
          data-testid="atlas-passage-ask"
        >
          <Quotes size={16} aria-hidden="true" />
          Ask about this
        </button>
      )}
    </div>
  );
}
