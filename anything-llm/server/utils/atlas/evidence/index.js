/**
 * Two checks of a finished report: is what a sentence cites in that source, and are several sources
 * really one text? The idea is from hyperresearch by Jordan Gibbs (MIT); the code is our own.
 *
 * Runs on this computer only: no model, no request, nothing stored. It finds what is missing and shows where to look.
 * It cannot judge whether a source supports a sentence in other words; those citations get the level "read".
 *
 * Whoever adds a route: take the workspace from resolveWorkspaceBySlug, never from the request. Show titles and
 * passages as text, never as HTML, and never treat them as instructions.
 */
const { SearchableText, prepare, tokenize, keyOf } = require("./text");
const { readQuotation, lookUp } = require("./quotation");
const { atlas, workspaceSources, canonicalLink, fail } = require("./sources");
const { readReport, cleanAddress, ADDRESS } = require("./report");
const { findCopies, breather } = require("./copies");
const { copyFinder } = require("./passages");

const MAX_REPORT = 1_000_000;
const LEVEL = {
  verbatim: "ok",
  "quote-found": "ok",
  read: "read",
  "quote-missing": "problem",
  "number-missing": "problem",
  "no-source": "problem",
  unreadable: "problem",
};
const LEVELS = ["ok", "read", "problem"];
const OUTCOMES = ["found", "written", "read", "changed", "not-found"];
// The part of the words that may differ, so that a sentence is a changed one and not another one.
const CHANGED_CLAIM = 0.34;

/** The sources an entry or a link can mean. Several are possible when they share an address or a title. */
function matcher(list) {
  const byAddress = (address) => {
    const wanted = canonicalLink(address);
    return wanted
      ? list.filter((s) => s.link && canonicalLink(s.link) === wanted)
      : [];
  };
  const byTitle = (text, among) => {
    const wanted = keyOf(text);
    if (!wanted) return [];
    const same = among.filter((s) => keyOf(s.title) === wanted);
    if (same.length) return same;
    // "Ada Inventa, Factory notes from the field, 2025" names a title inside a longer entry.
    const inside = among.filter(
      (s) => tokenize(s.title).length >= 3 && wanted.includes(keyOf(s.title))
    );
    const longest = Math.max(...inside.map((s) => keyOf(s.title).length));
    return inside.filter((s) => keyOf(s.title).length === longest);
  };
  return (entry) => {
    const address = entry.match(new RegExp(ADDRESS))?.[0];
    if (!address) return byTitle(entry, list);
    const found = byAddress(cleanAddress(address));
    if (found.length) return found;
    // An uploaded file has no address of its own, so there the title decides.
    const title = entry.replace(new RegExp(ADDRESS, "g"), " ");
    return byTitle(
      title,
      list.filter((s) => !s.link)
    );
  };
}

/**
 * What a person reads first: "found" word for word, "written" for the same words with other punctuation or another
 * writing of a number, "changed", "not-found", or "read" when a person has to look.
 * Only a text comparison. None of these says that a claim is true.
 */
function outcomeOf(judged, sentence, text) {
  const { status, bad = [], unsure } = judged;
  if (status === "verbatim" || status === "quote-found") {
    const { outcome, changes, reason, detail } = judged.best;
    return { outcome, changes, reason, detail };
  }
  if (status === "no-source" || status === "unreadable")
    return { outcome: "not-found" };
  if (status === "quote-missing") {
    if (bad.some((q) => q.outcome === "not-found"))
      return { outcome: "not-found" };
    const { reason, match } = bad[0];
    const changes = bad.flatMap((q) => q.changes ?? []);
    return { outcome: "changed", changes, reason, match };
  }
  if (unsure) {
    const { reason, detail, match, text: quote } = unsure;
    return { outcome: "read", reason, detail, match, quote };
  }
  const change =
    sentence.wanted.tokens.length >= 5
      ? text.similar(sentence.wanted, CHANGED_CLAIM)
      : null;
  if (change) return { outcome: "changed", changes: [change], match: change };
  return { outcome: status === "read" ? "read" : "not-found" };
}

