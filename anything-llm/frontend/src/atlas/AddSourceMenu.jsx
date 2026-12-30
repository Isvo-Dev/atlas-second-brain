import React, { useEffect, useId, useRef, useState } from "react";
import {
  Binoculars,
  CaretDown,
  CircleNotch,
  CloudArrowDown,
  FilmStrip,
  Globe,
  Microphone,
  Plus,
  Sparkle,
  UploadSimple,
  X,
  XLogo,
} from "@phosphor-icons/react";
import "./banner.css";

// Off until it is decided what happens to a post that is deleted on X.
const SAVES_X_POSTS = false;

/** Put focus back where it was, or on `fallback` when that element is gone. */
export function returnFocus(opener, fallback) {
  const target =
    opener?.isConnected && opener !== document.body ? opener : fallback;
  target?.focus();
}

/** Escape closes a dialog, and Tab stays inside it. */
export function useDialogKeys(dialogRef, close, busy = false) {
  // On the document, because focus drops to the page while the form is busy.
  useEffect(() => {
    function onKeyDown(e) {
      if (e.key === "Escape" && !busy) return close();
      if (e.key !== "Tab") return;
      const all = [
        ...dialogRef.current.querySelectorAll(
          "button:not(:disabled), input:not(:disabled, [hidden])"
        ),
      ];
      const inside = dialogRef.current.contains(document.activeElement);
      const edge = e.shiftKey ? all[0] : all[all.length - 1];
      if (inside && all.length && document.activeElement !== edge) return;
      e.preventDefault();
      (e.shiftKey ? all[all.length - 1] : all[0])?.focus();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  });
}

/**
 * The open part of a banner menu. Children are `.atlas-menu-item` buttons with
 * a menuitem role; `heading` and `note` are plain text around them.
 */
export function BannerMenu({
  label,
  heading,
  note,
  alignEnd = false,
  buttonRef,
  onClose,
  children,
  ...rest
}) {
  const popoverRef = useRef(null);
  // Read while rendering, before focus moves into the menu.
  const [opener] = useState(() => document.activeElement);

  const items = () => [
    ...popoverRef.current.querySelectorAll(".atlas-menu-item:not(:disabled)"),
  ];

  useEffect(() => {
    const checked = popoverRef.current.querySelector('[aria-checked="true"]');
    (checked || items()[0])?.focus();
  }, []);

  useEffect(() => {
    function onPointerDown(e) {
      // The button toggles the menu itself.
      if (popoverRef.current?.contains(e.target)) return;
      if (buttonRef.current?.contains(e.target)) return;
      onClose();
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [onClose, buttonRef]);

  function handleKeyDown(e) {
    if (e.key === "Escape" || e.key === "Tab") {
      // Tab carries on from the opener, so its default stays.
      if (e.key === "Escape") e.preventDefault();
      e.stopPropagation();
      returnFocus(opener, buttonRef.current);
      onClose();
      return;
    }
    const all = items();
    const index = all.indexOf(document.activeElement);
    const next = {
      ArrowDown: (index + 1) % all.length,
      ArrowUp: (index <= 0 ? all.length : index) - 1,
      Home: 0,
      End: all.length - 1,
    }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    all[next]?.focus();
  }

  return (
    <div
      ref={popoverRef}
      className={`atlas-menu atlas-banner-menu ${alignEnd ? "is-end" : ""}`}
      onKeyDown={handleKeyDown}
      onClick={(e) => {
        // Every choice closes the menu. Focus goes back before a dialog opens.
        if (!e.target.closest(".atlas-menu-item")) return;
        returnFocus(opener, buttonRef.current);
        onClose();
      }}
      {...rest}
    >
      {heading && <div className="atlas-field-label">{heading}</div>}
      <div role="menu" aria-label={label}>
        {children}
      </div>
      {note && <p className="atlas-help">{note}</p>}
    </div>
  );
}

/** "Add source" button with its menu: file, podcast, video link, post on X, saved reels, website. */
export default function AddSourceMenu({
  workspaceName,
  open,
  setOpen,
  uploading,
  syncing,
  onDigest,
  onFile,
  onPodcast,
  onVideo,
  onPost,
  onSync,
  onWebsite,
  onFind,
}) {
  const buttonRef = useRef(null);
  const busy = uploading || syncing;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="atlas-btn atlas-btn-subtle"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        data-testid="atlas-add-source"
      >
        {busy ? (
          <CircleNotch size={14} className="animate-spin" />
        ) : (
          <Plus size={14} weight="bold" />
        )}
        <span>Add source</span>
        <CaretDown size={12} />
      </button>
      {open && (
        <BannerMenu
          label={`Add a source to ${workspaceName}`}
          heading={`Add to ${workspaceName}`}
          note="A file attached with the paperclip is only for that chat."
          alignEnd
          buttonRef={buttonRef}
          onClose={() => setOpen(false)}
          data-testid="atlas-add-source-menu"
        >
          {onDigest && (
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              className="atlas-menu-item"
              disabled={uploading}
              onClick={onDigest}
              data-testid="atlas-add-source-digest"
            >
              <Sparkle size={16} />
              <span>
                <strong>Summarise something</strong>
                <small>A long PDF, a paper, a video or a podcast</small>
              </span>
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="atlas-menu-item"
            disabled={uploading}
            onClick={onFile}
            data-testid="atlas-add-source-file"
          >
            <UploadSimple size={16} />
            <span>
              <strong>File</strong>
              <small>Documents, pictures, sound or video</small>
            </span>
          </button>
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="atlas-menu-item"
            onClick={onPodcast}
            data-testid="atlas-add-source-podcast"
          >
            <Microphone size={16} />
            <span>
              <strong>Podcast episode</strong>
              <small>A link or a sound file, with summary and times</small>
            </span>
          </button>
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="atlas-menu-item"
            onClick={onVideo}
            data-testid="atlas-add-source-video"
          >
            <FilmStrip size={16} />
            <span>
              <strong>Video link</strong>
              <small>A public video or reel from the web</small>
            </span>
          </button>
          {SAVES_X_POSTS && (
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              className="atlas-menu-item"
              onClick={onPost}
              data-testid="atlas-add-source-post"
            >
              <XLogo size={16} />
              <span>
                <strong>Post on X</strong>
                <small>The text of one public post, by its link</small>
              </span>
            </button>
          )}
          {/* Only with a relay of one's own, set up in Settings. Without one there is nothing to fetch. */}
          {onSync && (
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              className="atlas-menu-item"
              disabled={syncing}
              onClick={onSync}
              data-testid="atlas-scope-sync-reels"
            >
              <CloudArrowDown size={16} />
              <span>
                <strong>
                  {syncing ? "Syncing saved reels" : "Sync saved reels"}
                </strong>
                <small>
                  Adds the reels that you sent to your relay, then deletes the
                  relay's copies
                </small>
              </span>
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="atlas-menu-item"
            onClick={onWebsite}
            data-testid="atlas-add-source-website"
          >
            <Globe size={16} />
            <span>
              <strong>Website or other service</strong>
              <small>A web page, GitHub, Confluence and more</small>
            </span>
          </button>
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="atlas-menu-item"
            onClick={onFind}
            data-testid="atlas-add-source-find"
          >
            <Binoculars size={16} />
            <span>
              <strong>Research a topic</strong>
              <small>Find papers, podcasts, videos and articles</small>
            </span>
          </button>
        </BannerMenu>
      )}
    </>
  );
}

/**
 * Dialog that adds a video by its link.
 * @param {(video: {url: string, title: string}) => Promise<void>} props.onSubmit - a rejection keeps the dialog open
 */
export function VideoLinkDialog({ workspaceName, onSubmit, onClose }) {
  return (
    <SourceLinkDialog
      kind="video"
      heading={`Add a video to ${workspaceName}`}
      help="Atlas downloads the video to this computer, writes down what is said, looks at the pictures in it and saves a summary you can ask about. A video without speech is marked as silent. This can take a few minutes."
      label="Link to a public video"
      placeholder="https://..."
      withTitle
      problem={() =>
        "This video could not be added. Check that the link opens without signing in, then try again."
      }
      onSubmit={onSubmit}
      onClose={onClose}
    />
  );
}

/**
 * Dialog that adds one post from X by its link.
 * @param {(post: {url: string}) => Promise<void>} props.onSubmit - a rejection keeps the dialog open
 */
export function PostLinkDialog({ workspaceName, onSubmit, onClose }) {
  return (
    <SourceLinkDialog
      kind="post"
      heading={`Add a post on X to ${workspaceName}`}
      help="When you choose Add post, Atlas asks X for this one post, so X sees the request. Atlas saves the text, author, date and link. It does not load pictures or open links in the post. If the post is changed or deleted on X later, your copy stays."
      label="Link to a public post on X"
      placeholder="https://x.com/name/status/..."
      problem={(error) =>
        error.data?.error || "This post could not be added. Try again."
      }
      onSubmit={onSubmit}
      onClose={onClose}
    />
  );
}

/**
 * The shared form of both dialogs.
 * @param {"video" | "post"} props.kind
 * @param {(error: Error) => string} props.problem - what to say after a rejection
 */
function SourceLinkDialog({
  kind,
  heading,
  help,
  label,
  placeholder,
  withTitle = false,
  problem,
  onSubmit,
  onClose,
}) {
  const id = useId();
  const dialogRef = useRef(null);
  const [opener] = useState(() => document.activeElement);
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");

  function close() {
    returnFocus(
      opener,
      document.querySelector('[data-testid="atlas-add-source"]')
    );
    onClose();
  }

  useDialogKeys(dialogRef, close, busy);

  async function handleSubmit(e) {
    e.preventDefault();
    if (busy || !url.trim()) return;
    setBusy(true);
    setFailed("");
    try {
      await onSubmit({ url: url.trim(), title: title.trim() });
    } catch (error) {
      console.error(`Adding the ${kind} failed:`, error);
      setFailed(problem(error));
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
      aria-describedby={`${id}-help`}
      onClick={() => !busy && close()}
      data-testid={`atlas-${kind}-dialog`}
    >
      <div
        ref={dialogRef}
        className="atlas-modal-dialog atlas-video-dialog"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="atlas-modal-header">
          <h2 id={`${id}-title`} className="atlas-section-title">
            {heading}
          </h2>
          <button
            type="button"
            className="atlas-btn"
            disabled={busy}
            onClick={close}
            aria-label="Close"
            data-testid={`atlas-${kind}-close`}
          >
            <X size={16} />
          </button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="atlas-modal-body">
            <p id={`${id}-help`} className="atlas-help">
              {help}
            </p>
            <label htmlFor={`${id}-url`} className="atlas-field-label">
              {label}
              <input
                id={`${id}-url`}
                type="url"
                required
                placeholder={placeholder}
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                className="atlas-input"
                disabled={busy}
                autoFocus
                data-testid={`atlas-${kind}-url`}
              />
            </label>
            {withTitle && (
              <label htmlFor={`${id}-name`} className="atlas-field-label">
                Title (optional)
                <input
                  id={`${id}-name`}
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="atlas-input"
                  disabled={busy}
                  data-testid={`atlas-${kind}-title`}
                />
              </label>
            )}
            {failed && (
              <div
                className="atlas-notice"
                role="alert"
                data-testid={`atlas-${kind}-error`}
              >
                {failed}
              </div>
            )}
          </div>
          <div className="atlas-modal-footer">
            <button
              type="button"
              className="atlas-btn"
              disabled={busy}
              onClick={close}
              data-testid={`atlas-${kind}-cancel`}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="atlas-btn atlas-btn-primary"
              disabled={busy || !url.trim()}
              data-testid={`atlas-${kind}-submit`}
            >
              {busy && <CircleNotch size={14} className="animate-spin" />}
              {`${busy ? "Adding" : "Add"} ${kind}`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
