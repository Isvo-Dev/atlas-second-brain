/** Finds a passage in the text on the screen, marks it and brings it into view. */

const NAME = "atlas-passage";
const ENDS = 24; // letters that are enough to find the start or end again

/** Only letters and digits, and where each one stood. */
function lettersOf(text) {
  let letters = "";
  const at = [];
  for (let i = 0; i < text.length; i++) {
    if (!/[\p{L}\p{N}]/u.test(text[i])) continue;
    const small = text[i].toLowerCase();
    letters += small;
    for (let j = 0; j < small.length; j++) at.push(i);
  }
  return { letters, at };
}

/**
 * Where the passage stands. The saved text can have signs that the screen does not show, such as the address of a
 * link, so its beginning and end are enough.
 * @param {string} shown - the text on the screen
 * @param {string} passage
 * @returns {{ start: number, end: number }|null}
 */
export function locatePassage(shown, passage) {
  const { letters, at } = lettersOf(shown);
  const wanted = lettersOf(String(passage ?? "")).letters;
  if (!wanted) return null;
  const range = (from, length) => ({
    start: at[from],
    end: at[from + length - 1] + 1,
  });
  const whole = letters.indexOf(wanted);
  if (whole >= 0) return range(whole, wanted.length);
  if (wanted.length <= ENDS) return null;
  const from = letters.indexOf(wanted.slice(0, ENDS));
  if (from < 0) return null;
  const to = letters.indexOf(wanted.slice(-ENDS), from);
  const length = to + ENDS - from;
  return range(from, to >= 0 && length <= wanted.length * 2 ? length : ENDS);
}

/** Marks the passage inside an element. Returns the way to take the mark away. */
export function markPassage(element, passage) {
  if (!element || !passage) return undefined;
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const nodes = [];
  let text = "";
  while (walker.nextNode()) {
    nodes.push({ node: walker.currentNode, from: text.length });
    text += walker.currentNode.data;
  }
  const place = locatePassage(text, passage);
  if (!place) return undefined;
  const range = document.createRange();
  const holding = (at) => nodes.findLast(({ from }) => from <= at);
  const first = holding(place.start);
  const last = holding(place.end - 1);
  range.setStart(first.node, place.start - first.from);
  range.setEnd(last.node, place.end - last.from);

  const scroller = element.closest(".av-drawer-body");
  if (scroller)
    scroller.scrollTop +=
      range.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top -
      scroller.clientHeight / 3;
  if (!globalThis.CSS?.highlights) return undefined;
  CSS.highlights.set(NAME, new Highlight(range));
  return () => CSS.highlights.delete(NAME);
}
