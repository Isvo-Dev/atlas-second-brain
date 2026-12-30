import { useEffect, useState } from "react";
import { Quotes, X } from "@phosphor-icons/react";
import "../composer.css";

/**
 * The passage that goes along with the next question. It looks like an attached
 * source and stands beside it. A press shows all of it.
 */
export default function QuoteChip({ quote, onRemove }) {
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [quote]);

  return (
    <span
      className="atlas-source-chip atlas-quote-chip"
      data-open={open || undefined}
      data-testid="atlas-quote-chip"
    >
      <Quotes size={16} aria-hidden="true" />
      <button
        type="button"
        className="atlas-source-chip-text"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        title={open ? "Show less" : "Show the whole passage"}
        data-testid="atlas-quote-open"
      >
        <span className="atlas-source-chip-name" dir="auto">
          {quote}
        </span>
        <span className="atlas-source-chip-note">Passage from an answer</span>
      </button>
      <span className="sr-only" role="status">
        Your next question is about: {quote}
      </span>
      <button
        type="button"
        onClick={onRemove}
        aria-label="Remove the passage"
        data-testid="atlas-quote-remove"
      >
        <X size={14} />
      </button>
    </span>
  );
}
