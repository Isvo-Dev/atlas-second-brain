import React, { useEffect } from "react";

/** The small box beside the clicked part. */
export default function FeedbackBox({
  dialogRef,
  inputRef,
  place,
  comment,
  onChange,
  onCancel,
  onAdd,
}) {
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  return (
    <div
      ref={dialogRef}
      data-atlas-feedback-ui="true"
      data-testid="atlas-feedback-annotate-modal"
      className="atlas-feedback-box"
      role="dialog"
      aria-label="Add a feedback comment"
      style={place}
    >
      <label
        className="atlas-feedback-box-label"
        htmlFor="atlas-feedback-comment"
      >
        What should change here?
      </label>
      <textarea
        id="atlas-feedback-comment"
        ref={inputRef}
        className="atlas-input atlas-feedback-input"
        value={comment}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
            e.preventDefault();
            onAdd();
          }
        }}
      />
      <div className="atlas-feedback-actions is-end">
        <button
          type="button"
          data-testid="atlas-feedback-cancel"
          className="atlas-btn"
          onClick={onCancel}
        >
          Cancel
        </button>
        <button
          type="button"
          data-testid="atlas-feedback-add-queue"
          className="atlas-btn atlas-btn-primary"
          disabled={!comment.trim()}
          title="Ctrl+Enter"
          onClick={onAdd}
        >
          Add comment
        </button>
      </div>
    </div>
  );
}
