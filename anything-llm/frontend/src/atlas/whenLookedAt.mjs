/**
 * Runs `run` each time a person comes back to this window or tab, so that a value another window changed is read again.
 * Returns the function that stops it.
 */
export function whenLookedAt(win, doc, run) {
  const again = () => {
    if (doc.visibilityState === "visible") run();
  };
  win.addEventListener("focus", again);
  doc.addEventListener("visibilitychange", again);
  return () => {
    win.removeEventListener("focus", again);
    doc.removeEventListener("visibilitychange", again);
  };
}

/**
 * For answers that can arrive in another order than they were asked for. `begin()` marks a new request and returns a
 * function that says whether it is still the newest one, so that an older answer never replaces a newer one.
 */
export function newestOnly() {
  let count = 0;
  return {
    begin() {
      const mine = ++count;
      return () => mine === count;
    },
  };
}