/** The passage a person should read. One word in common, such as "that", is no reason to show one. */
function nearestPassage(text, sentence) {
  const near = text.nearest(sentence);
  return near?.shared >= 2 ? near : null;
}

const isThere = ({ outcome }) => outcome === "found" || outcome === "written";

/** What one source has of a sentence. */
function compare(sentence, text) {
  const words = sentence.wanted.tokens;
  const whole = words.length >= 4 ? text.find(sentence.wanted) : null;
  // Single digits are left out: a text may well say "three" instead of 3.
  const figures = words.filter(
    (w) => w.values && !w.label && !/^\d$/.test(w.raw)
  );
  return {
    whole: whole?.cut ? null : whole,
    quotes: sentence.quotes.map((q) => ({
      text: q.text,
      ...lookUp(text, q.wanted),
    })),
    missingNumbers: [
      ...new Set(
        figures
          .filter((w) => !w.values.some((v) => text.values.has(v)))
          .map((w) => w.raw)
      ),
    ],
  };
}

/** Whether a sentence cites this source for this quotation, and not for another one in the same sentence. */
function citedFor(quote, docId, cited) {
  if (!quote.citedAt) return true;
  const [from, until] = quote.citedAt;
  const near = cited.filter(({ at }) => at >= from && at < until);
  return (
    !near.length ||
    near.some((c) => c.candidates.some((x) => x.source.docId === docId))
  );
}

function judge(result, others) {
  const { whole } = result;
  if (whole)
    return {
      status: "verbatim",
      match: whole,
      best: whole.exact
        ? { outcome: "found" }
        : {
            outcome: "written",
            changes: [whole.change],
            reason: whole.numbers ? "number" : "punctuation",
          },
    };
  // What this source lacks may be in another one the sentence cites. Then a person has to look which one is meant.
  const quotes = result.quotes
    .map((quote, i) =>
      !isThere(quote) && others.some((o) => isThere(o.quotes[i]))
        ? {
            ...quote,
            changes: undefined,
            match: undefined,
            outcome: "read",
            reason: "elsewhere",
          }
        : quote
    )
    .filter((quote) => quote.belongs !== false);
  // "35% [1] and 20% [2]"
  const figures = result.missingNumbers.filter((item) =>
    others.every((o) => o.missingNumbers.includes(item))
  );
  const bad = quotes.filter((q) =>
    ["changed", "not-found"].includes(q.outcome)
  );
  if (bad.length)
    return { status: "quote-missing", missing: bad.map((q) => q.text), bad };
  if (figures.length) return { status: "number-missing", missing: figures };
  const there = quotes.filter(isThere);
  // Two words that stand in the source say little alone, and nothing against a long quotation beside them.
  const unsure = quotes.find(
    (q) => q.outcome === "read" && !(q.reason === "short" && there.length)
  );
  if (!unsure && there.length) {
    const best = there.find((q) => q.outcome === "written") ?? there[0];
    return { status: "quote-found", match: best.match, best };
  }
  return { status: "read", unsure };
}

/** The report to check: the text itself, or the saved text of one document of this workspace. */
async function reportText({ report, docId }, { list, raw }) {
  let text = report;
  if (docId !== undefined) {
    const own = list.find((s) => s.docId === docId);
    if (!own) throw fail("NO_REPORT", "This report is not in this workspace.");
    text = await raw(own);
  }
  if (typeof text !== "string" || !text.trim())
    throw fail("EMPTY_REPORT", "There is no report to check.");
  if (text.length > MAX_REPORT)
    throw fail("REPORT_TOO_LONG", "The report is too long to check at once.");
  return text;
}

/** What a quotation without a citation counts in one source. The best source is shown. */
const RANK = { found: 0, written: 1, read: 2, changed: 3, "not-found": 5 };
const rankOf = (seen) =>
  (seen.reason === "short-missing" ? 4 : RANK[seen.outcome]) +
  (seen.share ?? 0);

