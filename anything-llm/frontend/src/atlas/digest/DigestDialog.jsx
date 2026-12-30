import React, { useId, useRef, useState } from "react";
import { UploadSimple, X } from "@phosphor-icons/react";
import { returnFocus, useDialogKeys } from "../AddSourceMenu";
import { kindOfFile } from "./digestText.mjs";
import "./digest.css";

/**
 * One box for everything that Atlas can summarise: a link, or a file.
 * @param {(url: string) => Promise<void>} props.onLink - a rejection keeps the dialog open
 * @param {(file: File) => void} props.onDocument
 * @param {(file: File) => void} props.onSound
 */
export default function DigestDialog({
  workspaceName,
  onLink,
  onDocument,
  onSound,
  onClose,
}) {
  const id = useId();
  const dialogRef = useRef(null);
  const fileRef = useRef(null);
  const [opener] = useState(() => document.activeElement);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [isOver, setIsOver] = useState(false);

  function close() {
    returnFocus(
      opener,
      document.querySelector('[data-testid="atlas-add-source"]')
    );
    onClose();
  }
  useDialogKeys(dialogRef, close, busy);

  function take(file) {
    if (!file) return;
    const kind = kindOfFile(file.name);
    if (!kind)
      return setError(
        "Atlas cannot summarise this kind of file. Choose a PDF, a Word file, a text or a sound file."
      );
    close();
    if (kind === "sound") onSound(file);
    else onDocument(file);
  }

  async function submit(e) {
    e.preventDefault();
    if (busy || !url.trim()) return;
    setBusy(true);
    setError("");
    try {
      await onLink(url.trim());
    } catch (failure) {
      setError(failure.message);
      setBusy(false);
      return;
    }
    close();
  }

  return (
    <div
      className="atlas-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${id}-title`}
      data-testid="atlas-digest-dialog"
    >
      <div
        ref={dialogRef}
        className="atlas-modal-dialog atlas-video-dialog"
        onDragOver={(e) => {
          e.preventDefault();
          setIsOver(true);
        }}
        onDragLeave={() => setIsOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setIsOver(false);
          take(e.dataTransfer.files[0]);
        }}
      >
        <div className="atlas-modal-header">
          <h2 id={`${id}-title`} className="atlas-section-title">
            Summarise something for {workspaceName}
          </h2>
          <button
            type="button"
            className="atlas-btn"
            disabled={busy}
            onClick={close}
            aria-label="Close"
          >
            <X size={16} />
          </button>
        </div>
        <form onSubmit={submit}>
          <div className="atlas-modal-body">
            <p className="atlas-help">
              Atlas reads all of it on this computer. You get a summary, the
              main points with their page or time, and you can ask about it.
            </p>
            <label className="atlas-field-label">
              Link to a paper, a video on YouTube, an article or a podcast
              <input
                type="url"
                placeholder="https://..."
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                className="atlas-input"
                disabled={busy}
                autoFocus
                data-testid="atlas-digest-url"
              />
            </label>
            <button
              type="button"
              className="atlas-digest-drop"
              data-over={isOver || undefined}
              onClick={() => fileRef.current.click()}
            >
              <UploadSimple size={20} aria-hidden="true" />
              <span>
                <strong>Or drop a file here</strong>
                <small>
                  A PDF of any length, a Word file, a text or a sound file
                </small>
              </span>
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".pdf,.docx,.pptx,.md,.txt,.html,.htm,.mp3,.m4a,.wav"
              hidden
              onChange={(e) => {
                const [file] = e.target.files;
                e.target.value = "";
                take(file);
              }}
              data-testid="atlas-digest-file"
            />
            {error && (
              <div
                className="atlas-notice"
                role="alert"
                data-testid="atlas-digest-error"
              >
                {error}
              </div>
            )}
          </div>
          <div className="atlas-modal-footer">
            <button
              type="button"
              className="atlas-btn"
              disabled={busy}
              onClick={close}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="atlas-btn atlas-btn-primary"
              disabled={busy || !url.trim()}
              data-testid="atlas-digest-submit"
            >
              Summarise
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
