// The drawn cover of a source, for when there is no picture of it. The type
// and the title alone decide how it looks, so it is the same every time.
// No "@/" imports here, so node can test it directly.

// Motifs are drawn in this box. A cover shows its lower part, so everything
// that matters stays near the bottom and the middle.
export const COVER_BOX = { width: 120, height: 80 };
const { width: W, height: H } = COVER_BOX;

const cssVar = (name) => `var(--${name})`;

// `paper` is the cover, `ink` its text and motif, `mark` the one bright part.
const LIGHT_TONES = [
  {
    paper: cssVar("surface"),
    ink: cssVar("atlas-ink"),
    mark: cssVar("accent"),
  },
  { paper: cssVar("rail"), ink: cssVar("atlas-ink"), mark: cssVar("tint") },
];
export const TONES = [
  ...LIGHT_TONES,
  {
    paper: cssVar("action"),
    ink: cssVar("on-action"),
    mark: cssVar("on-action"),
  },
  { paper: cssVar("tint"), ink: cssVar("paper"), mark: cssVar("paper") },
  { paper: cssVar("accent"), ink: cssVar("paper"), mark: cssVar("paper") },
];

const round = (n) => Math.round(n * 10) / 10;
const rect = (x, y, width, height, opacity, mark = false) => ({
  el: "rect",
  x: round(x),
  y: round(y),
  width: round(width),
  height: round(height),
  opacity,
  mark,
});
const circle = (cx, cy, r, opacity, mark = false) => ({
  el: "circle",
  cx: round(cx),
  cy: round(cy),
  r: round(r),
  opacity,
  mark,
});
const times = (count, make) => Array.from({ length: count }, (_, i) => make(i));

// A calm outline that rises and falls, between 0 and 1.
function outline(rand) {
  const [a, b] = [rand() * 6, rand() * 6];
  const speed = 0.3 + rand() * 0.35;
  return (i) =>
    0.5 + 0.3 * Math.sin(i * speed + a) + 0.2 * Math.sin(i * speed * 2.3 + b);
}

const MOTIFS = {
  arcs(rand) {
    const cx = 34 + rand() * 52;
    const step = 11 + rand() * 4;
    return times(4, (i) =>
      circle(cx, H, step * (4 - i), i === 3 ? 0.9 : 0.16, i === 3)
    );
  },
  columns(rand) {
    const count = 6 + Math.floor(rand() * 5);
    const step = W / count;
    const height = outline(rand);
    const marked = Math.floor(count * (0.25 + rand() * 0.5));
    return times(count, (i) => {
      const h = 14 + height(i) * 44;
      const mark = i === marked;
      return rect(i * step, H - h, step * 0.72, h, mark ? 0.9 : 0.28, mark);
    });
  },
  discs(rand) {
    const marked = Math.floor(rand() * 4);
    return times(4, (i) => {
      const r = 10 + rand() * 9;
      const mark = i === marked;
      const cx = 24 + i * 24 + rand() * 6 - 3;
      return circle(cx, H - r - rand() * 16, r, mark ? 0.9 : 0.24, mark);
    });
  },
  steps(rand) {
    const count = 5 + Math.floor(rand() * 4);
    const [width, rise] = [W / count, 54 / count];
    const upwards = rand() < 0.5;
    const marked = Math.floor(count * (0.25 + rand() * 0.5));
    return times(count, (i) => {
      const h = rise * ((upwards ? i : count - 1 - i) + 1);
      const mark = i === marked;
      return rect(i * width, H - h, width - 1, h, mark ? 0.9 : 0.28, mark);
    });
  },
  dots(rand) {
    const size = outline(rand);
    const marked = Math.floor(rand() * 28);
    return times(28, (i) => {
      const [column, row] = [i % 7, Math.floor(i / 7)];
      const mark = i === marked;
      const r = mark ? 5 : 1.5 + size(column + row * 2) * 3;
      return circle(12 + column * 16, 26 + row * 14, r, mark ? 0.9 : 0.4, mark);
    });
  },
  wave(rand) {
    const height = outline(rand);
    const played = 5 + Math.floor(rand() * 10);
    return times(20, (i) => {
      const h = 4 + height(i) * 36 * (0.6 + rand() * 0.4);
      const mark = i < played;
      return rect(1 + i * 6, 56 - h / 2, 3.4, h, mark ? 0.9 : 0.4, mark);
    });
  },
  pulse(rand) {
    const height = outline(rand);
    const marked = 4 + Math.floor(rand() * 12);
    return times(20, (i) => {
      const h = 6 + height(i) * 34 * (0.5 + rand() * 0.5);
      const mark = i === marked;
      return rect(i * 6, H - h, 5, h, mark ? 0.9 : 0.35, mark);
    });
  },
  frames(rand) {
    const middle = W / 2 + rand() * 12 - 6;
    const lean = rand() * 8 - 4;
    return [
      ...times(3, (i) => {
        const [w, h] = [70 - i * 18, 66 - i * 14];
        return rect(middle - w / 2 + i * lean, H - h, w, h, 0.2);
      }),
      circle(middle + 2 * lean, H - 18, 7, 0.9, true),
    ];
  },
  horizon(rand) {
    const sun = 28 + rand() * 64;
    return [
      circle(sun, 57, 6 + rand() * 3, 0.9, true),
      circle(10 + rand() * 20, 142, 74, 0.2),
      circle(90 + rand() * 20, 136, 70, 0.24),
      circle(50 + rand() * 20, 170, 96, 0.3),
    ];
  },
  // A note is a page with its own first words. The lines are drawn in CSS.
  ruled: () => [],
  squared: () => [],
  dotted: () => [],
};

const DESIGNS = {
  pdf: { shape: "page", motifs: ["arcs", "columns", "discs"] },
  video: { shape: "reel", motifs: ["frames"] },
  podcast: { shape: "square", motifs: ["wave", "pulse"] },
  screenshot: { shape: "photo", motifs: ["horizon"] },
  note: {
    shape: "page",
    motifs: ["ruled", "squared", "dotted"],
    tones: LIGHT_TONES,
  },
  repo: { shape: "page", motifs: ["steps", "dots"] },
  office: { shape: "page", motifs: ["columns", "arcs", "discs"] },
  other: { shape: "page", motifs: ["discs", "dots", "arcs"] },
};

// FNV-1a: turns the text into a number.
function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1)
    h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

// mulberry32: a row of numbers from 0 to 1 that is the same for the same seed.
function seededRandom(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function coverArt(docType, title) {
  const type = Object.hasOwn(DESIGNS, docType) ? docType : "other";
  const { shape, motifs, tones = TONES } = DESIGNS[type];
  const rand = seededRandom(hash(`${type}\n${title || ""}`));
  const pick = (options) => options[Math.floor(rand() * options.length)];
  const tone = pick(tones);
  const motif = pick(motifs);
  return { shape, tone, motif, shapes: MOTIFS[motif](rand) };
}
