import React, { useState } from "react";
import {
  ArrowElbowDownRight,
  ArrowSquareOut,
  CircleNotch,
  PaperPlaneRight,
  Sparkle,
} from "@phosphor-icons/react";
import {
  gapText,
  isBusy,
  placeLabel,
  placeOf,
  stepText,
  watchAt,
} from "./digestText.mjs";
import "./digest.css";

function Points({ points, onGo, webAddress }) {
  return (
    <ul className="av-digest-points">
      {points.map((point, i) => {
        const label = placeLabel(point);
        const watch = watchAt(webAddress, point.moment);
        return (
          <li key={i}>
            <span dir="auto">{point.text}</span>
            <span className="av-digest-places">
              <button
                type="button"
                className="av-digest-place"
                onClick={() => onGo(placeOf(point))}
                title={`“${point.quote}”`}
                data-testid="atlas-digest-place"
              >
                {label ?? "Show in the text"}
              </button>
              {watch && (
                <a
                  className="av-digest-place"
                  href={watch}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Watch <ArrowSquareOut size={13} aria-hidden="true" />
                </a>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function Progress({ digest, onStop }) {
  return (
    <div className="av-digest-progress" data-testid="atlas-digest-progress">
      <p>
        <CircleNotch size={14} className="animate-spin" aria-hidden="true" />{" "}
        {stepText(digest)}
      </p>
      <progress aria-label="Progress" value={digest.progress ?? undefined} />
      <button type="button" className="av-btn" onClick={onStop}>
        Stop
      </button>
    </div>
  );
}

/** Questions that only this source answers. */
function AskBox({ questions, onAsk }) {
  const [question, setQuestion] = useState("");
  return (
    <section className="av-digest-ask" aria-labelledby="av-digest-ask-title">
      <h3 id="av-digest-ask-title">Ask this source</h3>
      <p className="atlas-help">Atlas answers from this source only.</p>
      {questions.length > 0 && (
        <ul>
          {questions.map((suggestion) => (
            <li key={suggestion}>
              <button
                type="button"
                className="av-digest-question"
                onClick={() => onAsk(suggestion)}
                data-testid="atlas-digest-question"
              >
                <ArrowElbowDownRight size={15} aria-hidden="true" />
                <span dir="auto">{suggestion}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (question.trim()) onAsk(question.trim());
        }}
      >
        <input
          type="text"
          className="av-input"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Your question"
          aria-label="Your question about this source"
          dir="auto"
          data-testid="atlas-digest-ask"
        />
        <button
          type="submit"
          className="av-btn av-btn-primary"
          disabled={!question.trim()}
          aria-label="Ask"
          data-testid="atlas-digest-send"
        >
          <PaperPlaneRight size={15} weight="fill" aria-hidden="true" />
        </button>
      </form>
    </section>
  );
}

/** Whether the summary needs its own column beside the source. */
export const hasDigest = (digest) =>
  Boolean(digest) &&
  (digest.state === "done" ||
    isBusy(digest.state) ||
    digest.allPoints.length > 0);

/** The offer above a source that has no summary yet. */
export function DigestOffer({ digest, error, onStart }) {
  if (!digest) return null;
  const failed = digest.state === "failed";
  return (
    <div className="av-digest-offer" data-testid="atlas-digest-offer">
      <p className="atlas-help" role={failed || error ? "alert" : undefined}>
        {error ||
          (failed
            ? digest.error
            : "Atlas can read all of this source and give you a summary with the main points.")}
      </p>
      <button
        type="button"
        className="av-btn av-btn-primary"
        onClick={() => onStart()}
        data-testid="atlas-digest-start"
      >
        <Sparkle size={14} weight="fill" aria-hidden="true" />{" "}
        {failed ? "Try again" : "Summarise"}
      </button>
    </div>
  );
}

/**
 * The summary of a source: a few sentences, the main points with their page or time, and a box for questions.
 * @param {(place: {page: number, at: object}) => void} props.onGo - opens the place of a point
 * @param {((question: string) => void)|null} props.onAsk
 */
export function SourceDigest({
  digest,
  error,
  start,
  stop,
  onGo,
  onAsk,
  webAddress,
}) {
  const [showAll, setShowAll] = useState(false);
  const { state, summary, firstLook, points, allPoints } = digest;
  const busy = isBusy(state);
  const isDone = state === "done";
  const gaps = gapText(digest);
  return (
    <aside
      className="av-digest"
      aria-label="Summary"
      data-testid="atlas-digest"
      data-state={state}
    >
      <h3>Summary</h3>
      {error && <p role="alert">{error}</p>}
      {digest.isOld && !busy && (
        <p className="av-digest-note">
          This source was changed after the summary was made.
        </p>
      )}
      {busy && <Progress digest={digest} onStop={stop} />}
      {["stopped", "failed"].includes(state) && (
        <div className="av-digest-note" role="status">
          <p>
            {state === "failed"
              ? digest.error
              : `The reading was stopped. Atlas read ${digest.readTo ?? "a part of this source"}.`}
          </p>
          <button
            type="button"
            className="av-btn av-btn-primary"
            onClick={() => start()}
            data-testid="atlas-digest-continue"
          >
            Go on reading
          </button>
        </div>
      )}
      {isDone && (
        <p
          className="av-digest-summary"
          dir="auto"
          data-testid="atlas-digest-summary"
        >
          {summary}
        </p>
      )}
      {!isDone && firstLook && (
        <>
          <p className="av-digest-label">
            So far{firstLook.upTo && `, from ${firstLook.upTo}`}
          </p>
          <p className="av-digest-summary" dir="auto">
            {firstLook.summary}
          </p>
        </>
      )}
      {!isDone && allPoints.length > 0 && (
        <>
          <h3>Points so far</h3>
          <Points points={allPoints} onGo={onGo} webAddress={webAddress} />
        </>
      )}
      {isDone && points.length > 0 && (
        <>
          <h3>Main points</h3>
          <Points points={points} onGo={onGo} webAddress={webAddress} />
        </>
      )}
      {isDone && allPoints.length > points.length && (
        <>
          <button
            type="button"
            className="av-btn"
            aria-expanded={showAll}
            onClick={() => setShowAll(!showAll)}
          >
            {showAll ? "Hide" : "Show"} all {allPoints.length} points in order
          </button>
          {showAll && (
            <Points points={allPoints} onGo={onGo} webAddress={webAddress} />
          )}
        </>
      )}
      {isDone && (
        <div className="av-digest-foot">
          <p className="atlas-help">
            {gaps} Written by the AI model on this computer. Each point has a
            passage in the source: open it when it matters.
          </p>
          <button
            type="button"
            className="av-btn"
            onClick={() => start(true)}
            data-testid="atlas-digest-again"
          >
            Make it again
          </button>
        </div>
      )}
      {(isDone || state === "stopped") && onAsk && (
        <AskBox questions={digest.questions} onAsk={onAsk} />
      )}
    </aside>
  );
}
