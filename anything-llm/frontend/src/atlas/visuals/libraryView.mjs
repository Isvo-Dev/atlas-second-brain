// Pure logic and wording for the Shelf, the Map list and the Analyst.
// No "@/" imports here, so node can test it directly.

// In the order of the filters. `plural` is the filter's label.
const TYPES = {
  pdf: { cls: "av-badge-indigo", label: "PDF", plural: "PDFs" },
  video: { cls: "av-badge-amber", label: "Reel", plural: "Reels" },
  podcast: { cls: "av-badge-amber", label: "Audio", plural: "Audio" },
  screenshot: { cls: "av-badge-sky", label: "Image", plural: "Images" },
  meeting: { cls: "av-badge-sky", label: "Meeting", plural: "Meetings" },
  note: { cls: "av-badge-emerald", label: "Note", plural: "Notes" },
  article: { cls: "av-badge-emerald", label: "Article", plural: "Articles" },
  repo: { cls: "av-badge-sky", label: "Repo", plural: "Repos" },
  office: { cls: "av-badge-sky", label: "Document", plural: "Documents" },
  other: { cls: "av-badge-sky", label: "File", plural: "Other files" },
};

// Every source has exactly one group. An unknown type counts as "other".
const groupOf = (docType) =>
  Object.hasOwn(TYPES, docType) ? docType : "other";

export function sourceType(docType) {
  return TYPES[groupOf(docType)];
}

const docTypeOf = (doc) => doc.docType;

export function filterGroups(docs, typeOf = docTypeOf) {
  const counts = {};
  for (const doc of docs) {
    const id = groupOf(typeOf(doc));
    counts[id] = (counts[id] || 0) + 1;
  }
  return [
    { id: "all", label: "All", count: docs.length },
    ...Object.keys(TYPES)
      .filter((id) => counts[id])
      .map((id) => ({ id, label: TYPES[id].plural, count: counts[id] })),
  ];
}

/** The topics of these sources with how many have each, from A to Z. */
export function topicGroups(docs) {
  const counts = new Map();
  for (const topic of docs.flatMap((doc) => doc.topics || []))
    counts.set(topic, (counts.get(topic) || 0) + 1);
  return [...counts]
    .map(([topic, count]) => ({ topic, count }))
    .sort((a, b) =>
      a.topic.localeCompare(b.topic, undefined, { sensitivity: "base" })
    );
}

const titleText = (doc) => doc.title;

function addedTime(createdAt) {
  if (!createdAt || !["string", "number"].includes(typeof createdAt))
    return NaN;
  return new Date(createdAt).getTime();
}

export function sortSources(docs, order, titleOf = titleText) {
  const byTitle = (a, b) =>
    String(titleOf(a) || "").localeCompare(
      String(titleOf(b) || ""),
      undefined,
      {
        sensitivity: "base",
        numeric: true,
      }
    );
  if (order === "title") return [...docs].sort(byTitle);
  const time = (doc) => {
    const added = addedTime(doc.createdAt);
    return Number.isNaN(added) ? -Infinity : added;
  };
  return [...docs].sort((a, b) => {
    const [timeA, timeB] = [time(a), time(b)];
    return timeA === timeB ? byTitle(a, b) : timeB > timeA ? 1 : -1;
  });
}

// The calendar week (from Monday) and the calendar month of `now`, in local
// time. The order of the sources stays as it is.
export function groupByAge(docs, now) {
  const today = new Date(now);
  const [year, month] = [today.getFullYear(), today.getMonth()];
  const sinceMonday = (today.getDay() + 6) % 7;
  const week = new Date(year, month, today.getDate() - sinceMonday).getTime();
  const groups = [
    { label: "This week", from: week, docs: [] },
    { label: "This month", from: new Date(year, month).getTime(), docs: [] },
    { label: "Earlier", from: -Infinity, docs: [] },
  ];
  const earlier = groups[2];
  for (const doc of docs) {
    const added = addedTime(doc.createdAt);
    (groups.find((g) => added >= g.from) || earlier).docs.push(doc);
  }
  return groups
    .filter((g) => g.docs.length > 0)
    .map((g) => ({ label: g.label, docs: g.docs }));
}

export function addedDate(createdAt) {
  const added = addedTime(createdAt);
  if (Number.isNaN(added)) return "";
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(added);
}

