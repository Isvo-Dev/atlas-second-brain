// Links that say why: pure logic and wording for the Map. No "@/" imports here, so node can test it directly.
import { filterGroups, sourceType } from "./libraryView.mjs";

export const MODES = [
  {
    id: "entity",
    label: "By entity",
    help: "People, organisations and products that two items both name.",
  },
  {
    id: "idea",
    label: "By idea",
    help: "Two items that make the same point, or disagree about it.",
  },
  {
    id: "similar",
    label: "Similar text",
    help: "Items with a similar text. These lines do not say why.",
  },
];

// The Map names every kind of item in plain words, and gives each its own colour.
const NAMES = {
  video: ["Video", "Videos"],
  podcast: ["Podcast", "Podcasts"],
  meeting: ["Meeting", "Meetings"],
};
export const typeLabel = (kind) => NAMES[kind]?.[0] ?? sourceType(kind).label;

export function mapGroups(nodes) {
  const groups = filterGroups(
    nodes.filter((n) => n.kind !== "meeting"),
    (n) => n.kind
  ).map((g) => (NAMES[g.id] ? { ...g, label: NAMES[g.id][1] } : g));
  const meetings = nodes.length - groups[0].count;
  groups[0] = { ...groups[0], count: nodes.length };
  if (meetings)
    groups.push({ id: "meeting", label: "Meetings", count: meetings });
  return groups;
}

const REASON_TYPES = {
  person: "Person",
  organisation: "Organisation",
  product: "Product",
  idea: "Idea",
  own: "Your link",
};
export const reasonType = (link) =>
  link.opposite ? "Idea, may disagree" : (REASON_TYPES[link.type] ?? "Link");

/** More lines than this for each item cannot be read. The strongest stay. */
const LINES_PER_ITEM = 3;
const SMALL = 40;

/**
 * One line for two items, also when several names connect them. The strongest reason comes first and names the line.
 * @returns {{pairs: object[], total: number}} total: before the weakest were left out
 */
export function pairsFor(links, nodes, mode, only = null) {
  const byDoc = new Map(nodes.map((n) => [n.docId ?? n.id, n]));
  const pairs = new Map();
  for (const link of links) {
    if (link.kind !== mode || (only && link.key !== only)) continue;
    const a = byDoc.get(link.a.docId);
    const b = byDoc.get(link.b.docId);
    if (!a || !b || a === b) continue;
    const id = [a.id, b.id].sort().join("|");
    const pair = pairs.get(id) ?? {
      id,
      source: a.id,
      target: b.id,
      kind: mode,
      reasons: [],
    };
    pair.reasons.push(link);
    pairs.set(id, pair);
  }
  const all = [...pairs.values()].map((pair) => {
    pair.reasons.sort(
      (x, y) => (y.by === "person") - (x.by === "person") || y.weight - x.weight
    );
    const [first, ...rest] = pair.reasons;
    return {
      ...pair,
      own: first.by === "person",
      label: rest.length ? `${first.name} + ${rest.length}` : first.name,
      weight: Math.min(
        1,
        pair.reasons.reduce((sum, r) => sum + r.weight, 0)
      ),
    };
  });
  all.sort(
    (x, y) => y.own - x.own || y.weight - x.weight || (x.id < y.id ? -1 : 1)
  );
  if (nodes.length <= SMALL && all.length <= 2 * SMALL)
    return { pairs: all, total: all.length };
  // An item keeps its strongest lines, so that none loses all of them to a busy one.
  const count = new Map();
  const shown = all.filter(({ own, source, target }) => {
    const ends = [source, target];
    if (!own && ends.every((id) => (count.get(id) ?? 0) >= LINES_PER_ITEM))
      return false;
    for (const id of ends) count.set(id, (count.get(id) ?? 0) + 1);
    return true;
  });
  return { pairs: shown, total: all.length };
}

/** The names or ideas with their links, the most used first. */
export function namesIn(links, mode, search = "") {
  const wanted = search.trim().toLowerCase();
  const names = new Map();
  for (const link of links) {
    if (link.kind !== mode) continue;
    if (wanted && !link.name.toLowerCase().includes(wanted)) continue;
    const entry = names.get(link.key) ?? {
      key: link.key,
      name: link.name,
      type: reasonType(link),
      links: [],
      items: new Set(),
    };
    entry.links.push(link);
    entry.items.add(link.a.docId).add(link.b.docId);
    names.set(link.key, entry);
  }
  return [...names.values()].sort(
    (a, b) => b.items.size - a.items.size || a.name.localeCompare(b.name)
  );
}

