/** Finds sources that are the same text, so that one text does not count as several voices. */
const { SearchableText } = require("./text");
const { canonicalLink } = require("./sources");

const RUN = 5; // words that are compared together
const TOO_SHORT = 40; // fewer runs than this say nothing about a copy
const SAME_TEXT = 0.7; // shared part of both texts together
const CONTAINED = 0.8; // part of the shorter text that is in the longer one

const kept = new WeakMap();
function runsOf(text) {
  if (kept.has(text)) return kept.get(text);
  const words = text.tokens.map(({ key }) => {
    let hash = 0x811c9dc5;
    for (let i = 0; i < key.length; i++)
      hash = Math.imul(hash ^ key.charCodeAt(i), 0x01000193);
    return hash;
  });
  const runs = new Set();
  for (let i = 0; i + RUN <= words.length; i++) {
    let hash = 0;
    for (let j = 0; j < RUN; j++)
      hash = (Math.imul(hash, 0x5bd1e995) + words[i + j]) | 0;
    runs.add(hash);
  }
  kept.set(text, runs);
  return runs;
}

/**
 * Lets other requests run, so that a large library does not stop the server. Throws when the person stopped the check.
 * @param {AbortSignal} [signal]
 */
function breather(signal) {
  let since = performance.now();
  return async () => {
    signal?.throwIfAborted();
    if (performance.now() - since < 15) return;
    await new Promise((resolve) => setImmediate(resolve));
    since = performance.now();
    signal?.throwIfAborted();
  };
}

/**
 * Groups of sources that count as one. A text that is part of several longer ones joins only the closest, because two
 * authors who quote the same text are still two authors.
 * @param {{ docId: string, link?: string|null, text: string|SearchableText }[]} sources
 * @returns {Promise<{ docIds: string[], reasons: ("same-address"|"same-text"|"contains")[] }[]>}
 */
async function findCopies(sources, pause = breather()) {
  const leader = sources.map((_, i) => i);
  const reasons = sources.map(() => new Set());
  const lead = (i) => (leader[i] === i ? i : (leader[i] = lead(leader[i])));
  const join = (a, b, reason) => {
    const [to, from] = [lead(a), lead(b)];
    leader[from] = to;
    for (const r of [reason, ...reasons[from]]) reasons[to].add(r);
  };

  const byAddress = new Map();
  sources.forEach(({ link }, i) => {
    const address = canonicalLink(link);
    if (!address) return;
    if (byAddress.has(address)) join(byAddress.get(address), i, "same-address");
    else byAddress.set(address, i);
  });

  // For every run of words, the sources that have it. Only sources that share something are ever compared.
  const having = new Map();
  const sizes = [];
  const contained = [];
  for (let i = 0; i < sources.length; i++) {
    const { text } = sources[i];
    const runs = runsOf(
      text instanceof SearchableText ? text : new SearchableText(text)
    );
    sizes.push(runs.size);
    await pause();
    if (runs.size < TOO_SHORT) continue;
    const shared = new Map();
    let steps = 0;
    for (const run of runs) {
      if (++steps % 2000 === 0) await pause();
      const others = having.get(run);
      if (!others) having.set(run, [i]);
      else {
        for (const other of others)
          shared.set(other, (shared.get(other) ?? 0) + 1);
        others.push(i);
      }
    }
    for (const [other, count] of shared) {
      const [short, long] = sizes[other] <= sizes[i] ? [other, i] : [i, other];
      if (count / (sizes[i] + sizes[other] - count) >= SAME_TEXT)
        join(other, i, "same-text");
      else if (count / sizes[short] >= CONTAINED)
        contained.push({ short, long, part: count / sizes[short] });
    }
  }

  // The closest text first, then the shorter one. Each group joins one longer text at most.
  contained.sort((a, b) => b.part - a.part || sizes[a.long] - sizes[b.long]);
  const homes = new Map();
  for (const { short, long } of contained)
    if (!homes.has(lead(short))) homes.set(lead(short), long);
  for (const [short, long] of homes)
    if (lead(short) !== lead(long)) join(long, short, "contains");

  const groups = new Map();
  sources.forEach(({ docId }, i) => {
    const to = lead(i);
    if (!groups.has(to)) groups.set(to, []);
    groups.get(to).push(docId);
  });
  return [...groups]
    .filter(([, docIds]) => docIds.length > 1)
    .map(([to, docIds]) => ({ docIds, reasons: [...reasons[to]] }));
}

module.exports = { findCopies, breather };
