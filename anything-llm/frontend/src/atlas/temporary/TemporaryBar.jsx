import React, { useEffect, useId, useState } from "react";
import { CircleNotch, Eraser } from "@phosphor-icons/react";
import { confirmQuestion } from "./temporary.mjs";
import { watchBar } from "../barEdge.mjs";
import "./temporary.css";

/**
 * The bar on top of a temporary chat. Goes first inside the chat panel.
 * @param {number} props.messageCount - an empty chat ends without a question
 * @param {() => void} props.onEnd - deletes the chat
 * @param {boolean} props.ending - the deletion is running
 * @param {string|null} props.error - why the last deletion failed
 */
export default function TemporaryBar({
  messageCount = 0,
  onEnd,
  ending = false,
  error = null,
}) {
  const id = useId();
  const [asking, setAsking] = useState(false);
  // The button is new after the question, so it takes the focus back then.
  const [asked, setAsked] = useState(false);

  function closeQuestion() {
    setAsking(false);
    setAsked(true);
  }

  useEffect(() => {
    if (!asking) return;
    // On the document, because focus may have moved to the message box.
    function onKeyDown(e) {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      closeQuestion();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [asking]);

  function handleEnd() {
    if (ending) return;
    if (messageCount > 0) setAsking(true);
    else onEnd();
  }

  function handleConfirm() {
    closeQuestion();
    onEnd();
  }

  return (
    <section
      ref={watchBar}
      className="atlas-temporary-bar"
      aria-label="Temporary chat"
      data-testid="atlas-temporary-bar"
    >
      {asking ? (
        <div
          className="atlas-temporary-row"
          role="alertdialog"
          aria-labelledby={`${id}-question`}
        >
          <p id={`${id}-question`}>{confirmQuestion(messageCount)}</p>
          <div className="atlas-temporary-actions">
            <button
              type="button"
              autoFocus
              className="atlas-btn"
              onClick={closeQuestion}
              data-testid="atlas-temp-chat-delete-cancel"
            >
              Keep chatting
            </button>
            <button
              type="button"
              className="atlas-btn atlas-btn-primary"
              onClick={handleConfirm}
              data-testid="atlas-temp-chat-delete-confirm"
            >
              Delete for good
            </button>
          </div>
        </div>
      ) : (
        <div className="atlas-temporary-row">
          <Eraser size={18} aria-hidden="true" />
          <p>
            <strong>Temporary chat.</strong> It is in no list and is deleted
            when you end it.
          </p>
          <button
            type="button"
            autoFocus={asked}
            className="atlas-btn"
            // Not disabled, which would drop the focus.
            aria-disabled={ending}
            onClick={handleEnd}
            data-testid="atlas-temp-chat-delete"
          >
            {ending && <CircleNotch size={14} className="animate-spin" />}
            {ending ? "Deleting" : "End and delete"}
          </button>
        </div>
      )}
      {error && !asking && (
        <p
          className="atlas-temporary-error"
          role="alert"
          data-testid="atlas-temporary-error"
        >
          {error}
        </p>
      )}
    </section>
  );
}
