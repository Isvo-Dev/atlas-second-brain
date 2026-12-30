import React, { useCallback, useEffect, useRef, useState } from "react";
import { Plus } from "@phosphor-icons/react";
import { useAtlas } from "../AtlasContext";
import AddMeetings from "./AddMeetings";
import AskMeetings from "./AskMeetings";
import Connections from "./Connections";
import MeetingPage from "./MeetingPage";
import MeetingsAPI from "./meetingsApi";
import { aboutMeeting, askScope, stateText } from "./meetings.mjs";
import "./meetings.css";

const WORKING = ["waiting", "reading"];

/** The meetings of one workspace. The page starts again when another workspace opens (see its key). */
export default function MeetingsView({ workspace }) {
  const { slug, name } = workspace;
  const { refreshWorkspaceDocsMeta } = useAtlas();
  const [list, setList] = useState(null);
  const [error, setError] = useState("");
  const [ticked, setTicked] = useState([]);
  const [place, setPlace] = useState(null); // { id, target: { line } | null }
  const [adding, setAdding] = useState(false);
  const mainRef = useRef(null);

  const load = useCallback(async () => {
    try {
      const news = await MeetingsAPI.list(slug);
      setList(news);
      // A deleted meeting cannot stay ticked.
      const here = news.meetings.map(({ id }) => id);
      setTicked((now) => {
        const left = now.filter((id) => here.includes(id));
        return left.length === now.length ? now : left;
      });
      setError("");
    } catch (failure) {
      setError(failure.message);
    }
  }, [slug]);
  useEffect(() => {
    load();
  }, [load]);

  const meetings = list?.meetings ?? [];
  const working =
    list?.comparing || meetings.some(({ state }) => WORKING.includes(state));
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(load, 2000);
    return () => clearInterval(timer);
  }, [working, load]);

  // What the right side shows is only read again when something came in.
  const version = JSON.stringify([
    list?.comparing,
    meetings.map(({ id, title, date, seconds, people, state }) => [
      id,
      title,
      date,
      seconds,
      people,
      state,
    ]),
  ]);

  const changed = () => {
    load();
    refreshWorkspaceDocsMeta(slug);
  };
  const open = (id, line = null) => {
    setPlace({ id, target: line === null ? null : { line } });
    if (line === null) mainRef.current?.scrollTo({ top: 0 });
  };
  const scope = askScope({ meetings, ticked, openId: place?.id });
  const allTicked = meetings.length > 0 && ticked.length === meetings.length;

  if (!list)
    return (
      <div className="atlas-meetings is-empty">
        {error ? (
          <div className="atlas-notice" role="alert">
            {error}
            <button type="button" className="atlas-btn" onClick={load}>
              Try again
            </button>
          </div>
        ) : (
          <p className="atlas-help">Loading the meetings</p>
        )}
      </div>
    );

  const dialog = adding && (
    <AddMeetings
      slug={slug}
      workspaceName={name}
      onAdded={changed}
      onClose={() => setAdding(false)}
    />
  );
  const addButton = (
    <button
      type="button"
      className="atlas-btn atlas-btn-primary"
      onClick={() => setAdding(true)}
      data-testid="atlas-meetings-add"
    >
      <Plus size={14} weight="bold" /> Add meetings
    </button>
  );

  if (!meetings.length)
    return (
      <div className="atlas-meetings is-empty" data-testid="atlas-meetings">
        <h2 className="atlas-page-title">Meetings</h2>
        <p className="atlas-help">
          Add the transcripts of your meetings. Atlas finds decisions, actions
          and open questions, shows what changed from one meeting to the next,
          and answers your questions with the speaker and the time.
        </p>
        {addButton}
        {dialog}
      </div>
    );

  return (
    <div className="atlas-meetings" data-testid="atlas-meetings">
      <aside className="atlas-meetings-list" aria-label="Meetings">
        <div className="atlas-meetings-list-head">{addButton}</div>
        <label className="atlas-meetings-all">
          <input
            type="checkbox"
            checked={allTicked}
            ref={(box) => {
              if (box) box.indeterminate = ticked.length > 0 && !allTicked;
            }}
            onChange={() =>
              setTicked(allTicked ? [] : meetings.map(({ id }) => id))
            }
          />
          <span className="atlas-meta">
            {ticked.length
              ? `${ticked.length} ticked`
              : "Tick to ask only some"}
          </span>
        </label>
        {error && (
          <p className="atlas-meta" role="alert">
            {error}
          </p>
        )}
        <ul>
          {meetings.map((meeting) => (
            <li
              key={meeting.id}
              className={place?.id === meeting.id ? "is-open" : ""}
            >
              <input
                type="checkbox"
                aria-label={`Ask ${meeting.title}`}
                checked={ticked.includes(meeting.id)}
                onChange={() =>
                  setTicked(
                    ticked.includes(meeting.id)
                      ? ticked.filter((id) => id !== meeting.id)
                      : [...ticked, meeting.id]
                  )
                }
                data-testid="atlas-meetings-tick"
              />
              <button
                type="button"
                aria-current={place?.id === meeting.id ? "true" : undefined}
                onClick={() => open(meeting.id)}
                data-testid="atlas-meetings-row"
              >
                <strong dir="auto">{meeting.title}</strong>
                <span className="atlas-meta">{aboutMeeting(meeting)}</span>
                <span className="atlas-meta">{stateText(meeting)}</span>
              </button>
            </li>
          ))}
        </ul>
      </aside>
      <div className="atlas-meetings-main" ref={mainRef}>
        <AskMeetings
          slug={slug}
          scope={scope}
          hasTicks={ticked.length > 0}
          onAll={() => {
            setTicked([]);
            if (!ticked.length) setPlace(null);
          }}
          onOpen={open}
        />
        {place ? (
          <MeetingPage
            slug={slug}
            id={place.id}
            target={place.target}
            version={version}
            onOpen={open}
            onBack={() => setPlace(null)}
            onChanged={changed}
          />
        ) : (
          <Connections
            slug={slug}
            version={version}
            comparing={list.comparing}
            onOpen={open}
          />
        )}
      </div>
      {dialog}
    </div>
  );
}
