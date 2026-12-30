import React, { useState } from "react";
import { inWords } from "./podcastText.mjs";
import "./podcast.css";

/** What the line under the bar says about one episode. */
function message({ status, title, step, secondsLeft, error }, workspaceName) {
  if (status === "done")
    return `“${title}” is in ${workspaceName}. You can ask about it now.`;
  if (status === "ready" || status === "choose")
    return title ? `“${title}” has not been started.` : "Choose an episode.";
  if (status === "failed") return title ? `“${title}”: ${error}` : error;
  const left = status === "working" && secondsLeft;
  return [title && `“${title}”`, step, left && `${inWords(left)} left`]
    .filter(Boolean)
    .join(" · ");
}

/** One line for each episode under the workspace bar: how far it is, with a way to stop, open or put it away. */
export default function PodcastProgress({
  podcasts,
  workspaceName,
  onOpen,
  onContinue,
  onRemove,
}) {
  const [stopping, setStopping] = useState(null);
  return podcasts.map((podcast) => {
    const { id, status, progress } = podcast;
    const working = ["checking", "waiting", "working"].includes(status);
    const isStopping = stopping === id;
    return (
      <div
        key={id}
        className="atlas-notice atlas-banner-notice"
        data-testid="atlas-podcast-status"
        data-status={status}
      >
        <div className="atlas-podcast-progress">
          {/* Only a new state is read aloud, not every second. */}
          <span role={working ? undefined : "status"} dir="auto">
            {message(podcast, workspaceName)}
          </span>
          {working && (
            <progress aria-label="Progress" value={progress ?? undefined} />
          )}
        </div>
        {status === "done" && (
          <button
            type="button"
            className="atlas-btn atlas-btn-primary"
            onClick={() => onOpen(podcast)}
            data-testid="atlas-podcast-open"
          >
            Open
          </button>
        )}
        {["ready", "choose"].includes(status) && (
          <button
            type="button"
            className="atlas-btn atlas-btn-primary"
            onClick={() => onContinue(podcast)}
          >
            Continue
          </button>
        )}
        <button
          type="button"
          className="atlas-btn"
          disabled={isStopping}
          onClick={async () => {
            setStopping(id);
            await onRemove(podcast);
            setStopping(null);
          }}
          data-testid="atlas-podcast-stop"
        >
          {!working ? "Dismiss" : isStopping ? "Stopping" : "Stop"}
        </button>
      </div>
    );
  });
}
