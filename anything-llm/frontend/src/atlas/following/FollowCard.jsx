import { useId, useState } from "react";
import {
  Article,
  CircleNotch,
  Microphone,
  YoutubeLogo,
} from "@phosphor-icons/react";
import {
  KINDS,
  dayOf,
  lengthOf,
  lookedAt,
  pieceAction,
  pieceNote,
} from "./followText.mjs";

const ICONS = { youtube: YoutubeLogo, podcast: Microphone };
const ACTIONS = { open: "Open", add: "Add", again: "Try again" };
const FEW = 5;

/** One channel, podcast or newsletter with what came from it. */
export default function FollowCard({ follow, now, actions }) {
  const id = useId();
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState("");
  const Icon = ICONS[follow.kind] ?? Article;
  const pieces = all ? follow.pieces : follow.pieces.slice(0, FEW);
  const more = follow.pieces.length - pieces.length;

  async function run(name, action) {
    setBusy(name);
    try {
      await action();
    } finally {
      setBusy("");
    }
  }

  const looking = follow.looking || busy === "look";

  return (
    <section
      className="atlas-card"
      aria-labelledby={`${id}-name`}
      data-testid="atlas-follow-card"
    >
      <div className="atlas-follow-head">
        <Icon size={24} aria-hidden="true" />
        <div className="atlas-follow-name">
          <h2 id={`${id}-name`} className="atlas-card-title" dir="auto">
            {follow.name}
            {follow.newCount > 0 && (
              <span className="atlas-badge is-emerald">
                {follow.newCount} new
              </span>
            )}
            {follow.paused && <span className="atlas-badge">Paused</span>}
          </h2>
          <p className="atlas-meta">
            {KINDS[follow.kind].label} · to {follow.workspace.name} ·{" "}
            <span data-testid="atlas-follow-looked">
              {lookedAt(follow, now)}
            </span>
          </p>
        </div>
        <div className="atlas-follow-actions">
          <button
            type="button"
            className="atlas-btn atlas-btn-subtle"
            disabled={looking}
            onClick={() => run("look", () => actions.look(follow))}
            data-testid="atlas-follow-now"
          >
            {looking && <CircleNotch size={14} className="animate-spin" />}
            {looking ? "Looking" : "Look now"}
          </button>
          <button
            type="button"
            className="atlas-btn atlas-btn-quiet"
            disabled={Boolean(busy)}
            onClick={() =>
              run("pause", () =>
                actions.change(follow, { paused: !follow.paused })
              )
            }
            data-testid="atlas-follow-pause"
          >
            {follow.paused ? "Go on" : "Pause"}
          </button>
          <button
            type="button"
            className="atlas-btn atlas-btn-quiet"
            disabled={Boolean(busy)}
            onClick={() => run("stop", () => actions.stop(follow))}
            data-testid="atlas-follow-stop"
          >
            Stop following
          </button>
        </div>
      </div>

      {follow.problem && (
        <p
          className="atlas-notice atlas-follow-problem"
          role="status"
          data-testid="atlas-follow-trouble"
        >
          {follow.problem}
          {!follow.paused && " Atlas looks again by itself."}
        </p>
      )}
      {follow.notice && <p className="atlas-notice">{follow.notice}</p>}

      {follow.pieces.length === 0 ? (
        <p className="atlas-help">Nothing new since you follow this.</p>
      ) : (
        <ul className="atlas-follow-pieces">
          {pieces.map((piece) => (
            <Piece
              key={piece.key}
              piece={piece}
              now={now}
              onAction={(action) => actions.piece(follow, piece, action)}
            />
          ))}
        </ul>
      )}

      <div className="atlas-follow-foot">
        <label className="atlas-follow-check">
          <input
            type="checkbox"
            checked={follow.auto}
            disabled={Boolean(busy)}
            onChange={(e) =>
              run("auto", () =>
                actions.change(follow, { auto: e.target.checked })
              )
            }
          />
          <span>Add new pieces by itself</span>
        </label>
        {(more > 0 || all) && (
          <button
            type="button"
            className="atlas-btn atlas-btn-quiet"
            onClick={() => setAll(!all)}
          >
            {all ? "Show fewer" : `Show ${more} more`}
          </button>
        )}
        {follow.newCount > 0 && (
          <button
            type="button"
            className="atlas-btn atlas-btn-quiet"
            onClick={() => run("seen", () => actions.seen(follow))}
          >
            Mark all as seen
          </button>
        )}
      </div>
    </section>
  );
}

function Piece({ piece, now, onAction }) {
  const note = pieceNote(piece, now);
  const action = pieceAction(piece, now);
  const working = piece.state === "adding" || piece.summing;
  return (
    <li data-testid="atlas-follow-piece" data-state={piece.state}>
      <div className="atlas-follow-piece">
        <p className="atlas-follow-title" dir="auto">
          {piece.isNew && <span className="atlas-badge is-emerald">New</span>}
          {piece.title}
        </p>
        <p className="atlas-meta">
          {[dayOf(piece.published), piece.author, lengthOf(piece.seconds)]
            .filter(Boolean)
            .join(" · ")}
        </p>
        {note && (
          <p className="atlas-meta atlas-follow-note">
            {working && <CircleNotch size={13} className="animate-spin" />}
            {note}
          </p>
        )}
        {piece.state === "adding" && piece.progress > 0 && (
          <progress aria-label="Progress" value={piece.progress} />
        )}
        {piece.summary && (
          <p className="atlas-follow-summary" dir="auto">
            {piece.summary}
          </p>
        )}
      </div>
      {action && (
        <button
          type="button"
          className="atlas-btn"
          aria-label={`${ACTIONS[action]}: ${piece.title}`}
          onClick={() => onAction(action)}
          data-testid={`atlas-follow-${action}`}
        >
          {ACTIONS[action]}
        </button>
      )}
    </li>
  );
}