// Atlas knows pages and scenes, not minutes.
export function lengthText(doc) {
  const scenes = doc.docType === "video";
  const count = scenes ? doc.visualCues?.length : Number(doc.pageCount);
  if (!(count > 0)) return "";
  const unit = scenes ? "scene" : "page";
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

export function metaLine(doc) {
  const added = addedDate(doc.createdAt);
  return [
    sourceType(doc.docType).label,
    lengthText(doc),
    added && `Added ${added}`,
    doc.readNotice,
  ]
    .filter(Boolean)
    .join(" · ");
}

// A cover is narrow, so it names one fact. The list view shows all of them.
export function coverLine(doc) {
  const fact = doc.readNotice || lengthText(doc) || addedDate(doc.createdAt);
  return [sourceType(doc.docType).label, fact].filter(Boolean).join(" · ");
}

// Room above the web, and for the status line at the bottom.
const MAP_PAD = 28;
const MAP_PAD_BOTTOM = 56;
// Less room than this, in pixels, is of no use.
const MAP_MIN = 80;
// One node, or a few close together, must not fill the screen.
const MIN_DISTANCE = 100;

// The part of the Map that the control panel leaves free. The panel sits in
// the top left corner, so that part is beside it or below it.
export function freeArea({ width, height }, panel) {
  const room = (left, top) => {
    // Titles are wider than their nodes, so the sides get more room.
    const side = Math.min(110, Math.max(MAP_PAD, (width - left) * 0.12));
    return {
      left: left + side,
      top: top + MAP_PAD,
      width: width - left - 2 * side,
      height: height - top - MAP_PAD - MAP_PAD_BOTTOM,
    };
  };
  const whole = room(0, 0);
  if (!panel) return whole;
  const rooms = [room(panel.right, 0), room(0, panel.bottom)].filter(
    (r) => r.width >= MAP_MIN && r.height >= MAP_MIN
  );
  if (rooms.length === 0) return whole;
  return rooms.sort((a, b) => b.width * b.height - a.width * a.height)[0];
}

// Where to put a camera that looks straight along the z axis so that every
// node is in view, as large as it can be. `tanX` and `tanY` are the tangents
// of half the viewing angle, `margin` is the size of a node.
export function fitView(nodes, { tanX, tanY, margin }) {
  const placed = nodes.filter((n) =>
    [n.x, n.y, n.z].every((value) => Number.isFinite(value))
  );
  if (placed.length === 0) return null;
  const edges = (axis, tan) => ({
    high: Math.max(...placed.map((n) => n[axis] + margin + tan * n.z)),
    low: Math.min(...placed.map((n) => n[axis] - margin - tan * n.z)),
  });
  const x = edges("x", tanX);
  const y = edges("y", tanY);
  const depths = placed.map((n) => n.z);
  const nearest = Math.max(...depths);
  const cameraZ = Math.max(
    (x.high - x.low) / (2 * tanX),
    (y.high - y.low) / (2 * tanY),
    nearest + MIN_DISTANCE
  );
  return {
    x: (x.high + x.low) / 2,
    y: (y.high + y.low) / 2,
    // The point to look at, and to turn around: the middle of the web's depth.
    z: (nearest + Math.min(...depths)) / 2,
    cameraZ,
  };
}

export function filterSources(
  docs,
  { type = "all", topic = "", query = "", titleOf = titleText } = {}
) {
  const q = query.trim().toLowerCase();
  return docs.filter((doc) => {
    if (type !== "all" && groupOf(doc.docType) !== type) return false;
    if (topic && !doc.topics?.includes(topic)) return false;
    if (!q) return true;
    return [titleOf(doc), doc.title, doc.filename, doc.originalFilename]
      .filter(Boolean)
      .join(" ")
      .toLowerCase()
      .includes(q);
  });
}

export function countText(shown, total, active) {
  if (active) return `${shown} of ${total}`;
  return `${total} ${total === 1 ? "source" : "sources"}`;
}

// `storage` is a function because reading window.localStorage can throw.
export function loadChoice(storage, key, allowed) {
  try {
    const saved = storage().getItem(key);
    return allowed.includes(saved) ? saved : allowed[0];
  } catch {
    return allowed[0];
  }
}

export function saveChoice(storage, key, value) {
  try {
    storage().setItem(key, value);
  } catch {
    // The choice still holds until the page closes.
  }
}

// `updatedAt` is only set after a successful load, so an empty list without
// it means "not known yet", not "no sources".
export function sourceCount(meta) {
  if (meta?.updatedAt) {
    const count = meta.documents?.length || 0;
    return { state: count > 0 ? "ready" : "empty", count };
  }
  return { state: meta?.error ? "failed" : "loading", count: null };
}

const readsOneSource = (tool) => tool === "crossref" || tool === "breakdown";

export function readingText(tool, { state, count }, name) {
  if (state === "loading") return `Counting the sources in ${name}.`;
  if (state === "failed") return `The sources in ${name} could not be counted.`;
  if (state === "empty") return `${name} has no sources to read yet.`;
  if (!readsOneSource(tool)) {
    return count === 1
      ? `Reads the 1 source in ${name}.`
      : `Reads all ${count} sources in ${name}.`;
  }
  const one = `Reads 1 of ${count} sources in ${name}`;
  if (tool === "breakdown") return `${one}.`;
  return `${one} and compares it with the other sources there.`;
}

export function canRunAnalyst(tool, { state }, file) {
  if (state === "loading" || state === "empty") return false;
  return !readsOneSource(tool) || Boolean(file);
}

export function resultText(tool, kind) {
  if (tool === "frequency") {
    return "You get a ranked list with Rank, Item, Clients, Docs, Mentions, Sources.";
  }
  if (tool === "extract") {
    const columns =
      "You get a table with Item, Price, Seller, Source, Place in the source.";
    return kind === "offer"
      ? columns
      : `${columns} Price and Seller stay blank for this kind.`;
  }
  if (tool === "crossref") {
    return "You get the terms found in both, with the source and the place, and the terms that were not found.";
  }
  return "You get a summary, the steps, techniques, offers, names, web addresses and failed controls, each with its place in the source.";
}
