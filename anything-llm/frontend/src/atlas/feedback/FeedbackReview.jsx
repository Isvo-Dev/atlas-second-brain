import React, { useEffect, useMemo, useState } from "react";
import { Check, Copy, EnvelopeSimple, Trash, X } from "@phosphor-icons/react";
import showToast from "@/utils/toast";
import { FEEDBACK_KINDS } from "../feedbackKind.mjs";
import {
  buildEmailDraft,
  formatBatchPacket,
  mailtoHref,
} from "../feedbackQueue.mjs";

/** One saved comment: its place, its words, its label. */
function ReviewItem({ item, number, onEdit, onDelete }) {
  // What is typed right now. An emptied comment is not saved.
  const [typed, setTyped] = useState(null);

  return (
    <li
      className="atlas-feedback-queue-item"
      data-testid="atlas-feedback-queue-item"
    >
      <p className="atlas-meta">
        {number}. {item.screen || item.route}
        {item.region ? ` → ${item.region}` : ""}
      </p>
      <textarea
        rows={2}
        className="atlas-input atlas-feedback-input"
        aria-label={`Comment ${number}`}
        value={typed ?? item.comment ?? ""}
        onChange={(e) => {
          setTyped(e.target.value);
          const comment = e.target.value.trim();
          if (comment) onEdit({ comment });
        }}
        onBlur={() => setTyped(null)}
      />
      <div className="atlas-feedback-actions">
        <label className="atlas-feedback-kind">
          Label
          <select
            className="atlas-input"
            data-testid="atlas-feedback-kind"
            aria-label={`Label of comment ${number}`}
            value={item.category}
            onChange={(e) => onEdit({ category: e.target.value })}
          >
            {FEEDBACK_KINDS.map(({ id, label }) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="atlas-btn atlas-btn-quiet"
          data-testid="atlas-feedback-remove"
          onClick={onDelete}
          aria-label={`Delete comment ${number}`}
        >
          <Trash size={14} />
          <span>Delete</span>
        </button>
      </div>
    </li>
  );
}

export default function FeedbackReview({
  dialogRef,
  queue,
  saveFailed,
  onEdit,
  onDelete,
  onDeleteAll,
  onClose,
}) {
  const [copied, setCopied] = useState(false);
  const draft = useMemo(
    () => (queue.length ? buildEmailDraft(queue) : null),
    [queue]
  );

  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(formatBatchPacket(queue));
      setCopied(true);
      showToast(
        `Copied ${queue.length} comment${queue.length === 1 ? "" : "s"}.`,
        "success"
      );
      setTimeout(() => setCopied(false), 2000);
    } catch {
      showToast(
        "Could not copy. Select the text in the review and copy it yourself.",
        "error"
      );
    }
  }

  async function handleEmail() {
    if (draft.truncated) {
      try {
        await navigator.clipboard.writeText(formatBatchPacket(queue));
        showToast(
          "Opening a draft in your mail app. The full report is copied, so you can paste it in.",
          "info"
        );
      } catch {
        showToast(
          "Opening a shortened draft. The full report could not be copied: copy it from the review.",
          "error"
        );
      }
    } else {
      showToast("Opening a draft in your mail app.", "info");
    }
    window.location.href = mailtoHref(draft);
  }

  return (
    <div
      data-atlas-feedback-ui="true"
      data-testid="atlas-feedback-review-modal"
      className="atlas-modal-backdrop atlas-feedback-review"
      role="dialog"
      aria-modal="true"
      aria-label="Review and send feedback"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="atlas-modal-dialog atlas-feedback-dialog"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="atlas-modal-header">
          <h2 className="atlas-section-title">
            Your comments ({queue.length})
          </h2>
          <div className="atlas-feedback-actions">
            {queue.length > 0 && (
              <button
                type="button"
                data-testid="atlas-feedback-clear-all"
                className="atlas-btn atlas-btn-quiet"
                onClick={onDeleteAll}
              >
                Delete all
              </button>
            )}
            <button
              type="button"
              className="atlas-btn"
              data-testid="atlas-feedback-review-close"
              onClick={onClose}
              aria-label="Close and keep my comments"
            >
              <X size={14} />
            </button>
          </div>
        </div>

        <div className="atlas-modal-body">
          {saveFailed && (
            <div className="atlas-backup-error" role="alert">
              These comments could not be saved on this device. Send or copy
              them before you close Atlas.
            </div>
          )}
          {queue.length === 0 ? (
            <p className="atlas-empty">
              No comments yet. Close this, then click anything on the screen.
            </p>
          ) : (
            <ol className="atlas-feedback-queue-list">
              {queue.map((item, idx) => (
                <ReviewItem
                  key={item.id}
                  item={item}
                  number={idx + 1}
                  onEdit={(change) => onEdit(item.id, change)}
                  onDelete={() => {
                    onDelete(item.id);
                    dialogRef.current?.focus();
                  }}
                />
              ))}
            </ol>
          )}

          {draft && (
            <section
              className="atlas-feedback-mail"
              aria-labelledby="atlas-feedback-email-title"
            >
              <h3
                id="atlas-feedback-email-title"
                className="atlas-section-title"
              >
                This is what goes in the e-mail
              </h3>
              <p className="atlas-help">
                To: you choose this in your e-mail program
                <br />
                Subject: {draft.subject}
              </p>
              <pre
                className="atlas-feedback-mail-text"
                data-testid="atlas-feedback-email-preview"
                tabIndex={0}
                aria-label="E-mail text"
              >
                {draft.body}
              </pre>
              {draft.truncated && (
                <>
                  <p className="atlas-help">
                    The e-mail is shortened. When you choose E-mail, the full
                    report is also copied, so you can paste it into the draft.
                  </p>
                  <details
                    className="atlas-details"
                    data-testid="atlas-feedback-full-report"
                  >
                    <summary>Full report that is copied</summary>
                    <pre
                      className="atlas-feedback-mail-text"
                      tabIndex={0}
                      aria-label="Full report"
                    >
                      {formatBatchPacket(queue)}
                    </pre>
                  </details>
                </>
              )}
              <p className="atlas-help">
                E-mail opens a draft in your mail app, and you send it yourself.
                Your comments stay on this device until you delete them.
              </p>
            </section>
          )}
        </div>

        <div className="atlas-modal-footer">
          <button
            type="button"
            data-testid="atlas-feedback-copy-all"
            className="atlas-btn"
            disabled={queue.length === 0}
            onClick={handleCopy}
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
            <span>{copied ? "Copied" : "Copy full report"}</span>
          </button>
          <button
            type="button"
            data-testid="atlas-feedback-email-all"
            className="atlas-btn atlas-btn-primary"
            disabled={queue.length === 0}
            onClick={handleEmail}
          >
            <EnvelopeSimple size={14} />
            <span>E-mail</span>
          </button>
        </div>
      </div>
    </div>
  );
}
