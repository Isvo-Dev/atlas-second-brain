const FOCUSABLE = "button, input, textarea";

/** Put focus back where it was, or on `fallback` when that element is gone. */
export function returnFocus(opener, fallback) {
  const target =
    opener?.isConnected && opener !== document.body ? opener : fallback;
  target?.focus();
}

/** Keeps Tab inside `container`. */
export function keepTabInside(container, e) {
  const all = [...container.querySelectorAll(FOCUSABLE)].filter(
    (element) => !element.disabled
  );
  const inside = container.contains(document.activeElement);
  const edge = e.shiftKey ? all[0] : all[all.length - 1];
  if (inside && document.activeElement !== edge) return;
  e.preventDefault();
  (e.shiftKey ? all[all.length - 1] : all[0])?.focus();
}
