import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { DotsThree } from "@phosphor-icons/react";

const EDGE = 8;
const GAP = 4;

/**
 * The "..." button of a row in the sidebar and its menu.
 * @param {string} props.label - What the menu is for, read out loud.
 * @param {{label: string, icon: React.ElementType, onSelect: () => void,
 * disabled?: boolean}[]} props.items
 */
export default function RowMenu({ label, items }) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef(null);

  function close() {
    buttonRef.current?.focus({ preventScroll: true });
    setOpen(false);
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="atlas-row-btn"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <DotsThree size={20} weight="bold" />
      </button>
      {open && (
        <Menu
          label={label}
          items={items}
          buttonRef={buttonRef}
          onClose={close}
        />
      )}
    </>
  );
}

// Drawn outside the sidebar, which would cut the menu off.
function Menu({ label, items, buttonRef, onClose }) {
  const menuRef = useRef(null);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    const button = buttonRef.current.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = menu;
    const below = button.bottom + GAP;
    const fits = below + height <= window.innerHeight - EDGE;
    const top = fits ? below : Math.max(EDGE, button.top - GAP - height);
    const left = Math.min(button.left, window.innerWidth - EDGE - width);
    menu.style.top = `${top}px`;
    menu.style.left = `${Math.max(EDGE, left)}px`;
    menu
      .querySelector('[role="menuitem"]:not(:disabled)')
      ?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    function onPointerDown(e) {
      if (menuRef.current?.contains(e.target)) return;
      if (buttonRef.current?.contains(e.target)) return;
      onClose();
    }
    // Only when the row moves: an answer that scrolls the chat may go on.
    function onScroll(e) {
      if (e.target.contains(buttonRef.current)) onClose();
    }
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onClose);
    };
  });

  function onKeyDown(e) {
    if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    const options = [
      ...menuRef.current.querySelectorAll('[role="menuitem"]:not(:disabled)'),
    ];
    const current = options.indexOf(document.activeElement);
    const next = {
      ArrowDown: (current + 1) % options.length,
      ArrowUp: (Math.max(current, 0) - 1 + options.length) % options.length,
      Home: 0,
      End: options.length - 1,
    }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    options[next]?.focus();
  }

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={label}
      className="atlas-menu atlas-row-menu"
      onKeyDown={onKeyDown}
    >
      {items.map(({ label, icon: Icon, onSelect, disabled = false }) => (
        <button
          key={label}
          type="button"
          role="menuitem"
          tabIndex={-1}
          disabled={disabled}
          className="atlas-menu-item"
          onClick={() => {
            onClose();
            onSelect();
          }}
        >
          <Icon size={18} className="shrink-0" />
          {label}
        </button>
      ))}
    </div>,
    document.body
  );
}
