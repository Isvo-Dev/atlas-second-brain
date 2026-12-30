import React, { useEffect, useId, useRef, useState } from "react";
import { ArrowLeft, PencilSimple, Trash } from "@phosphor-icons/react";
import MeetingsAPI from "./meetingsApi";
import { LineButton, Outcome, Section } from "./parts";
import {
  aboutMeeting,
  clock,
  count,
  dueText,
  missingText,
  personIndex,
  stateText,
} from "./meetings.mjs";

/** Title, date, length and the names of the speakers. */
function Corrections({ meeting, onSave, onCancel }) {
  const id = useId();
  const [title, setTitle] = useState(meeting.title);
  const [date, setDate] = useState(meeting.date ?? "");
  const [minutes, setMinutes] = useState(
    meeting.seconds ? String(Math.round(meeting.seconds / 60)) : ""
  );
  const [names, setNames] = useState(meeting.people);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await onSave({
        title,
        date: date || null,
        minutes: minutes === "" ? 0 : Number(minutes),
        names: meeting.people
          .map((from, i) => ({ from, to: names[i] }))
          .filter(({ from, to }) => from !== to),
      });
    } catch (failure) {
      setError(failure.message);
      setBusy(false);
    }
  }

  return (
    <form
      className="atlas-card atlas-meetings-edit"
      onSubmit={save}
      data-testid="atlas-meetings-edit"
    >
      <label htmlFor={`${id}-t`} className="atlas-field-label">
        Title
        <input
          id={`${id}-t`}
          className="atlas-input"
          value={title}
          required
          onChange={(e) => setTitle(e.target.value)}
          autoFocus
        />
      </label>
      <label htmlFor={`${id}-d`} className="atlas-field-label">
        Date
        <input
          id={`${id}-d`}
          type="date"
          className="atlas-input"
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
      </label>
      <label htmlFor={`${id}-m`} className="atlas-field-label">
        Length in minutes
        <input
          id={`${id}-m`}
          type="number"
          min="0"
          max="1440"
          className="atlas-input"
          value={minutes}
          onChange={(e) => setMinutes(e.target.value)}
        />
      </label>
      {meeting.people.length > 0 && (
        <fieldset>
          <legend className="atlas-field-label">People</legend>
          {meeting.people.map((person, i) => (
            <input
              key={person}
              className="atlas-input"
              aria-label={`Name of ${person}`}
              value={names[i]}
              required
              onChange={(e) =>
                setNames(names.map((n, at) => (at === i ? e.target.value : n)))
              }
            />
          ))}
        </fieldset>
      )}
      {error && (
        <div className="atlas-notice" role="alert">
          {error}
        </div>
      )}
      <div className="atlas-meetings-actions">
        <button
          type="submit"
          className="atlas-btn atlas-btn-primary"
          disabled={busy}
        >
          {busy ? "Saving" : "Save"}
        </button>
        <button
          type="button"
          className="atlas-btn"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

function Notes({ meeting, onOpen }) {
  const { notes, lines, titles, quotes } = meeting;
  const groups = [
    ["decisions", "Decisions", "No decision was found in this meeting."],
    ["actions", "Actions", "No action was found in this meeting."],
    ["questions", "Open questions", "No open question was found."],
  ];
  return groups.map(([kind, title, none]) => {
    const own = notes.filter((note) => note.kind === kind);
    return (
      <Section key={kind} title={title} testid={`atlas-meetings-${kind}`}>
        {own.length === 0 && <p className="atlas-help">{none}</p>}
        {own.length > 0 && (
          <ul className="atlas-note-list">
            {own.map((note) => (
              <li key={note.line}>
                <p dir="auto">
                  {kind === "actions" && (
                    <strong>{note.who ?? "Nobody named"}: </strong>
                  )}
                  {note.text}
                </p>
                {note.due && (
                  <p className="atlas-meta">
                    When: {dueText(note.due, meeting.date)}
                  </p>
                )}
                <LineButton
                  quote={lines[note.line]}
                  place={{ meeting: meeting.id, line: note.line }}
                  onOpen={onOpen}
                />
                <Outcome
                  note={note}
                  titles={titles}
                  quotes={quotes}
                  onOpen={onOpen}
                />
              </li>
            ))}
          </ul>
        )}
      </Section>
    );
  });
}

/** One meeting: what it came to, and every line that was said. */
export default function MeetingPage({
  slug,
  id,
  target,
  version,
  onOpen,
  onBack,
  onChanged,
}) {
  const [meeting, setMeeting] = useState(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState(false);
  const linesRef = useRef(null);

  // `version` changes when the list says that something is new.
  useEffect(() => {
    let current = true;
    MeetingsAPI.open(slug, id).then(
      (found) => current && (setMeeting(found), setError("")),
      (failure) => current && setError(failure.message)
    );
    return () => {
      current = false;
    };
  }, [slug, id, version]);

  useEffect(() => {
    setMeeting(null);
    setEditing(false);
    setAsking(false);
  }, [id]);

  const loaded = meeting?.id === id;
  useEffect(() => {
    if (!loaded || !target) return;
    const line = linesRef.current?.querySelector(
      `[data-line="${target.line}"]`
    );
    line?.scrollIntoView({ block: "center" });
    line?.focus({ preventScroll: true });
  }, [loaded, target]);

  if (error)
    return (
      <div className="atlas-notice" role="alert">
        {error}
        <button type="button" className="atlas-btn" onClick={onBack}>
          Back
        </button>
      </div>
    );
  if (!loaded) return <p className="atlas-help">Opening the meeting</p>;

  async function save(changes) {
    await MeetingsAPI.correct(slug, id, changes);
    setEditing(false);
    onChanged();
  }

  async function remove() {
    try {
      await MeetingsAPI.remove(slug, id);
      onChanged();
      onBack();
    } catch (failure) {
      setAsking(false);
      setError(failure.message);
    }
  }

  return (
    <div data-testid="atlas-meeting-page">
      <header className="atlas-meetings-head">
        <button
          type="button"
          className="atlas-btn atlas-btn-quiet"
          onClick={onBack}
        >
          <ArrowLeft size={14} /> All meetings
        </button>
        <h2 className="atlas-page-title" dir="auto">
          {meeting.title}
        </h2>
        <p className="atlas-meta">{aboutMeeting(meeting)}</p>
        <p className="atlas-meta" dir="auto">
          {meeting.people.join(", ")}
          {meeting.people.length > 0 && meeting.unnamed > 0 && "."}
          {meeting.unnamed > 0 &&
            ` ${count(meeting.unnamed, "line has", "lines have")} no name in the file.`}
        </p>
        {!editing && !asking && (
          <div className="atlas-meetings-actions">
            <button
              type="button"
              className="atlas-btn"
              onClick={() => setEditing(true)}
              data-testid="atlas-meetings-correct"
            >
              <PencilSimple size={14} /> Correct details
            </button>
            <button
              type="button"
              className="atlas-btn atlas-btn-quiet"
              onClick={() => setAsking(true)}
            >
              <Trash size={14} /> Delete
            </button>
          </div>
        )}
        {asking && (
          <div
            className="atlas-notice"
            role="alertdialog"
            aria-label="Delete this meeting"
          >
            <span>
              Delete this meeting, its transcript and its notes? This cannot be
              undone.
            </span>
            <button type="button" className="atlas-btn" onClick={remove}>
              Delete meeting
            </button>
            <button
              type="button"
              className="atlas-btn"
              onClick={() => setAsking(false)}
              autoFocus
            >
              Keep it
            </button>
          </div>
        )}
      </header>
      {editing && (
        <Corrections
          meeting={meeting}
          onSave={save}
          onCancel={() => setEditing(false)}
        />
      )}
      <div className="atlas-meeting-columns">
        <div>
          {meeting.state === "ready" ? (
            <>
              {meeting.missing?.length > 0 && (
                <div className="atlas-notice" role="status">
                  <span>{missingText(meeting.missing)}</span>
                </div>
              )}
              <Notes meeting={meeting} onOpen={onOpen} />
            </>
          ) : (
            <div className="atlas-notice" role="status">
              <span>
                {stateText(meeting)}
                {meeting.state !== "failed" &&
                  ". The transcript can be read already."}
              </span>
              {meeting.state === "failed" && (
                <button
                  type="button"
                  className="atlas-btn"
                  onClick={() =>
                    MeetingsAPI.readAgain(slug, id).then(onChanged)
                  }
                >
                  Try again
                </button>
              )}
            </div>
          )}
        </div>
        <Section title="Transcript" testid="atlas-meetings-transcript">
          <ol className="atlas-transcript" ref={linesRef}>
            {meeting.lines.map(({ at, who, text }, line) => (
              <li
                key={line}
                data-line={line}
                tabIndex={-1}
                className={target?.line === line ? "is-target" : ""}
              >
                <time>{at === null ? "" : clock(at)}</time>
                <div>
                  <strong data-person={personIndex(who, meeting.people)}>
                    {who ?? "Speaker not named"}
                  </strong>
                  <p dir="auto">{text}</p>
                </div>
              </li>
            ))}
          </ol>
        </Section>
      </div>
    </div>
  );
}
