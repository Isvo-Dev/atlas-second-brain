// The topics of the source that is open in the reader. The model on this
// computer proposes them; a person can remove and add, and that stays.
import React, { useEffect, useId, useRef, useState } from "react";
import { useAtlas } from "../AtlasContext";
import AtlasAPI from "../api";

const POLL_MS = 3000;
// The same limits as on the server.
const MAX_CHARS = 40;
const MAX_TOPICS = 20;

export function SourceTopics({ workspaceSlug, filename }) {
  const { refreshWorkspaceDocsMeta } = useAtlas();
  const listId = useId();
  const inputRef = useRef(null);
  const [data, setData] = useState(null);
  const [draft, setDraft] = useState("");
  const lastChange = useRef(Promise.resolve());
  const [problem, setProblem] = useState("");
  const reading = data?.state === "reading";

  // The reader gives this a new key for another source, so nothing here can
  // show the topics of the source before it.
  useEffect(() => {
    let current = true;
    AtlasAPI.getTopics(workspaceSlug, filename)
      .then((answer) => current && setData(answer))
      .catch(() => {}); // Not a source of this workspace any more: no topics to show.
    return () => {
      current = false;
    };
  }, [workspaceSlug, filename]);

  useEffect(() => {
    if (!reading) return undefined;
    let current = true;
    const timer = setInterval(() => {
      AtlasAPI.getTopics(workspaceSlug, filename)
        .then((answer) => {
          if (!current || answer.state === "reading") return;
          setData(answer);
          refreshWorkspaceDocsMeta(workspaceSlug);
        })
        .catch(() => {});
    }, POLL_MS);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [reading, workspaceSlug, filename, refreshWorkspaceDocsMeta]);

  if (!data) return null;
  const { topics, state, canSuggest, known, notice } = data;

  // One after the other, so that the answer to the last one is what stays on
  // the screen.
  function change(send) {
    const run = async () => {
      setProblem("");
      try {
        setData(await send());
        refreshWorkspaceDocsMeta(workspaceSlug);
        return true;
      } catch {
        setProblem("The change was not saved. Try again.");
        return false;
      }
    };
    lastChange.current = lastChange.current.then(run);
    return lastChange.current;
  }
  const save = (one) =>
    change(() => AtlasAPI.changeTopics(workspaceSlug, filename, one));

  async function add(e) {
    e.preventDefault();
    const topic = draft.trim();
    if (!topic) return;
    setDraft("");
    // Not saved: give the words back, unless there are new ones.
    if (!(await save({ add: topic }))) setDraft((typed) => typed || topic);
  }

  function remove(topic) {
    // The button that has the focus goes away.
    inputRef.current?.focus();
    save({ remove: topic });
  }

  function suggest() {
    // This button goes away too.
    inputRef.current?.focus();
    change(() => AtlasAPI.suggestTopics(workspaceSlug, filename));
  }

  const status = reading
    ? "Atlas is finding topics."
    : problem ||
      (state === "failed" &&
        !topics.length &&
        "Atlas found no topics. The model on this computer may not be running.") ||
      (state === "nothing" && "Atlas found no topic that fits.") ||
      "";

  return (
    <section
      className="av-topics"
      aria-label="Topics"
      data-testid="atlas-topics"
    >
      <span className="atlas-meta" aria-hidden="true">
        Topics
      </span>
      {topics.length > 0 && (
        <ul className="av-topics-list">
          {topics.map((topic) => (
            <li key={topic} className="av-topic">
              <bdi>{topic}</bdi>
              <button
                type="button"
                aria-label={`Remove topic ${topic}`}
                title="Remove"
                onClick={() => remove(topic)}
              >
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}
      <span
        role="status"
        className="atlas-meta"
        data-testid="atlas-topics-status"
      >
        {status}
      </span>
      {notice && <p className="av-topics-notice">{notice}</p>}
      {canSuggest && !topics.length && ["none", "failed"].includes(state) && (
        <button
          type="button"
          className="av-btn"
          onClick={suggest}
          data-testid="atlas-topics-suggest"
        >
          {state === "failed" ? "Try again" : "Find topics"}
        </button>
      )}
      <form
        className="av-topics-add"
        onSubmit={add}
        hidden={topics.length >= MAX_TOPICS}
      >
        <input
          ref={inputRef}
          className="av-input"
          value={draft}
          maxLength={MAX_CHARS}
          list={listId}
          dir="auto"
          placeholder="Add a topic"
          aria-label="Add a topic"
          onChange={(e) => setDraft(e.target.value)}
          data-testid="atlas-topics-input"
        />
        <datalist id={listId}>
          {known
            .filter((topic) => !topics.includes(topic))
            .map((topic) => (
              <option key={topic} value={topic} />
            ))}
        </datalist>
        <button type="submit" className="av-btn" disabled={!draft.trim()}>
          Add
        </button>
      </form>
    </section>
  );
}
