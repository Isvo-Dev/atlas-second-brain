// Only use content already returned for this view. Never rewrite a source ID or filename.
const filler = new Set(
  "this that with from into your about their through what when where which they some more have will using here these shows show video reel media clip saved captured visual silent audio tips steps guide tutorial lessons takeaways explains learn demonstrates create make easy simple quick best".split(
    " "
  )
);

function summary(doc) {
  const raw = String(doc.excerpt || doc.snippet || doc.preview || "");
  const text = (raw.split(/##\s*TL;DR\s*/i)[1] ?? raw)
    .split("##")[0]
    .replace(/https?:\/\/\S+|[*_`]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return /^(?:#|Captured reel\b|No (?:audio|transcript|speech))/i.test(text)
    ? ""
    : text;
}

export function reelTitle(doc) {
  const title = String(
    doc.title || doc.label || doc.originalFilename || ""
  ).trim();
  const stem = title.replace(/\.(mp4|mov|mkv|webm|m4v)$/i, "");
  const automatic =
    !stem ||
    (title === doc.originalFilename && !/\s/.test(stem)) ||
    /^(?:instagram|video|reel|clip|media|untitled|download|saved|ig|img|dm)(?:[\s_-]*(?:[\d_-]+|[\w-]{8,}))?$/i.test(
      stem
    ) ||
    /^(?:https?:|[a-f\d-]{12,}$|(?=\S*\d)[\w-]{10,}$)/i.test(stem);
  if (!automatic) return title;
  const sentence = summary(doc)
    .replace(
      /^(?:(?:this|the) (?:reel|video|clip) (?:explains|shows|demonstrates|covers|explores|features|presents|introduces|highlights)\s+)/i,
      ""
    )
    .split(/[.!?](?:\s|$)/)[0]
    .trim();
  if (!sentence) {
    const ref = String(doc.sourceId || doc.docId || doc.id || stem).slice(-6);
    return ref ? "Reel awaiting a summary · " + ref : title;
  }
  const short =
    sentence.length > 72
      ? sentence.slice(0, 72).replace(/\s+\S*$/, "") + "…"
      : sentence;
  return short[0].toLocaleUpperCase() + short.slice(1);
}

function terms(node) {
  const text = node.group === "video" ? summary(node) : node.excerpt || "";
  if (!text && node.label.startsWith("Reel awaiting a summary"))
    return new Set();
  const words =
    (node.label + " " + text)
      .toLowerCase()
      .match(/[\p{L}][\p{L}\p{N}]{3,}/gu) || [];
  return new Set(words.filter((w) => !filler.has(w) && !/\d{4}/.test(w)));
}

export function selectMapLinks(nodes, links) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const words = new Map(nodes.map((n) => [n.id, terms(n)]));
  const frequency = new Map();
  for (const set of words.values())
    for (const w of set) frequency.set(w, (frequency.get(w) || 0) + 1);
  const keep = [],
    candidates = [],
    degree = new Map();
  for (const link of links) {
    const a = byId.get(link.source),
      b = byId.get(link.target);
    if (!a || !b) continue;
    if (
      link.kind === "citation" ||
      (a.group !== "video" && b.group !== "video")
    ) {
      keep.push(link);
      continue;
    }
    // A common ingestion template can make even unrelated embeddings look close.
    const shared = [...words.get(a.id)]
      .filter(
        (w) =>
          words.get(b.id).has(w) &&
          frequency.get(w) <= Math.max(2, nodes.length * 0.45)
      )
      .sort(
        (x, y) => frequency.get(x) - frequency.get(y) || y.length - x.length
      );
    if (shared.length < 2 && !(shared[0]?.length >= 6 && link.weight >= 0.78))
      continue;
    candidates.push({ ...link, shared: shared.slice(0, 4) });
  }
  const score = (l) => l.weight + 0.04 * l.shared.length;
  candidates.sort(
    (a, b) =>
      score(b) - score(a) ||
      a.source.localeCompare(b.source) ||
      a.target.localeCompare(b.target)
  );
  for (const link of candidates) {
    const ids = [link.source, link.target];
    if (ids.some((id) => (degree.get(id) || 0) >= 3)) continue;
    keep.push(link);
    for (const id of ids) degree.set(id, (degree.get(id) || 0) + 1);
  }
  return keep;
}
