import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { X } from "@phosphor-icons/react";
import { useModalEscape } from "@/hooks/useModalEscape";

const FOCUSABLE =
  "a[href], button:not(:disabled), select:not(:disabled), input:not(:disabled), textarea:not(:disabled)";

const stop = (e) => e.stopPropagation();

/**
 * A dialog of the workspace settings: closes with Escape, keeps the keyboard
 * inside and gives the focus back to what opened it. Render it only when open.
 */
export default function Dialog({ title, onClose, children }) {
  const dialogRef = useRef(null);
  useModalEscape(true, onClose);

  useEffect(() => {
    const opener = document.activeElement;
    dialogRef.current?.focus();
    return () => opener?.focus?.();
  }, []);

  function keepFocusInside(e) {
    if (e.key !== "Tab") return;
    const items = [...dialogRef.current.querySelectorAll(FOCUSABLE)].filter(
      (el) => el.offsetParent !== null
    );
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === first || active === dialogRef.current)) {
      e.preventDefault();
      last?.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first?.focus();
    }
  }

  // React passes events of a portal on to the settings form around it, which
  // would then save itself while someone types in this dialog.
  return createPortal(
    <div
      className="atlas-modal-backdrop"
      onClick={onClose}
      onFocus={stop}
      onBlur={stop}
      onChange={stop}
      onSubmit={stop}
    >
      <div
        ref={dialogRef}
        className="atlas-modal-dialog atlas-ws-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onClick={stop}
        onKeyDown={keepFocusInside}
      >
        <div className="atlas-modal-header">
          <h2 className="atlas-section-title">{title}</h2>
          <button
            type="button"
            className="atlas-btn"
            onClick={onClose}
            aria-label="Close"
          >
            <X size={14} />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body
  );
}
