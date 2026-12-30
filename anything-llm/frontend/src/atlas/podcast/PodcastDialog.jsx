import React, { useEffect, useId, useRef, useState } from "react";
import { X } from "@phosphor-icons/react";
import { returnFocus, useDialogKeys } from "../AddSourceMenu";
import { clock, inWords } from "./podcastText.mjs";
import "./podcast.css";

const NO_ANSWER = "Atlas did not answer. Try again.";

function Progress({ podcast, step }) {
  return (
    <div className="atlas-podcast-progress" role="status">
      <span>{podcast?.step || step}</span>
      <progress
        aria-label={podcast?.step || step}
        value={podcast?.progress ?? undefined}
      />
    </div>
  );
}

function Episodes({ podcast, onPick }) {
  return (
    <>
      <p className="atlas-help">
        Which episode{podcast.show && ` of ${podcast.show}`}? These are the
        newest ones.
      </p>
      <ul className="atlas-podcast-episodes">
        {podcast.episodes.map((episode, number) => (
          <li key={number}>
            <button
              type="button"
              className="atlas-menu-item"
              onClick={() => onPick(number)}
              data-testid="atlas-podcast-episode"
            >
              <span>
                <strong dir="auto">{episode.title}</strong>
                <small>
                  {[
                    episode.published,
                    episode.seconds && inWords(episode.seconds),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </small>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

/**
 * Adds a podcast episode in steps: a link or a file, the episode when the link is a whole podcast, then the time it takes.
 * @param {object|null} props.podcast - The episode this dialog is about, as the server knows it
 * @param {File|null} props.file - A sound file that was already chosen
 * @param {string} [props.url] - A link that was already given
 */
export default function PodcastDialog({
  workspaceName,
  podcast,
  file = null,
  url: givenUrl = "",
  actions,
  onPodcast,
  onClose,
}) {
  const id = useId();
  const dialogRef = useRef(null);
  const fileRef = useRef(null);
  const [opener] = useState(() => document.activeElement);
  const [url, setUrl] = useState(givenUrl);
  const [title, setTitle] = useState(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const closed = useRef(false);

  const step = podcast?.status ?? (sending ? "sending" : "form");
  const shownError = error || (step === "failed" ? podcast.error : "");
  const isForm = step === "form" || step === "failed";

  function leave() {
    closed.current = true;
    returnFocus(
      opener,
      document.querySelector('[data-testid="atlas-add-source"]')
    );
    onClose();
  }

  // Nothing of an episode that was not started stays behind.
  function close() {
    if (podcast) actions.remove(podcast.id).catch(() => {});
    leave();
  }

  useDialogKeys(dialogRef, close);

  // A step takes away the button that had the focus.
  useEffect(() => {
    if (!dialogRef.current.contains(document.activeElement))
      dialogRef.current.focus();
  }, [step]);

  async function add(given) {
    setError("");
    setSending(true);
    try {
      if (podcast) await actions.remove(podcast.id);
      const { id } = await actions.add(given);
      // The dialog was closed while the file went up.
      if (closed.current) return actions.remove(id).catch(() => {});
      setTitle(null);
      onPodcast(id);
    } catch (failure) {
      console.error("Adding the podcast failed:", failure);
      setError(failure.data?.error || NO_ANSWER);
    }
    setSending(false);
  }

  useEffect(() => {
    if (file) add({ file });
    else if (givenUrl) add({ url: givenUrl });
  }, []);

  async function handleSubmit(e) {
    e.preventDefault();
    if (isForm) return add({ url: url.trim() });
    try {
      await actions.start(podcast.id, title ?? podcast.title);
    } catch {
      return setError(NO_ANSWER);
    }
    leave();
  }

  const pick = (number) =>
    actions.pick(podcast.id, number).catch(() => setError(NO_ANSWER));

  return (
    <div
      className="atlas-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${id}-title`}
      data-testid="atlas-podcast-dialog"
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="atlas-modal-dialog atlas-video-dialog atlas-podcast-dialog"
      >
        <div className="atlas-modal-header">
          <h2 id={`${id}-title`} className="atlas-section-title">
            Add a podcast episode to {workspaceName}
          </h2>
          <button
            type="button"
            className="atlas-btn"
            onClick={close}
            aria-label="Close"
            data-testid="atlas-podcast-close"
          >
            <X size={16} />
          </button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="atlas-modal-body">
            {isForm && (
              <>
                <p className="atlas-help">
                  Atlas listens to the episode on this computer and writes down
                  what is said. You get a summary with names, topics and times,
                  and you can ask about it. Atlas first says how long it takes.
                </p>
                <label className="atlas-field-label">
                  Link to an episode or a podcast
                  <input
                    type="url"
                    placeholder="https://..."
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    className="atlas-input"
                    autoFocus
                    data-testid="atlas-podcast-url"
                  />
                </label>
                <p className="atlas-help">
                  Use the link of a sound file, or the RSS link of a podcast.
                  Links from Spotify or Apple Podcasts do not work.
                </p>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".mp3,.m4a,.wav"
                  hidden
                  onChange={(e) => {
                    const [chosen] = e.target.files;
                    e.target.value = "";
                    if (chosen) add({ file: chosen });
                  }}
                  data-testid="atlas-podcast-file"
                />
              </>
            )}
            {["sending", "checking"].includes(step) && (
              <Progress podcast={podcast} step="Sending the file to Atlas" />
            )}
            {step === "choose" && <Episodes podcast={podcast} onPick={pick} />}
            {step === "ready" && (
              <>
                <label className="atlas-field-label">
                  Title
                  <input
                    type="text"
                    value={title ?? podcast.title}
                    maxLength={200}
                    onChange={(e) => setTitle(e.target.value)}
                    className="atlas-input"
                    dir="auto"
                    data-testid="atlas-podcast-title"
                  />
                </label>
                <p data-testid="atlas-podcast-estimate">
                  The episode is {clock(podcast.seconds)} long. Atlas needs{" "}
                  <strong>{inWords(podcast.secondsLeft)}</strong> for it on this
                  computer.
                </p>
                <p className="atlas-help">
                  You can go on working, but chat can be slower until it is
                  done. You can stop at any time, and then nothing is saved.
                </p>
              </>
            )}
            {shownError && (
              <div
                className="atlas-notice"
                role="alert"
                data-testid="atlas-podcast-error"
              >
                {shownError}
              </div>
            )}
          </div>
          <div className="atlas-modal-footer">
            {isForm && (
              <button
                type="button"
                className="atlas-btn atlas-podcast-choose"
                onClick={() => fileRef.current.click()}
              >
                Choose a file
              </button>
            )}
            <button
              type="button"
              className="atlas-btn"
              onClick={close}
              data-testid="atlas-podcast-cancel"
            >
              Cancel
            </button>
            {isForm && (
              <button
                type="submit"
                className="atlas-btn atlas-btn-primary"
                disabled={!url.trim()}
                data-testid="atlas-podcast-next"
              >
                Next
              </button>
            )}
            {step === "ready" && (
              <button
                type="submit"
                className="atlas-btn atlas-btn-primary"
                data-testid="atlas-podcast-start"
              >
                Start
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
