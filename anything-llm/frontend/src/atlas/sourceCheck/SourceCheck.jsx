import React, { useEffect, useId, useRef, useState } from "react";
import { ArrowSquareOut, CircleNotch, ListChecks } from "@phosphor-icons/react";
import {
  LIMITS,
  agreementWords,
  groupsOf,
  headline,
  placeWords,
  remarks,
} from "./checkWords.mjs";
import "./sourceCheck.css";

const SHOWN_AT_ONCE = 20;

/** Starts the check, and stops it while it runs. */
export function SourceCheckButton({ check, className }) {
  const isRunning = check.phase === "running";
  return (
    <button
      type="button"
      className={className}
      onClick={isRunning ? check.cancel : check.start}
      title={
        isRunning
          ? "Stop the check"
          : "See whether the quotations of this text are in its sources"
      }
      data-testid="atlas-check-sources"
    >
      {isRunning ? (
        <CircleNotch size={15} className="animate-spin" aria-hidden="true" />
      ) : (
        <ListChecks size={15} aria-hidden="true" />
      )}
      <span>{isRunning ? "Stop checking" : "Check sources"}</span>
    </button>
  );
}

/**
 * What the check found, under the report.
 * @param {(docId: string, passage: object) => void} onOpen - opens a source at a passage
 */
export function SourceCheckResults({ check, onOpen }) {
  const titleId = useId();
  const boxRef = useRef(null);
  const { phase, result, error } = check;

  // The report can be long, so its result is brought into view.
  useEffect(() => {
    if (phase !== "idle") boxRef.current?.scrollIntoView?.({ block: "start" });
  }, [phase]);

  if (phase === "idle") return null;
  return (
    <section
      ref={boxRef}
      className="atlas-check"
      aria-labelledby={titleId}
      data-testid="atlas-check-results"
    >
      <h3 id={titleId} className="atlas-section-title">
        Source check
      </h3>
      <p role="status" className="atlas-check-headline">
        {phase === "running" && "Comparing this text with your sources…"}
        {phase === "stopped" && "The check was stopped. Nothing was kept."}
        {phase === "failed" && error}
        {phase === "done" && headline(result)}
      </p>
      {phase === "done" && <Findings result={result} onOpen={onOpen} />}
      <p className="atlas-meta">{LIMITS}</p>
    </section>
  );
}

function Findings({ result, onOpen }) {
  return (
    <>
      {remarks(result).map((remark) => (
        <p key={remark} className="atlas-help" dir="auto">
          {remark}
        </p>
      ))}
      {groupsOf(result).map((group) => (
        <Group key={group.id} group={group} onOpen={onOpen} />
      ))}
      {result.agreement.length > 0 && (
        <details className="atlas-check-group" open>
          <summary>
            Sources that are not independent ({result.agreement.length})
          </summary>
          <ul>
            {result.agreement.slice(0, SHOWN_AT_ONCE).map((entry, i) => (
              <li key={i} className="atlas-check-item">
                <p dir="auto">{entry.sentence}</p>
                <p className="atlas-help" dir="auto">
                  {agreementWords(entry)}
                </p>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

function Group({ group, onOpen }) {
  const [shown, setShown] = useState(SHOWN_AT_ONCE);
  const rest = group.items.length - shown;
  return (
    <details
      className={`atlas-check-group is-${group.id}`}
      open={group.open}
      data-testid={`atlas-check-${group.id}`}
    >
      <summary>
        {group.title} ({group.items.length})
      </summary>
      <ul>
        {group.items.slice(0, shown).map((item, i) => (
          <Finding key={i} item={item} onOpen={onOpen} />
        ))}
      </ul>
      {rest > 0 && (
        <button
          type="button"
          className="atlas-btn atlas-btn-quiet"
          onClick={() => setShown(shown + SHOWN_AT_ONCE)}
        >
          Show {Math.min(rest, SHOWN_AT_ONCE)} more of {rest}
        </button>
      )}
    </details>
  );
}

function Finding({ item, onOpen }) {
  const { sentence, marker, note, changes, passage, docId, title } = item;
  const place = placeWords(passage);
  return (
    <li className="atlas-check-item">
      <p dir="auto">
        {item.uncited ? `“${sentence}”` : sentence}{" "}
        {marker && <span className="atlas-meta">{shortMarker(marker)}</span>}
      </p>
      {changes?.map((change, i) => (
        <dl key={i} className="atlas-check-changes">
          <dt>In this text</dt>
          <dd dir="auto">
            <Marked parts={change.report} />
          </dd>
          <dt>In the source</dt>
          <dd dir="auto">
            <Marked parts={change.source} />
          </dd>
        </dl>
      ))}
      {note && (
        <p className="atlas-help" dir="auto">
          {note}
        </p>
      )}
      {docId && item.status !== "unreadable" && (
        <>
          {passage && !changes && (
            <blockquote dir="auto" className="atlas-check-passage">
              {passage.text}
            </blockquote>
          )}
          <button
            type="button"
            className="atlas-btn"
            onClick={() => onOpen(docId, passage)}
            data-testid="atlas-check-open"
          >
            <ArrowSquareOut size={14} aria-hidden="true" />
            <span dir="auto">
              Open {title}
              {item.isNote ? " (a note)" : ""}
              {place && `, ${place}`}
            </span>
          </button>
        </>
      )}
    </li>
  );
}

/** A link as a citation can be very long. */
const shortMarker = (marker) =>
  marker.length > 60 ? `${marker.slice(0, 60)}…` : marker;

const Marked = ({ parts }) =>
  parts.map(({ text, differs }, i) =>
    differs ? <mark key={i}>{text}</mark> : <span key={i}>{text}</span>
  );
