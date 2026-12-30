import React, { useId, useState } from "react";
import { CircleNotch, X } from "@phosphor-icons/react";
import MeetingsAPI from "./meetingsApi";
import { LineButton } from "./parts";
import { answerLimits, count, dateText } from "./meetings.mjs";

const EXAMPLES = [
  "What did we decide?",
  "Which tasks are still open?",
  "Which decisions changed?",
];

function Answer({ answer, onOpen, onClose }) {
  const names = answer.asked.map(({ title }) => title);
  const titleOf = Object.fromEntries(
    answer.asked.map(({ id, title, date }) => [
      id,
      answer.asked.length > 1 ? `${title}, ${dateText(date)}` : "",
    ])
  );
  return (
    <article
      className="atlas-meetings-answer"
      data-testid="atlas-meetings-answer"
    >
      <header>
        <h3 dir="auto">{answer.question}</h3>
        <button
          type="button"
          className="atlas-btn atlas-btn-quiet"
          onClick={onClose}
          aria-label="Close this answer"
        >
          <X size={14} />
        </button>
      </header>
      {answer.found ? (
        <ul>
          {answer.points.map(({ text, lines }, i) => (
            <li key={i}>
              <p dir="auto">{text}</p>
              <div className="atlas-line-list">
                {lines.map((place) => (
                  <LineButton
                    key={`${place.meeting}|${place.line}`}
                    quote={answer.quotes[`${place.meeting}|${place.line}`]}
                    place={place}
                    title={titleOf[place.meeting]}
                    onOpen={onOpen}
                  />
                ))}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p>
          {answer.none ?? "Atlas did not find an answer to this"} in{" "}
          {names.length === 1 ? "this meeting" : "these meetings"}.
        </p>
      )}
      <p className="atlas-meta">
        Asked:{" "}
        {names.length > 3 ? count(names.length, "meeting") : names.join("; ")}.
        {answer.fromNotes && " Taken from the notes of these meetings."}
        {answer.open &&
          " Open means that Atlas found no later line that settles it, so check before you rely on it."}
        {answer.left > 0 &&
          ` ${count(answer.left, "sentence was", "sentences were")} left out, because no line says it.`}
        {answerLimits(answer).map((text) => ` ${text}`)}
      </p>
    </article>
  );
}

/** One box for a question about one meeting, some, or all. It always says which. */
export default function AskMeetings({ slug, scope, hasTicks, onAll, onOpen }) {
  const id = useId();
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [answers, setAnswers] = useState([]);

  async function ask(words) {
    const asked = words.trim();
    if (!asked || busy) return;
    setBusy(`Reading ${scope.text}`);
    setError("");
    try {
      const answer = await MeetingsAPI.ask(slug, asked, scope.ids);
      setAnswers((now) =>
        [{ ...answer, key: Date.now() }, ...now].slice(0, 20)
      );
      setQuestion("");
    } catch (failure) {
      setError(failure.message);
    }
    setBusy("");
  }

  return (
    <div className="atlas-meetings-ask">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          ask(question);
        }}
      >
        <label htmlFor={`${id}-q`} className="atlas-field-label">
          <span data-testid="atlas-meetings-scope">
            Ask about <strong dir="auto">{scope.text}</strong>
          </span>
          {scope.ids && (
            <button
              type="button"
              className="atlas-btn atlas-btn-quiet"
              onClick={onAll}
            >
              {hasTicks ? "Untick, ask all" : "Ask all meetings"}
            </button>
          )}
        </label>
        <div className="atlas-meetings-ask-row">
          <input
            id={`${id}-q`}
            type="text"
            className="atlas-input"
            value={question}
            maxLength={1000}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Who said what, and when?"
            autoComplete="off"
            data-testid="atlas-meetings-question"
          />
          <button
            type="submit"
            className="atlas-btn atlas-btn-primary"
            disabled={Boolean(busy) || !question.trim()}
            data-testid="atlas-meetings-ask"
          >
            Ask
          </button>
        </div>
      </form>
      {!answers.length && !busy && (
        <div className="atlas-meetings-examples">
          {EXAMPLES.map((example) => (
            <button
              key={example}
              type="button"
              className="atlas-btn atlas-btn-subtle"
              onClick={() => ask(example)}
            >
              {example}
            </button>
          ))}
        </div>
      )}
      <div aria-live="polite">
        {busy && (
          <p className="atlas-meta atlas-meetings-busy" role="status">
            <CircleNotch size={14} className="animate-spin" /> {busy}
          </p>
        )}
        {error && (
          <div className="atlas-notice" role="alert">
            {error}
          </div>
        )}
        {answers.map((answer) => (
          <Answer
            key={answer.key}
            answer={answer}
            onOpen={onOpen}
            onClose={() =>
              setAnswers((now) => now.filter(({ key }) => key !== answer.key))
            }
          />
        ))}
      </div>
    </div>
  );
}
