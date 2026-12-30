import { Check } from "@phosphor-icons/react";
import "./answerProgress.css";

/** What Atlas does for the open question. A screen reader hears each step once. */
export default function AnswerProgress({ steps }) {
  return (
    <div
      className="atlas-progress"
      role="status"
      data-testid="atlas-answer-progress"
    >
      {steps.map(({ text, done }) => (
        <span key={text} data-done={done || undefined}>
          {done ? (
            <Check size={14} aria-hidden="true" />
          ) : (
            <i className="atlas-progress-dot" aria-hidden="true" />
          )}
          {text}
        </span>
      ))}
    </div>
  );
}
