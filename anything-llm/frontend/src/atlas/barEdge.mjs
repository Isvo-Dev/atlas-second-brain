/** Keeps the lower edge of the bar on top of a chat in --atlas-bar-end, for what lies over the page. */
const BARS = ".atlas-scope-banner, .atlas-temporary-bar";

function measure() {
  const edges = [...document.querySelectorAll(BARS)].map(
    (bar) => bar.getBoundingClientRect().bottom
  );
  document.documentElement.style.setProperty(
    "--atlas-bar-end",
    `${Math.round(Math.max(0, ...edges))}px`
  );
}

let observer = null;

/** The ref of each bar. A bar that leaves the page is reported too, so nothing is left to undo. */
export function watchBar(bar) {
  if (!bar || typeof ResizeObserver === "undefined") return;
  observer ??= new ResizeObserver(measure);
  observer.observe(bar);
}
