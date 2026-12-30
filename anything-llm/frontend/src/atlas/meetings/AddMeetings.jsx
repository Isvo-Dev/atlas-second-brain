import React, { useEffect, useId, useRef, useState } from "react";
import { CircleNotch, UploadSimple, X } from "@phosphor-icons/react";
import { returnFocus } from "../AddSourceMenu";
import MeetingsAPI from "./meetingsApi";
import { count, isTranscript } from "./meetings.mjs";

/** Escape closes the dialog, and Tab stays inside it. The shared version does not know text boxes. */
function useKeys(dialogRef, close, busy) {
  useEffect(() => {
    function onKeyDown(e) {
      if (e.key === "Escape" && !busy) return close();
      if (e.key !== "Tab") return;
      const all = [
        ...dialogRef.current.querySelectorAll(
          "button:not(:disabled), input:not(:disabled, [hidden]), textarea:not(:disabled)"
        ),
      ];
      const edge = e.shiftKey ? all[0] : all.at(-1);
      const inside = dialogRef.current.contains(document.activeElement);
      if (inside && document.activeElement !== edge) return;
      e.preventDefault();
      (e.shiftKey ? all.at(-1) : all[0])?.focus();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  });
}

/** Adds transcripts: one or several files, or pasted text. */
export default function AddMeetings({ slug, workspaceName, onAdded, onClose }) {
  const id = useId();
  const dialogRef = useRef(null);
  const fileRef = useRef(null);
  const [opener] = useState(() => document.activeElement);
  const [text, setText] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState("");
  const [failed, setFailed] = useState([]);
  const [over, setOver] = useState(false);

  function close() {
    returnFocus(
      opener,
      document.querySelector('[data-testid="atlas-meetings-add"]')
    );
    onClose();
  }
  useKeys(dialogRef, close, Boolean(busy));

  async function addFiles(files) {
    if (!files.length || busy) return;
    const problems = [];
    for (const [i, file] of files.entries()) {
      setBusy(`Adding ${i + 1} of ${files.length}`);
      try {
        if (!isTranscript(file.name))
          throw new Error(
            "Atlas reads transcripts as .vtt, .srt, .docx or .txt."
          );
        await MeetingsAPI.addFile(slug, file);
      } catch (error) {
        problems.push({ name: file.name, error: error.message });
      }
    }
    setBusy("");
    if (problems.length < files.length) onAdded();
    setFailed(problems);
    if (!problems.length) close();
  }

  async function addText(e) {
    e.preventDefault();
    if (busy || !text.trim()) return;
    setBusy("Adding the text");
    setFailed([]);
    try {
      await MeetingsAPI.addText(slug, { text, title: title.trim() });
    } catch (error) {
      setFailed([{ name: "Pasted text", error: error.message }]);
      return setBusy("");
    }
    onAdded();
    close();
  }

  return (
    <div
      className="atlas-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${id}-title`}
      onClick={() => !busy && close()}
      data-testid="atlas-meetings-dialog"
    >
      <div
        ref={dialogRef}
        className="atlas-modal-dialog atlas-meetings-dialog"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="atlas-modal-header">
          <h2 id={`${id}-title`} className="atlas-section-title">
            Add meetings to {workspaceName}
          </h2>
          <button
            type="button"
            className="atlas-btn"
            disabled={Boolean(busy)}
            onClick={close}
            aria-label="Close"
          >
            <X size={16} />
          </button>
        </div>
        <form onSubmit={addText}>
          <div className="atlas-modal-body">
            <p className="atlas-help">
              Use the transcript that Teams, Zoom or another tool saved. It
              stays on this computer and in this workspace.
            </p>
            <div
              className={`atlas-meetings-drop ${over ? "is-over" : ""}`}
              onDragOver={(e) => {
                e.preventDefault();
                setOver(true);
              }}
              onDragLeave={() => setOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setOver(false);
                addFiles([...e.dataTransfer.files]);
              }}
            >
              <input
                ref={fileRef}
                type="file"
                multiple
                hidden
                accept=".vtt,.srt,.docx,.txt"
                onChange={(e) => {
                  const files = [...e.target.files];
                  e.target.value = "";
                  addFiles(files);
                }}
                data-testid="atlas-meetings-files"
              />
              <button
                type="button"
                className="atlas-btn atlas-btn-primary"
                disabled={Boolean(busy)}
                onClick={() => fileRef.current.click()}
                autoFocus
              >
                <UploadSimple size={16} />
                Choose files
              </button>
              <span className="atlas-meta">
                or drop them here: .vtt, .srt, .docx, .txt
              </span>
            </div>
            <label htmlFor={`${id}-text`} className="atlas-field-label">
              Or paste a transcript
              <textarea
                id={`${id}-text`}
                className="atlas-input atlas-meetings-paste"
                rows={6}
                value={text}
                disabled={Boolean(busy)}
                onChange={(e) => setText(e.target.value)}
                placeholder={"[0:05] Name: What was said"}
                data-testid="atlas-meetings-text"
              />
            </label>
            {text.trim() && (
              <label htmlFor={`${id}-name`} className="atlas-field-label">
                Title (optional)
                <input
                  id={`${id}-name`}
                  type="text"
                  className="atlas-input"
                  value={title}
                  disabled={Boolean(busy)}
                  onChange={(e) => setTitle(e.target.value)}
                  data-testid="atlas-meetings-title"
                />
              </label>
            )}
            {failed.length > 0 && (
              <div className="atlas-notice" role="alert">
                <div>
                  {failed.length > 1 && (
                    <strong>{count(failed.length, "file")} not added</strong>
                  )}
                  {failed.map(({ name, error }) => (
                    <div key={name} className="atlas-meetings-failed">
                      <strong>{name}</strong> {error}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
          <div className="atlas-modal-footer">
            {busy && (
              <span className="atlas-meta" role="status">
                <CircleNotch size={14} className="animate-spin" /> {busy}
              </span>
            )}
            <button
              type="button"
              className="atlas-btn"
              disabled={Boolean(busy)}
              onClick={close}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="atlas-btn"
              disabled={Boolean(busy) || !text.trim()}
              data-testid="atlas-meetings-add-text"
            >
              Add pasted text
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
