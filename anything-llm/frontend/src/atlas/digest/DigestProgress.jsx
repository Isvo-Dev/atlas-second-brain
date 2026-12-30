import React, { useState } from "react";
import { isBusy, lineText } from "./digestText.mjs";
import "../podcast/podcast.css";

/** One line for each source that is added or read, under the workspace bar. */
export default function DigestProgress({
  digests,
  onOpen,
  onListen,
  onRemove,
}) {
  const [stopping, setStopping] = useState(null);
  return digests.map((item) => {
    const key = item.id ?? item.docpath;
    const busy = isBusy(item.status);
    return (
      <div
        key={key}
        className="atlas-notice atlas-banner-notice"
        data-testid="atlas-digest-status"
        data-status={item.status}
      >
        <div className="atlas-podcast-progress">
          {/* Only a new state is read aloud, not every second. */}
          <span role={busy ? undefined : "status"} dir="auto">
            {lineText(item)}
          </span>
          {busy && (
            <progress
              aria-label="Progress"
              value={item.progress ?? undefined}
            />
          )}
        </div>
        {item.filename && item.status !== "failed" && (
          <button
            type="button"
            className={`atlas-btn${item.status === "done" ? " atlas-btn-primary" : ""}`}
            onClick={() => onOpen(item)}
            data-testid="atlas-digest-open"
          >
            Open
          </button>
        )}
        {item.status === "sound" && (
          <button
            type="button"
            className="atlas-btn atlas-btn-primary"
            onClick={() => onListen(item)}
          >
            Continue
          </button>
        )}
        <button
          type="button"
          className="atlas-btn"
          disabled={stopping === key}
          onClick={async () => {
            setStopping(key);
            await onRemove(item);
            setStopping(null);
          }}
          data-testid="atlas-digest-stop"
        >
          {!busy ? "Dismiss" : stopping === key ? "Stopping" : "Stop"}
        </button>
      </div>
    );
  });
}
