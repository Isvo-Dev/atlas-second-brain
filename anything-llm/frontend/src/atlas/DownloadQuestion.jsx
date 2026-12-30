import React from "react";
import { downloadQuestion } from "./modelChoice.mjs";
import "./composer.css";

/** Asks before anything is downloaded, with the name and size of each model. */
export default function DownloadQuestion({ tags, onDownload, onCancel }) {
  return (
    <div className="atlas-download-question" role="group" aria-label="Download">
      <p role="status">{downloadQuestion(tags)}</p>
      <button
        type="button"
        className="atlas-btn"
        data-testid="atlas-download-cancel"
        autoFocus
        onClick={onCancel}
      >
        Cancel
      </button>
      <button
        type="button"
        className="atlas-btn atlas-btn-primary"
        data-testid="atlas-download-yes"
        onClick={onDownload}
      >
        Download
      </button>
    </div>
  );
}
