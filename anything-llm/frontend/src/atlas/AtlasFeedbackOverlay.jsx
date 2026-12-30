import React, { useEffect, useRef, useState } from "react";
import showToast from "@/utils/toast";
import Workspace from "@/models/workspace";
import { useAtlas } from "./AtlasContext";
import { feedbackKind, feedbackKindLabel } from "./feedbackKind.mjs";
import {
  QUEUE_STORAGE_KEY,
  loadSavedQueue,
  saveQueue,
} from "./feedbackQueue.mjs";
import FeedbackBox from "./feedback/FeedbackBox";
import FeedbackReview from "./feedback/FeedbackReview";
import { placeBox } from "./feedback/feedbackPlacement.mjs";
import {
  describeTarget,
  isOwnFeedbackUi,
  keepTabInside,
} from "./feedback/feedbackTarget";
import "./feedback.css";

function edgesOf(el) {
  const { top, left, width, height } = el.getBoundingClientRect();
  return { top, left, width, height };
}

/** Keeps the comments. Nothing is on the screen while feedback is off. */
export default function AtlasFeedbackOverlay() {
  const { feedbackMode } = useAtlas();
  const [queue, setQueue] = useState(() => loadSavedQueue());
  const [saveFailed, setSaveFailed] = useState(false);

  useEffect(() => {
    setSaveFailed(!saveQueue(queue));
  }, [queue]);

  // Another Atlas tab changed the comments: follow it instead of overwriting.
  useEffect(() => {
    function onStorage(e) {
      if (e.key === QUEUE_STORAGE_KEY) setQueue(loadSavedQueue());
    }
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  if (!feedbackMode) return null;
  return (
    <FeedbackMode queue={queue} setQueue={setQueue} saveFailed={saveFailed} />
  );
}

function FeedbackMode({ queue, setQueue, saveFailed }) {
  const { setFeedbackMode, appearance, density, workspaceView } = useAtlas();
  const [hovered, setHovered] = useState(null);
  const [picked, setPicked] = useState(null);
  const [edges, setEdges] = useState(null);
  const [barHeight, setBarHeight] = useState(0);
  const [comment, setComment] = useState("");
  const [reviewing, setReviewing] = useState(false);
  const [note, setNote] = useState("");
  const barRef = useRef(null);
  const reviewButtonRef = useRef(null);
  const dialogRef = useRef(null);
  const inputRef = useRef(null);
  const openerRef = useRef(null);
  const names = useRef({});

  // A comment says the name of its workspace. The address only has the slug.
  useEffect(() => {
    Workspace.all()
      .then((list) => {
        names.current = Object.fromEntries(
          list.map(({ slug, name }) => [slug, name])
        );
      })
      .catch(() => {});
  }, []);

  // When feedback goes off, focus goes back to what switched it on.
  useEffect(() => {
    const opener = document.activeElement;
    return () => {
      const back =
        opener?.isConnected && opener !== document.body
          ? opener
          : document.querySelector('[data-testid="atlas-footer-feedback"]');
      back?.focus();
    };
  }, []);

  function returnFocus() {
    const opener = openerRef.current;
    const back =
      opener?.isConnected && opener !== document.body
        ? opener
        : reviewButtonRef.current;
    back?.focus();
  }

  function closeBox() {
    setPicked(null);
    setComment("");
    setNote("");
    returnFocus();
  }

  /** Typed words are only dropped by Cancel, never by Escape or a click elsewhere. */
  function holdsWords() {
    if (!picked || !comment.trim()) return false;
    setNote("Choose Add comment or Cancel first.");
    inputRef.current?.focus();
    return true;
  }

  function pick(target) {
    openerRef.current = document.activeElement;
    setPicked({
      element: target,
      item: {
        ...describeTarget(target, {
          appearance,
          density,
          workspaceView,
          names: names.current,
        }),
        id: `fb-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      },
    });
    setEdges(edgesOf(target));
    setBarHeight(barRef.current?.offsetHeight ?? 0);
    setComment("");
    setHovered(null);
    setNote("Write what should change, then choose Add comment.");
  }

  function addComment() {
    const words = comment.trim();
    if (!words) return;
    const category = feedbackKind(words);
    setQueue((prev) => [...prev, { ...picked.item, category, comment: words }]);
    closeBox();
    setNote(
      `Added as ${feedbackKindLabel(category)}. Click anything else to comment.`
    );
  }

  function openReview() {
    if (holdsWords()) return;
    openerRef.current = reviewButtonRef.current;
    setPicked(null);
    setHovered(null);
    setNote("");
    setReviewing(true);
  }

  function closeReview() {
    setReviewing(false);
    returnFocus();
  }

  function finish() {
    if (!holdsWords()) setFeedbackMode(false);
  }

  // On the window, so that Escape closes only this and nothing under it.
  useEffect(() => {
    function onKeyDown(e) {
      if (e.key === "Escape" && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        if (holdsWords()) return;
        if (picked) closeBox();
        else if (reviewing) closeReview();
        else setFeedbackMode(false);
      } else if (e.key === "Tab" && (picked || reviewing)) {
        e.stopPropagation();
        keepTabInside(e, dialogRef.current);
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [picked, reviewing, comment]);

  useEffect(() => {
    if (reviewing) return;

    function onPointerMove(e) {
      if (picked) return;
      const target = document.elementFromPoint(e.clientX, e.clientY);
      const nothing =
        !target ||
        isOwnFeedbackUi(target) ||
        target === document.body ||
        target === document.documentElement;
      const box = nothing ? null : edgesOf(target);
      setHovered(box && box.width >= 4 && box.height >= 4 ? box : null);
    }

    function onClickCapture(e) {
      if (!e.target || isOwnFeedbackUi(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      if (!holdsWords()) pick(e.target);
    }

    document.addEventListener("mousemove", onPointerMove, true);
    document.addEventListener("click", onClickCapture, true);
    return () => {
      document.removeEventListener("mousemove", onPointerMove, true);
      document.removeEventListener("click", onClickCapture, true);
    };
  }, [picked, comment, reviewing, appearance, density, workspaceView]);

  // The box stays beside its part when the window or the page moves.
  useEffect(() => {
    if (!picked) return;
    function follow() {
      setBarHeight(barRef.current?.offsetHeight ?? 0);
      setEdges((prev) =>
        picked.element.isConnected ? edgesOf(picked.element) : { ...prev }
      );
    }
    window.addEventListener("resize", follow);
    window.addEventListener("scroll", follow, true);
    return () => {
      window.removeEventListener("resize", follow);
      window.removeEventListener("scroll", follow, true);
    };
  }, [picked]);

  const ring = picked ? edges : hovered;
  // A failed save matters more than "Added", but not while the box is open.
  const message =
    saveFailed && !picked
      ? "This device could not save your comments. Review and send them before you close Atlas."
      : note || "Click anything to comment on it.";

  return (
    <>
      <div
        ref={barRef}
        data-atlas-feedback-ui="true"
        data-testid="atlas-feedback-banner"
        className="atlas-feedback-bar"
        role="region"
        aria-label="Feedback"
      >
        <p role="status">{message}</p>
        <div className="atlas-feedback-actions">
          <button
            type="button"
            ref={reviewButtonRef}
            data-testid="atlas-feedback-banner-review"
            className="atlas-btn"
            onClick={openReview}
          >
            Review comments ({queue.length})
          </button>
          <button
            type="button"
            data-testid="atlas-feedback-done"
            className="atlas-btn atlas-btn-primary"
            onClick={finish}
          >
            Done
          </button>
        </div>
      </div>

      {ring && !reviewing && (
        <div
          data-atlas-feedback-ui="true"
          className="atlas-feedback-highlight"
          aria-hidden="true"
          style={ring}
        />
      )}

      {picked && (
        <FeedbackBox
          key={picked.item.id}
          dialogRef={dialogRef}
          inputRef={inputRef}
          place={placeBox(
            edges,
            { width: window.innerWidth, height: window.innerHeight },
            barHeight
          )}
          comment={comment}
          onChange={setComment}
          onCancel={closeBox}
          onAdd={addComment}
        />
      )}

      {reviewing && (
        <FeedbackReview
          dialogRef={dialogRef}
          queue={queue}
          saveFailed={saveFailed}
          onEdit={(id, change) =>
            setQueue((prev) =>
              prev.map((item) =>
                item.id === id ? { ...item, ...change } : item
              )
            )
          }
          onDelete={(id) =>
            setQueue((prev) => prev.filter((item) => item.id !== id))
          }
          onDeleteAll={() => {
            setQueue([]);
            closeReview();
            showToast("All comments deleted.", "info");
          }}
          onClose={closeReview}
        />
      )}
    </>
  );
}
