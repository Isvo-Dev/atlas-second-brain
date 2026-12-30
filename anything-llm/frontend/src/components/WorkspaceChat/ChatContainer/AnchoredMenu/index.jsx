import { useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { menuPosition } from "@/atlas/skills/skills.mjs";
import { keepTabInside } from "@/atlas/skills/focus";
import "@/atlas/composer.css";

/**
 * A small menu that belongs to a button. It lies above everything else, so no
 * panel cuts it off, and it is only on the page while it is open.
 * @param {{current: HTMLElement}} props.anchorRef - the button
 * @param {string} props.label - what the menu is for
 * @param {() => void} props.onClose
 */
export default function AnchoredMenu({
  anchorRef,
  label,
  onClose,
  children,
  ...rest
}) {
  return createPortal(
    <OpenMenu anchorRef={anchorRef} label={label} onClose={onClose} {...rest}>
      {children}
    </OpenMenu>,
    document.body
  );
}

function OpenMenu({ anchorRef, label, onClose, children, ...rest }) {
  const panelRef = useRef(null);
  const items = () => [
    ...panelRef.current.querySelectorAll(".atlas-menu-item:not(:disabled)"),
  ];

  useLayoutEffect(() => {
    const panel = panelRef.current;
    const button = anchorRef.current;
    function place() {
      const position = menuPosition(
        button.getBoundingClientRect(),
        panel.offsetWidth,
        { width: window.innerWidth, height: window.innerHeight }
      );
      for (const side of ["left", "top", "bottom", "maxHeight"])
        panel.style[side] =
          position[side] === undefined ? "auto" : `${position[side]}px`;
    }
    place();
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("resize", place);
      const focused = document.activeElement;
      if (focused === document.body || panel.contains(focused)) button.focus();
    };
  }, [anchorRef]);

  useEffect(() => {
    const panel = panelRef.current;
    (panel.querySelector("button:not(:disabled)") ?? panel).focus();
  }, []);

  useEffect(() => {
    function onPointerDown(e) {
      // The button toggles the menu itself.
      if (panelRef.current?.contains(e.target)) return;
      if (anchorRef.current?.contains(e.target)) return;
      onClose();
    }
    // Captured, so that one Escape closes only this menu.
    function onEscape(e) {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onEscape, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onEscape, true);
    };
  }, [anchorRef, onClose]);

  function handleKeyDown(e) {
    if (e.key === "Tab") return keepTabInside(panelRef.current, e);
    // Fields use the arrow keys themselves.
    if (e.target.matches("input, select")) return;
    const all = items();
    const index = all.indexOf(document.activeElement);
    const target = {
      ArrowDown: all[(index + 1) % all.length],
      ArrowUp: all.at(index < 0 ? -1 : index - 1),
      Home: all[0],
      End: all.at(-1),
    }[e.key];
    if (!target) return;
    e.preventDefault();
    target.focus();
  }

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label={label}
      tabIndex={-1}
      className="atlas-menu atlas-anchored-menu"
      onKeyDown={handleKeyDown}
      {...rest}
    >
      {children}
    </div>
  );
}
