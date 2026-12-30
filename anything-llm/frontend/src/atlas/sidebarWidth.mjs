// When the sidebar makes room. A wide window follows the choice the person
// stored; a narrow one starts closed, opens over the content and never touches
// that choice. shell.css draws both, from the class names Sidebar sets.
export const NARROW_BELOW = 1000;

export const isNarrow = (width) => width < NARROW_BELOW;

export const openFromStored = (stored) => stored !== "closed";

export const sidebarOpen = ({ narrow, wideOpen, narrowOpen }) =>
  narrow ? narrowOpen : wideOpen;

/** What to store as the wide choice, or null to leave it as it is. */
export function valueToStore({ narrow, wideOpen }) {
  if (narrow) return null;
  return wideOpen ? "open" : "closed";
}
