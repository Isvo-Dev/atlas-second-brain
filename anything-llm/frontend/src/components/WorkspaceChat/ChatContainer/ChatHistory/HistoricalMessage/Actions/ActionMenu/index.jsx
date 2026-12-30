import React, { useState, useEffect, useRef } from "react";
import {
  ArrowsClockwise,
  DotsThree,
  Pencil,
  Quotes,
  ThumbsUp,
  Trash,
  TreeView,
} from "@phosphor-icons/react";
import { useTranslation } from "react-i18next";
import { useSourcesSidebar } from "../../../../ChatSidebar";
import { EDIT_EVENT } from "../../../MessageActionsContext";
import { buildMetricsString } from "../RenderMetrics";

/** Above the button when there is no room below, so that nothing has to move. */
function placeMenu(menu, button) {
  const GAP = 4;
  const height = menu.offsetHeight + GAP;
  const view = menu.closest("#chat-history").getBoundingClientRect();
  const { top, bottom } = button.getBoundingClientRect();
  const above = bottom + height > view.bottom && top - height >= view.top;
  menu.style.top = above ? "auto" : `calc(100% + ${GAP}px)`;
  menu.style.bottom = above ? `calc(100% + ${GAP}px)` : "auto";
  menu.scrollIntoView({ block: "nearest" });
}

/**
 * Everything a person can do with an answer beyond the row itself, and how the
 * answer was made (model, timing). It stays on the page while closed, because
 * answers read aloud by themselves use its Listen button.
 * @param {Function|null} props.forkThread - null in a chat that cannot be forked
 * @param {React.ReactNode} props.listen
 * @param {React.ReactNode} props.openBeside - or false when there is nothing to open
 */
function ActionMenu({
  chatId,
  role,
  forkThread,
  regenerateMessage,
  isLastMessage,
  isLiked,
  onLike,
  sources = [],
  metrics,
  listen,
  openBeside,
}) {
  const { t } = useTranslation();
  const { openSidebar } = useSourcesSidebar();
  const [open, setOpen] = useState(false);
  const menuRef = useRef(null);
  const buttonRef = useRef(null);
  const popupRef = useRef(null);
  const madeWith = buildMetricsString(metrics);
  const items = () => [
    ...popupRef.current.querySelectorAll(".atlas-menu-item:not(:disabled)"),
  ];

  useEffect(() => {
    if (!open) return;
    placeMenu(popupRef.current, buttonRef.current);
    items()[0]?.focus();

    const handleClickOutside = (event) => {
      if (menuRef.current && !menuRef.current.contains(event.target)) {
        setOpen(false);
      }
    };
    // Captured, so that Escape closes this menu and not a panel behind it.
    const handleEscape = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      buttonRef.current?.focus();
    };

    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleEscape, true);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleEscape, true);
    };
  }, [open]);

  function handleKeyDown(event) {
    const all = items();
    const index = all.indexOf(document.activeElement);
    const target = {
      ArrowDown: all[(index + 1) % all.length],
      ArrowUp: all.at(index < 0 ? -1 : index - 1),
      Home: all[0],
      End: all.at(-1),
    }[event.key];
    if (!target) return;
    event.preventDefault();
    target.focus();
  }

  // Focus moved on, with Tab for example.
  function handleBlur({ relatedTarget }) {
    if (relatedTarget && !menuRef.current.contains(relatedTarget))
      setOpen(false);
  }

  const choose = (action) => () => {
    setOpen(false);
    action();
  };

  if (!chatId && !madeWith && sources.length === 0 && !openBeside) return null;

  return (
    <div className="contents" ref={menuRef} onBlur={handleBlur}>
      <button
        type="button"
        ref={buttonRef}
        onClick={() => setOpen(!open)}
        className="atlas-btn atlas-btn-quiet"
        aria-label={t("chat_window.more_actions")}
        aria-expanded={open}
        data-testid="answer-more"
      >
        <DotsThree size={18} weight="bold" aria-hidden="true" />
        More
      </button>
      <div
        ref={popupRef}
        hidden={!open}
        role="group"
        aria-label={t("chat_window.more_actions")}
        data-action-menu-open={open || undefined}
        className="atlas-menu atlas-answer-menu"
        onKeyDown={handleKeyDown}
      >
        {listen}
        <div className="contents" onClick={() => setOpen(false)}>
          {openBeside}
        </div>
        {chatId && (
          <button
            type="button"
            className="atlas-menu-item"
            aria-pressed={isLiked}
            onClick={onLike}
          >
            <ThumbsUp
              size={18}
              weight={isLiked ? "fill" : "regular"}
              aria-hidden="true"
            />
            {t("chat_window.good_response")}
          </button>
        )}
        {sources.length > 0 && (
          <button
            type="button"
            className="atlas-menu-item"
            onClick={choose(() => openSidebar(sources))}
          >
            <Quotes size={18} aria-hidden="true" />
            Show the passages used
          </button>
        )}
        {chatId && (
          <>
            <button
              type="button"
              className="atlas-menu-item"
              onClick={choose(() =>
                window.dispatchEvent(
                  new CustomEvent(EDIT_EVENT, { detail: { chatId, role } })
                )
              )}
            >
              <Pencil size={18} aria-hidden="true" />
              {t("chat_window.edit_response")}
            </button>
            {isLastMessage && (
              <button
                type="button"
                className="atlas-menu-item"
                onClick={choose(() => regenerateMessage(chatId))}
              >
                <ArrowsClockwise size={18} aria-hidden="true" />
                {t("chat_window.regenerate_response")}
              </button>
            )}
            {forkThread && (
              <button
                type="button"
                className="atlas-menu-item"
                onClick={choose(() => forkThread(chatId))}
              >
                <TreeView size={18} aria-hidden="true" />
                {t("chat_window.fork")}
              </button>
            )}
            <button
              type="button"
              className="atlas-menu-item"
              onClick={choose(() =>
                window.dispatchEvent(
                  new CustomEvent("delete-message", { detail: { chatId } })
                )
              )}
            >
              <Trash size={18} aria-hidden="true" />
              {t("chat_window.delete")}
            </button>
          </>
        )}
        {madeWith && (
          <span className="atlas-meta atlas-answer-made">{madeWith}</span>
        )}
      </div>
    </div>
  );
}

export default ActionMenu;