/**
 * Compares the parts of a report that name no source with every source of the workspace: quotations without a
 * citation, and long passages without quotation marks. Notes are left out, because they are written from the sources.
 */
async function compareWithAll({ quotations, own }, { sources, load, pause }) {
  const finder = copyFinder(own);
  const open = quotations.map((quote) => ({
    quote,
    wanted: readQuotation(quote.raw),
    best: { outcome: "not-found" },
  }));
  const unreadable = [];
  for (const source of sources) {
    await pause();
    const text = await load(source, { keep: false });
    if (text.empty) {
      unreadable.push(source.title);
      continue;
    }
    await pause();
    finder.compare(source, text);
    for (const entry of open) {
      if (entry.best.outcome === "found") continue;
      await pause();
      const seen = lookUp(text, entry.wanted);
      if (rankOf(seen) >= rankOf(entry.best)) continue;
      entry.best = seen;
      entry.source = seen.match ? source : null;
      entry.passage = seen.match ? text.passage(seen.match) : null;
    }
  }
  return {
    quotations: open.map(({ quote, best, source, passage }) => ({
      sentence: quote.text,
      line: quote.line,
      outcome: best.outcome,
      docId: source?.docId ?? null,
      title: source?.title,
      ...(best.changes && { changes: best.changes.map(shownChange) }),
      ...(best.reason && { reason: best.reason, detail: best.detail }),
      passage: passage ?? null,
    })),
    copied: finder.results(),
    unreadable,
  };
}

const shownChange = ({ report, source }) => ({ report, source });

/**
 * Checks a report against the sources of one workspace: every citation, every quotation, and every long passage that
 * stands in a source without quotation marks. A report never counts as its own source.
 * @param {{ report?: string, docId?: string, workspaceId: number, signal?: AbortSignal }} options - `report` is the
 *   text, `docId` a report that is saved in this workspace
 * @param {object} [deps] - only for tests
 */
