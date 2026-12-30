import React, { useEffect, useId, useRef, useState } from "react";
import { CircleNotch, X } from "@phosphor-icons/react";
import { instructionOf } from "./skills.mjs";
import { deleteSkill, saveSkill } from "./skillStore";
import { keepTabInside } from "./focus";
import "./skills.css";

const WAYS = [
  {
    steps: false,
    name: "Answer once",
    about: "Atlas reads your question and writes one answer.",
  },
  {
    steps: true,
    name: "Work in steps and use tools",
    about:
      "Atlas works through the task and can use the tools you turned on. This takes longer.",
  },
];

/**
 * Dialog to create a skill, or to change or delete `skill` when one is given.
 * The caller puts it in the page and decides where focus goes afterwards.
 * @param {(id?: number) => void} props.onClose - gets the id of a saved skill
 */
export default function SkillEditor({ skill = null, onClose }) {
  const id = useId();
  const dialogRef = useRef(null);
  const nameRef = useRef(null);
  const [name, setName] = useState(skill?.name ?? "");
  const [instruction, setInstruction] = useState(
    skill ? instructionOf(skill.prompt) : ""
  );
  const [steps, setSteps] = useState(skill?.steps ?? false);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState(null);
  const complete = Boolean(name.trim() && instructionOf(instruction));

  function keep() {
    setConfirming(false);
    nameRef.current.focus();
  }

  // On the document, because focus drops to the page while the form is busy.
  useEffect(() => {
    function onKeyDown(e) {
      if (e.key === "Tab") return keepTabInside(dialogRef.current, e);
      if (e.key !== "Escape") return;
      e.stopPropagation();
      if (busy) return;
      if (confirming) keep();
      else onClose();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  });

  async function run(action, failure) {
    setBusy(true);
    setError(null);
    try {
      onClose(await action());
    } catch (e) {
      console.error(e);
      setError(failure);
      setBusy(false);
      setConfirming(false);
    }
  }

  function handleSubmit(e) {
    e.preventDefault();
    // The dialog may be opened from inside the form of the message box.
    e.stopPropagation();
    if (busy || confirming || !complete) return;
    run(
      () => saveSkill(skill, { name, instruction, steps }),
      "The skill could not be saved. Your text is still here, so you can try again."
    );
  }

  return (
    <div
      className="atlas-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${id}-title`}
      data-testid="atlas-skill-editor"
    >
      <div ref={dialogRef} className="atlas-modal-dialog atlas-skill-editor">
        <div className="atlas-modal-header">
          <h2 id={`${id}-title`} className="atlas-section-title">
            {skill ? "Edit skill" : "Create a skill"}
          </h2>
          <button
            type="button"
            className="atlas-btn atlas-btn-quiet"
            disabled={busy}
            onClick={() => onClose()}
            aria-label="Close"
            data-testid="atlas-skill-close"
          >
            <X size={16} />
          </button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="atlas-modal-body">
            <label className="atlas-field-label">
              Name
              <input
                ref={nameRef}
                type="text"
                className="atlas-input"
                placeholder="Weekly report"
                maxLength={60}
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={busy}
                autoFocus
                data-testid="atlas-skill-name"
              />
            </label>
            <label className="atlas-field-label">
              What should it do?
              <textarea
                className="atlas-input"
                rows={6}
                placeholder="Write a short report about my week from the notes I give you."
                value={instruction}
                onChange={(e) => setInstruction(e.target.value)}
                disabled={busy}
                aria-describedby={`${id}-help`}
                data-testid="atlas-skill-instruction"
              />
            </label>
            <p id={`${id}-help`} className="atlas-meta">
              Write it as you would explain it to a person. What you type in the
              chat is added after it.
              {skill && ` You can also type ${skill.command} in a message.`}
            </p>
            <fieldset className="atlas-skill-ways" disabled={busy}>
              <legend className="atlas-field-label">How should it work?</legend>
              {WAYS.map((way) => (
                <label key={way.name} className="atlas-skill-way">
                  <input
                    type="radio"
                    name={`${id}-way`}
                    checked={steps === way.steps}
                    onChange={() => setSteps(way.steps)}
                    data-testid={
                      way.steps ? "atlas-skill-steps" : "atlas-skill-once"
                    }
                  />
                  <span>
                    <strong>{way.name}</strong>
                    <small>{way.about}</small>
                  </span>
                </label>
              ))}
            </fieldset>
            {error && (
              <div
                className="atlas-notice"
                role="alert"
                data-testid="atlas-skill-error"
              >
                {error}
              </div>
            )}
          </div>
          {/* The keys make "Keep it" a new button, so it takes focus. */}
          {confirming ? (
            <div key="confirm" className="atlas-modal-footer">
              <p className="atlas-help" role="alert">
                Delete this skill? This cannot be undone.
              </p>
              <button
                type="button"
                className="atlas-btn"
                disabled={busy}
                onClick={keep}
                autoFocus
                data-testid="atlas-skill-keep"
              >
                Keep it
              </button>
              <button
                type="button"
                className="atlas-btn atlas-skill-delete"
                disabled={busy}
                onClick={() =>
                  run(
                    () => deleteSkill(skill),
                    "The skill could not be deleted. Try again."
                  )
                }
                data-testid="atlas-skill-delete-confirm"
              >
                {busy && <CircleNotch size={14} className="animate-spin" />}
                Delete
              </button>
            </div>
          ) : (
            <div key="actions" className="atlas-modal-footer">
              {skill && (
                <button
                  type="button"
                  className="atlas-btn atlas-btn-quiet atlas-skill-delete-start"
                  disabled={busy}
                  onClick={() => setConfirming(true)}
                  data-testid="atlas-skill-delete"
                >
                  Delete
                </button>
              )}
              <button
                type="button"
                className="atlas-btn"
                disabled={busy}
                onClick={() => onClose()}
                data-testid="atlas-skill-cancel"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="atlas-btn atlas-btn-primary"
                disabled={busy || !complete}
                data-testid="atlas-skill-save"
              >
                {busy && <CircleNotch size={14} className="animate-spin" />}
                Save skill
              </button>
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
