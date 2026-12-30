/** Where the comment box goes. No "@/" imports here, so node can test it. */
const BOX_WIDTH = 320;
const BOX_HEIGHT = 216;
const GAP = 10;
const EDGE = 8;

const clamp = (value, low, high) => Math.max(low, Math.min(value, high));

/**
 * Beside the clicked part: right, left, below or above, whichever has room.
 * Always inside the window and under the bar, whose height is `barHeight`.
 */
export function placeBox(part, view, barHeight) {
  const minTop = barHeight + EDGE;
  const width = Math.min(BOX_WIDTH, view.width - 2 * EDGE);
  const height = Math.min(BOX_HEIGHT, view.height - minTop - EDGE);
  const maxLeft = view.width - EDGE - width;
  const maxTop = view.height - EDGE - height;
  const right = part.left + part.width;
  const bottom = part.top + part.height;

  const spots = [
    { left: right + GAP, top: clamp(part.top, minTop, maxTop) },
    { left: part.left - GAP - width, top: clamp(part.top, minTop, maxTop) },
    { left: clamp(part.left, EDGE, maxLeft), top: bottom + GAP },
    { left: clamp(part.left, EDGE, maxLeft), top: part.top - GAP - height },
  ];
  const spot = spots.find(
    ({ left, top }) =>
      left >= EDGE && left <= maxLeft && top >= minTop && top <= maxTop
  ) ?? {
    // The part fills the window, so the box lies over its lower right corner.
    left: clamp(right - GAP - width, EDGE, maxLeft),
    top: clamp(bottom - GAP - height, minTop, maxTop),
  };
  return { ...spot, width, height };
}