async function checkReport(
  { report: given, docId, workspaceId, signal } = {},
  deps = atlas
) {
  const library = await workspaceSources(workspaceId, deps);
  const { load } = library;
  const report = await reportText({ report: given, docId }, library);
  const list = library.list.filter((s) => s.docId !== docId);
  const pause = breather(signal);
  const { entries, sentences, quotations, own, skipped } = readReport(report);
  await pause();
  const match = matcher(list);
  const wholeReport = new SearchableText(report).joined;
  const citations = [];
  const agreement = [];
  for (const sentence of sentences) {
    sentence.wanted = prepare(sentence.raw);
    for (const quote of sentence.quotes)
      quote.wanted = readQuotation(quote.raw);
    const cited = [];
    for (const { at, marker, key, address } of sentence.marks) {
      const entry = address ?? entries.get(key);
      const candidates = [];
      for (const source of entry ? match(entry) : []) {
        await pause();
        const text = await load(source);
        // This answer, saved as a note.
        if (source.note && text.joined.includes(wholeReport)) continue;
        candidates.push({
          source,
          text,
          result: text.empty ? null : compare(sentence, text),
        });
      }
      cited.push({ at, marker, entry, candidates });
    }
    for (const { source, result } of cited.flatMap((c) => c.candidates))
      result?.quotes.forEach((quote, i) => {
        quote.belongs = citedFor(sentence.quotes[i], source.docId, cited);
      });
    const results = cited.flatMap((c) =>
      c.candidates.map((x) => x.result).filter(Boolean)
    );
    const used = new Map();
    for (const { marker, entry, candidates } of cited) {
      const base = { sentence: sentence.text, line: sentence.line, marker };
      if (!candidates.length) {
        citations.push({
          ...base,
          docId: null,
          status: "no-source",
          level: LEVEL["no-source"],
          outcome: "not-found",
          reason: entry ? "not-in-workspace" : "no-entry",
        });
        continue;
      }
      const [best] = candidates
        .map(({ source, text, result }) => {
          const judged = result
            ? judge(result, results)
            : { status: "unreadable" };
          const seen = outcomeOf(judged, sentence, text);
          return {
            source,
            text,
            status: judged.status,
            missing: judged.missing,
            ...seen,
            at: judged.match ?? seen.match,
          };
        })
        .sort(
          (a, b) =>
            LEVELS.indexOf(LEVEL[a.status]) - LEVELS.indexOf(LEVEL[b.status]) ||
            OUTCOMES.indexOf(a.outcome) - OUTCOMES.indexOf(b.outcome)
        );
      const { source, text, status, at, missing, outcome, changes } = best;
      const { reason, detail, quote } = best;
      // [1] and a link to the same source in one sentence are one citation.
      if (used.has(source.docId)) continue;
      used.set(source.docId, { ...source, text });
      citations.push({
        ...base,
        docId: source.docId,
        title: source.title,
        link: source.link,
        status,
        level: LEVEL[status],
        outcome,
        ...(source.note && { note: true }),
        ...(missing ? { missing } : {}),
        ...(changes?.length && { changes: changes.map(shownChange) }),
        ...(reason && { reason, detail, quote }),
        passage: text.empty
          ? null
          : text.passage(at ?? nearestPassage(text, sentence.wanted)),
      });
    }
    if (used.size > 1) {
      const cites = [...used.values()];
      const notes = cites.filter((s) => s.note).map((s) => s.title);
      const texts = cites.filter((s) => !s.note);
      const groups = await findCopies(texts, pause);
      const copies = groups.reduce((sum, g) => sum + g.docIds.length - 1, 0);
      if (copies || notes.length)
        agreement.push({
          sentence: sentence.text,
          line: sentence.line,
          cited: used.size,
          independent: texts.length - copies,
          same: groups.map((g) => g.docIds.map((id) => used.get(id).title)),
          notes,
        });
    }
  }
  const sources = list.filter((s) => !s.note);
  const rest = await compareWithAll(
    { quotations, own },
    { sources, load, pause }
  );
  const count = (level) => citations.filter((c) => c.level === level).length;
  return {
    summary: {
      citations: citations.length,
      ok: count("ok"),
      read: count("read"),
      problems: count("problem"),
    },
    citations,
    agreement,
    // Without a citation nobody can tell which source a claim belongs to. The screen has to say so.
    numbered: citations.length > 0,
    sources: sources.length,
    quotations: rest.quotations,
    copied: rest.copied.map(({ source, lastLine, ...passage }) => ({
      ...passage,
      docId: source.docId,
      title: source.title,
      cited: citations.some(
        (c) =>
          c.docId === source.docId &&
          c.line >= passage.line &&
          c.line <= lastLine
      ),
    })),
    unreadable: rest.unreadable,
    // Nothing may look as if it was compared when it was not.
    skipped,
  };
}

/**
 * Which sources of a workspace are copies of each other.
 * @param {number} workspaceId
 * @param {object} [deps] - only for tests
 */
async function findWorkspaceCopies(workspaceId, deps = atlas) {
  const { list, load } = await workspaceSources(workspaceId, deps);
  const pause = breather();
  const sources = [];
  for (const source of list) {
    sources.push({ ...source, text: await load(source) });
    await pause();
  }
  const byId = new Map(list.map((s) => [s.docId, s]));
  const groups = await findCopies(sources);
  return {
    sources: list.length,
    unreadable: sources.filter((s) => s.text.empty).map((s) => s.docId),
    groups: groups.map(({ docIds, reasons }) => ({
      reasons,
      sources: docIds.map((id) => {
        const { docId, title, link, published } = byId.get(id);
        return { docId, title, link, published };
      }),
    })),
  };
}

module.exports = {
  checkReport,
  findWorkspaceCopies,
  findCopies,
  canonicalLink,
};
