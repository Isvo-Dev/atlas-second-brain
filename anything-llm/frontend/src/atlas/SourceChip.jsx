import React from "react";
import { CircleNotch, FileText, Warning, X } from "@phosphor-icons/react";
import { sourceNote } from "./askedSource.mjs";
import "./composer.css";

/** An attached source and how much of it is read. Without `onRemove` it is only a label. */
export default function SourceChip({ source, onRemove }) {
  const note = sourceNote(source);
  const failed = source.status === "failed";
  const Icon = failed
    ? Warning
    : source.status === "checking"
      ? CircleNotch
      : FileText;
  return (
    <span
      className="atlas-source-chip"
      data-failed={failed || undefined}
      data-testid="atlas-source-chip"
    >
      <Icon
        size={16}
        aria-hidden="true"
        className={source.status === "checking" ? "animate-spin" : undefined}
      />
      <span className="atlas-source-chip-text" role={onRemove && "status"}>
        <span
          className="atlas-source-chip-name"
          title={source.title}
          dir="auto"
        >
          {source.title}
        </span>
        {note && <span className="atlas-source-chip-note">{note}</span>}
      </span>
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${source.title}`}
          data-testid="atlas-source-chip-remove"
        >
          <X size={14} />
        </button>
      )}
    </span>
  );
}