const clock = (seconds) => {
  const s = Math.floor(seconds);
  const two = (n) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600);
  return h
    ? `${h}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`
    : `${Math.floor(s / 60)}:${two(s % 60)}`;
};
export const openLabel = ({ page, time }) =>
  page
    ? `Open page ${page}`
    : typeof time === "number"
      ? `Open at ${clock(time)}`
      : "Open";

/** Said after a link was removed, beside "Undo". */
export const removedText = (name) =>
  `Removed: ${name}. Atlas will not suggest this link again unless you undo it.`;

/** The words of a passage, with the name marked where it stands. */
export function markName(text, name) {
  const words = [
    name,
    ...name
      .split(/\s+/)
      .filter((w) => w.length > 2)
      .reverse(),
  ];
  for (const word of words) {
    const at = text.toLowerCase().indexOf(word.toLowerCase());
    if (at >= 0)
      return [
        text.slice(0, at),
        text.slice(at, at + word.length),
        text.slice(at + word.length),
      ];
  }
  return [text, "", ""];
}

/** What the Map says when there are no lines, or not yet all of them. */
export function progressText({ state, error }, mode) {
  if (error) return "The links did not load. Your items are not changed.";
  if (!state) return "Loading the links.";
  if (mode === "idea" && !state.ideas)
    return "Links by idea need the search model on this computer. It is not in use now.";
  if (state.reading)
    return state.done < state.of
      ? `Reading for links: ${state.done} of ${state.of} items done. You can go on working.`
      : "Comparing the ideas. You can go on working.";
  if (state.failed)
    return "The model on this computer did not answer. Atlas tries again when you open the Map.";
  return "";
}

// ---------------------------------------------------------------- where a line is on the screen

const phaseOf = ({ source, target }) => {
  const from = source?.id ?? source;
  const to = target?.id ?? target;
  let hash = 7;
  for (const c of String(from) + String(to))
    hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  return (hash % 997) / 997;
};

/** The point at `t` of a line between two points in pixels. It follows the shader in mapLinks.js. */
export function pointOnLine(link, p, q, t, finish) {
  // The shader works with y upwards.
  const dir = { x: q.x - p.x, y: p.y - q.y };
  const phase = phaseOf(link);
  if (finish === "drafting" || finish === "vellum") {
    const minor = Math.min(Math.abs(dir.x), Math.abs(dir.y));
    const diagonal = {
      x: Math.sign(dir.x) * minor,
      y: Math.sign(dir.y) * minor,
    };
    const split = 0.38 + 0.24 * phase;
    const along =
      Math.min(4 * t, 1) * split + Math.max(4 * t - 3, 0) * (1 - split);
    const across = Math.min(1, Math.max(0, t * 2 - 0.5));
    return {
      x: p.x + (dir.x - diagonal.x) * along + diagonal.x * across,
      y: p.y - ((dir.y - diagonal.y) * along + diagonal.y * across),
    };
  }
  const span = Math.max(0.01, Math.hypot(dir.x, dir.y));
  const bow =
    Math.min(span, 410) *
    (phase > 0.5 ? 1 : -1) *
    (finish === "deep" ? 0.036 : 0.105 + (link.own ? 0.045 : 0));
  const offset = 4 * t * (1 - t) * bow;
  return {
    x: p.x + dir.x * t + (-dir.y / span) * offset,
    y: p.y - (dir.y * t + (dir.x / span) * offset),
  };
}

const STEPS = 16;
function distance(point, a, b) {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const t = Math.max(
    0,
    Math.min(
      1,
      ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy || 1)
    )
  );
  return Math.hypot(point.x - a.x - t * dx, point.y - a.y - t * dy);
}

/**
 * The line under the mouse, or null.
 * @param {(node: object) => {x: number, y: number}|null} project - a node to pixels, null when it is behind the camera
 */
export function lineAt(links, point, project, finish, reach = 9) {
  let best = null;
  for (const link of links) {
    const p = project(link.source);
    const q = project(link.target);
    if (!p || !q) continue;
    let before = p;
    for (let i = 1; i <= STEPS; i++) {
      const next = pointOnLine(link, p, q, i / STEPS, finish);
      const away = distance(point, before, next);
      if (away <= reach && away < (best?.away ?? Infinity))
        best = { away, link };
      before = next;
    }
  }
  return best?.link ?? null;
}
