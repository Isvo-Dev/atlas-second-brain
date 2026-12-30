import React, { useEffect, useState } from "react";
import MeetingsAPI from "./meetingsApi";
import { LineButton, Outcome, Section } from "./parts";
import { count, dateText, dueText, groupNotes } from "./meetings.mjs";

/** What connects the meetings: changed decisions first, then what is still open, subjects and people. */
export default function Connections({ slug, version, comparing, onOpen }) {
  const [found, setFound] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let current = true;
    MeetingsAPI.connections(slug).then(
      (news) => current && (setFound(news), setError("")),
      (failure) => current && setError(failure.message)
    );
    return () => {
      current = false;
    };
  }, [slug, version]);

  if (error)
    return (
      <div className="atlas-notice" role="alert">
        {error}
      </div>
    );
  if (!found) return <p className="atlas-help">Loading the connections</p>;

  const { titles, quotes, undated, topics, people, sources } = found;
  const groups = groupNotes(found.notes);
  const nameOf = (id) => `${titles[id].title}, ${dateText(titles[id].date)}`;

  const list = (notes) => (
    <ul className="atlas-note-list">
      {notes.map((note) => (
        <li key={`${note.meeting}|${note.kind}|${note.line}`}>
          <p dir="auto">
            {note.kind === "actions" && (
              <strong>{note.who ?? "Nobody named"}: </strong>
            )}
            {note.text}
          </p>
          {note.due && (
            <p className="atlas-meta">
              When: {dueText(note.due, titles[note.meeting].date)}
            </p>
          )}
          <LineButton
            quote={quotes[`${note.meeting}|${note.line}`]}
            place={note}
            title={nameOf(note.meeting)}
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
  );

  return (
    <div data-testid="atlas-meetings-connections">
      {comparing && (
        <p className="atlas-notice" role="status">
          Atlas is still comparing the meetings. More can appear here.
        </p>
      )}
      {undated.length > 0 && (
        <p className="atlas-notice">
          {count(undated.length, "meeting has", "meetings have")} no date. Atlas
          cannot tell what came later. Open the meeting and choose Correct
          details.
        </p>
      )}
      {groups.changed.length > 0 && (
        <Section title="Decisions that changed" testid="atlas-meetings-changed">
          {list(groups.changed)}
        </Section>
      )}
      {groups.openActions.length > 0 && (
        <Section
          title="Actions not known to be done"
          testid="atlas-meetings-open-actions"
        >
          {list(groups.openActions)}
        </Section>
      )}
      {groups.openQuestions.length > 0 && (
        <Section title="Questions without an answer">
          {list(groups.openQuestions)}
        </Section>
      )}
      {groups.decisions.length > 0 && (
        <Section title="Decisions that hold">{list(groups.decisions)}</Section>
      )}
      {(groups.doneActions.length > 0 || groups.answered.length > 0) && (
        <details className="atlas-meetings-section">
          <summary className="atlas-section-title">
            Done and answered (
            {groups.doneActions.length + groups.answered.length})
          </summary>
          {list([...groups.doneActions, ...groups.answered])}
        </details>
      )}
      {topics.length > 0 && (
        <Section
          title="Subjects in several meetings"
          testid="atlas-meetings-topics"
        >
          {topics.map(({ name, meetings, places }) => (
            <details key={name} className="atlas-topic">
              <summary>
                <strong>{name}</strong>{" "}
                <span className="atlas-meta">{count(meetings, "meeting")}</span>
              </summary>
              <div className="atlas-line-list is-stack">
                {places.map((place) => (
                  <LineButton
                    key={`${place.meeting}|${place.line}`}
                    quote={quotes[`${place.meeting}|${place.line}`]}
                    place={place}
                    title={nameOf(place.meeting)}
                    onOpen={onOpen}
                    words
                  />
                ))}
              </div>
            </details>
          ))}
        </Section>
      )}
      {people.length > 0 && (
        <Section title="People in several meetings">
          <ul className="atlas-people">
            {people.map(({ name, meetings }) => (
              <li key={name}>
                <strong>{name}</strong>{" "}
                <span className="atlas-meta">
                  {meetings
                    .map(({ meeting }) => titles[meeting].title)
                    .join(", ")}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {sources.length > 0 && (
        <Section title="Links with other sources">
          <ul className="atlas-people">
            {sources.map(({ meeting, title, name, reason }, i) => (
              <li key={i}>
                <strong dir="auto">{title}</strong>{" "}
                <span className="atlas-meta">
                  {name}, with {titles[meeting].title}. {reason}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {!found.notes.length && !topics.length && !comparing && (
        <p className="atlas-help">
          Nothing connects these meetings yet. Add a second meeting of the same
          project.
        </p>
      )}
    </div>
  );
}
