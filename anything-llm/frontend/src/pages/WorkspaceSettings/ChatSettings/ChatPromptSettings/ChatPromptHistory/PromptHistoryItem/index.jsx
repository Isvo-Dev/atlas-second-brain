import { useState } from "react";
import moment from "moment";
import truncate from "truncate";

const MAX_PROMPT_LENGTH = 200; // chars

export default function PromptHistoryItem({
  prompt,
  modifiedAt,
  user,
  onRestore,
  onDelete,
}) {
  const [expanded, setExpanded] = useState(false);
  const isLong = prompt.length > MAX_PROMPT_LENGTH;
  const when = moment(modifiedAt).fromNow();

  return (
    <div className="atlas-ws-field">
      <p className="atlas-help">{user ? `${user.username}, ${when}` : when}</p>
      <p className="atlas-ws-version">
        {isLong && !expanded ? truncate(prompt, MAX_PROMPT_LENGTH) : prompt}
      </p>
      <div className="atlas-set-actions">
        <button
          type="button"
          className="atlas-btn"
          onClick={onRestore}
          aria-label={`Use the version from ${when}`}
        >
          Use this version
        </button>
        {isLong && (
          <button
            type="button"
            className="atlas-btn"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? "Show less" : "Show all"}
          </button>
        )}
        <button
          type="button"
          className="atlas-btn"
          onClick={onDelete}
          aria-label={`Delete the version from ${when}`}
        >
          Delete
        </button>
      </div>
    </div>
  );
}
