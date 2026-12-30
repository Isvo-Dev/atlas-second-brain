import React from "react";
import { clock, dateText, resultText } from "./meetings.mjs";

/** Who said it, when, and in which meeting. A click opens the line. */
export function LineButton({
  quote,
  place,
  title = "",
  onOpen,
  words = false,
}) {
  if (!quote) return null;
  return (
    <button
      type="button"
      className="atlas-line-btn"
      onClick={() => onOpen(place.meeting, place.line)}
      data-testid="atlas-meetings-line"
      title={quote.text}
    >
      {words && <q dir="auto">{quote.text}</q>}
      <span className="atlas-line-who">
        {title && <span>{title}</span>}
        <strong>{quote.who ?? "Speaker not named"}</strong>
        {quote.at !== null && <time>{clock(quote.at)}</time>}
      </span>
    </button>
  );
}

const TONE = {
  changed: "is-changed",
  done: "is-done",
  answered: "is-done",
  confirmed: "is-done",
  "still open": "is-open",
};

/** What became of a note, with the later line it stands on. */
export function Outcome({ note, titles, quotes, onOpen }) {
  const text = resultText(note);
  if (!text) return null;
  const { at } = note;
  return (
    <div className="atlas-outcome">
      <span className={`atlas-outcome-mark ${TONE[note.result] ?? ""}`}>
        {text}
      </span>
      {at && (
        <LineButton
          quote={quotes[`${at.meeting}|${at.line}`]}
          place={at}
          title={`${titles[at.meeting].title}, ${dateText(titles[at.meeting].date)}`}
          onOpen={onOpen}
          words
        />
      )}
    </div>
  );
}

export function Section({ title, note, children, testid }) {
  const items = React.Children.toArray(children);
  return (
    <section className="atlas-meetings-section" data-testid={testid}>
      <h3 className="atlas-section-title">{title}</h3>
      {note && <p className="atlas-help">{note}</p>}
      {items}
    </section>
  );
}
