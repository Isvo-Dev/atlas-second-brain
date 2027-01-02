/**
 * The links between the sources of one workspace: by a name that both use, by an idea that both hold, and the ones a person made.
 * A link stands only when both sides have a passage that is really in the saved text now. So a source that was deleted or
 * changed has no old links. What a person removed does not come back.
 *
 * Everything here takes a workspace that the caller has already checked for this user.
 */
const { findNames, findPlaces, tokensOf } = require("./entities");
const { findSentences, pieceAround } = require("./sentences");
const { placeOf, readable } = require("./text");
const { pack, closeness, toBuffer, fromBuffer } = require("./vectors");
const read = require("./read");
const store = require("./store");
const { inTurns, untilChat, whenChatIsQuiet } = require("../chatFirst");

/** A name in more sources than this tells none of them apart: at least 8, or a part of all. */
const MOST_SOURCES = 8;
const MOST_SHARE = 0.15;
/** Two claims closer than this are shown to the model, which decides. Chosen on the invented library in tests/links. */
const CLOSE = 0.6;
/** So many other sources are compared for each source, the closest first. */
const NEIGHBOURS = 8;
/** The closest ideas of two sources are not always the shared ones, so for close sources a few more are compared. */
const TRIES = 3;
const CLOSER = 0.63;
const LOCAL_EMBEDDERS = ["ollama", "native"];
/** So many failures in a row mean that the model does not run. */
const MODEL_DOWN = 3;
/** Changed only by tests. */
const LINK_PACE = { retryMs: 60_000, startMs: 15_000 };

// ------------------------------------------------------------------ the sources

/** @type {Map<string, object>} what was worked out for a text, by its hash. Only the latest are kept. */
const worked = new Map();
function* workOut(text) {
  const hash = read.hashOf(text);
  let known = worked.get(hash);
  if (!known) {
    known = {
      hash,
      tokens: tokensOf(text),
      sentences: yield* findSentences(text),
    };
    worked.set(hash, known);
    if (worked.size > 1000) worked.delete(worked.keys().next().value);
  }
  return known;
}

/** Loaded late, because documents.js loads the topics, and those load this. */
async function sourcesOf(workspace) {
  const { getWorkspaceDocumentsMeta } = require("../documents");
  const { savedText } = require("../savedText");
  const sources = [];
  const turns = inTurns();
  for (const meta of await getWorkspaceDocumentsMeta(workspace)) {
    if (!meta.docpath) continue;
    await turns.rest();
    const text = await savedText(meta);
    if (!text.trim()) continue;
    sources.push({ ...meta, text, ...(await turns.run(workOut(text))) });
  }
  return sources;
}

const passageOf = (source, { start, text }) => ({
  docId: source.docId,
  sourceId: source.sourceId,
  text,
  shown: readable(text).replace(/\s+/g, " "),
  start,
  page: null,
  time: null,
  ...placeOf(source.text, start, start + text.length),
});

/** The place that says most: a whole sentence before a line in a list. */
function bestPlace(source, places) {
  let best = null;
  for (const { at, length } of places) {
    const sentence = source.sentences.find(
      ({ start, end }) => at >= start && at + length <= end
    );
    if (!sentence) continue;
    const size = sentence.text.length;
    const score =
      Math.min(size, 160) + (/[.!?]["'”’)]*$/.test(sentence.text) ? 100 : 0);
    if (!best || score > best.score) best = { score, sentence, at, length };
  }
  return (
    best && passageOf(source, pieceAround(best.sentence, best.at, best.length))
  );
}

/** A copy of a document, or a note and the source that it was written from. Their links say nothing new. */
const sameThing = (a, b) =>
  a.hash === b.hash ||
  [
    [a, b],
    [b, a],
  ].some(([note, source]) =>
    (note.citations ?? []).some((one) => one?.source_id === source.sourceId)
  );

const pairsOf = (list) =>
  list.flatMap((a, i) => list.slice(i + 1).map((b) => [a, b]));

// ------------------------------------------------------------------ links by name

const isRead = (found, source) =>
  found.sources[source.docId]?.hash === source.hash;

function* linksByName(sources, found) {
  const names = yield* findNames(
    sources
      .filter((source) => isRead(found, source))
      .flatMap((source) =>
        found.sources[source.docId].entities.map((one) => ({
          docId: source.docId,
          ...one,
        }))
      ),
    sources.map((source) => source.text)
  );
  /** @type {Map<string, {source: object, passage: object}[]>} */
  const holders = new Map();
  for (const source of sources)
    for (const [key, places] of yield* findPlaces(
      names,
      source.text,
      source.tokens
    )) {
      yield;
      const passage = bestPlace(source, places);
      if (!passage) continue;
      if (!holders.has(key)) holders.set(key, []);
      holders.get(key).push({ source, passage });
    }
  const most = Math.max(MOST_SOURCES, Math.ceil(sources.length * MOST_SHARE));
  const everywhere = [];
  const links = [];
  for (const { key, name, type } of names) {
    yield;
    const list = holders.get(key) ?? [];
    if (list.length > most) {
      everywhere.push(name);
      continue;
    }
    for (const [a, b] of pairsOf(list)) {
      if (sameThing(a.source, b.source)) continue;
      links.push({
        id: `entity|${key}|${[a.source.docId, b.source.docId].sort().join("|")}`,
        kind: "entity",
        type,
        key,
        name,
        reason: `Both name ${name}`,
        by: "atlas",
        // A name that few sources have says more.
        weight: 1 / Math.max(1, list.length - 1),
        a: a.passage,
        b: b.passage,
      });
    }
  }
  return { links, everywhere };
}

// ------------------------------------------------------------------ links by idea

const pairKey = (a, b) =>
  [a, b]
    .map(({ source, idea }) => `${source.hash}:${idea.start}`)
    .sort()
    .join("|");

/**
 * For every two sources their closest ideas, the closest sources first.
 * @returns {Generator<void, {near: number, tries: object[]}[]>}
 */
function* ideaCandidates(sources, found) {
  // Taken together first: what was found can change between two turns.
  const known = sources
    .filter((source) => isRead(found, source))
    .map((source) => ({ source, ...found.sources[source.docId] }));
  const ready = [];
  for (const { source, ideas, vectors } of known) {
    yield;
    const packed = vectors && fromBuffer(Buffer.from(vectors, "base64"));
    if (packed?.count === ideas.length && ideas.length)
      ready.push({ source, ideas, packed });
  }
  const pairs = [];
  for (const [a, b] of pairsOf(ready)) {
    yield;
    if (sameThing(a.source, b.source)) continue;
    const close = [];
    for (let i = 0; i < a.packed.count; i++)
      for (let j = 0; j < b.packed.count; j++) {
        const near = closeness(a.packed, i, b.packed, j);
        if (near >= CLOSE) close.push({ near, i, j });
      }
    if (!close.length) continue;
    close.sort((x, y) => y.near - x.near);
    pairs.push({
      near: close[0].near,
      ids: [a.source.docId, b.source.docId],
      tries: close
        .filter(({ near }, n) => !n || (n < TRIES && near >= CLOSER))
        .map(({ near, i, j }) => ({
          near,
          a: { source: a.source, idea: a.ideas[i] },
          b: { source: b.source, idea: b.ideas[j] },
        })),
    });
  }
  pairs.sort((x, y) => y.near - x.near);
  const count = new Map();
  return pairs.filter(({ ids }) => {
    if (ids.every((id) => (count.get(id) ?? 0) >= NEIGHBOURS)) return false;
    for (const id of ids) count.set(id, (count.get(id) ?? 0) + 1);
    return true;
  });
}

const ideaPassage = ({ source, idea }) => {
  const text = source.text.slice(idea.start, idea.end);
  return passageOf(
    source,
    pieceAround({ start: idea.start, text }, idea.start, 0)
  );
};

function* linksByIdea(sources, found) {
  // One idea gets one name: the one of the closest two passages, when the names are alike. It is never handed on from passage to
  // passage.
  const called = new Map();
  const links = [];
  for (const { tries } of yield* ideaCandidates(sources, found)) {
    yield;
    const right = tries.find(({ a, b }) => found.pairs[pairKey(a, b)]);
    if (!right) continue;
    const { a, b, near } = right;
    const { idea, opposite } = found.pairs[pairKey(a, b)];
    const [x, y] = [a, b].map(
      ({ source, idea }) => `${source.hash}:${idea.start}`
    );
    const name =
      [called.get(x), called.get(y)].find(
        (known) => known && read.alike(known, idea)
      ) ?? idea;
    if (!called.has(x) && !called.has(y)) called.set(x, name).set(y, name);
    links.push({
      id: `idea|${[a.source.docId, b.source.docId].sort().join("|")}`,
      kind: "idea",
      type: "idea",
      key: name.toLowerCase(),
      name,
      opposite,
      reason: opposite
        ? `They may disagree about this: ${name}`
        : `Both are about this: ${name}`,
      by: "atlas",
      weight: Math.min(1, near),
      a: ideaPassage(a),
      b: ideaPassage(b),
    });
  }
  return links;
}

// ------------------------------------------------------------------ what a person decided

const isOf = (id) => (source) => source.sourceId === id || source.docId === id;

function ownLinks(sources, decisions) {
  return decisions.links.flatMap((link) => {
    const sides = [link.a, link.b].map((side) => {
      const source = sources.find(isOf(side.sourceId ?? side.docId));
      if (!source) return null;
      const at = side.text ? source.text.indexOf(side.text) : -1;
      return at < 0
        ? {
            docId: source.docId,
            sourceId: source.sourceId,
            text: null,
            shown: null,
            start: null,
            page: null,
            time: null,
          }
        : passageOf(source, { start: at, text: side.text });
    });
    if (sides.includes(null)) return [];
    const kind = link.about === "entity" ? "entity" : "idea";
    return [
      {
        id: link.id,
        kind,
        type: "own",
        key: link.reason.toLowerCase(),
        name: link.reason,
        reason: link.reason,
        by: "person",
        weight: 1,
        a: sides[0],
        b: sides[1],
      },
    ];
  });
}

const isRefused = (decisions, { kind, key, a, b }) =>
  decisions.refused.some(
    (one) =>
      one.kind === kind &&
      (kind !== "entity" || one.name === key) &&
      [one.a, one.b].sort().join("|") ===
        [a.sourceId, b.sourceId].sort().join("|")
  );

// ------------------------------------------------------------------ all links of a workspace

/** @type {Map<number, {signature: string, found: Promise<{links: object[], everywhere: string[]}>}>} */
const answers = new Map();

function* linksIn(sources, found) {
  const { links, everywhere } = yield* linksByName(sources, found);
  return {
    links: [...links, ...(yield* linksByIdea(sources, found))],
    everywhere,
  };
}

/** What Atlas found itself. With many sources this takes seconds, so it is done in turns, and a chat goes first. */
function foundLinks(workspace, sources) {
  const found = read.readFound(workspace);
  const signature = JSON.stringify([
    sources.map((one) => [
      one.docId,
      one.hash,
      one.citations?.length ?? 0,
      isRead(found, one),
    ]),
    Object.keys(found.pairs).length,
  ]);
  const known = answers.get(workspace.id);
  if (known?.signature === signature) return known.found;
  const answer = {
    signature,
    found: inTurns({ afterChat: true }).run(linksIn(sources, found)),
  };
  answers.set(workspace.id, answer);
  answer.found.catch(() => {
    if (answers.get(workspace.id) === answer) answers.delete(workspace.id);
  });
  return answer.found;
}

async function compute(workspace, sources) {
  const { links, everywhere } = await foundLinks(workspace, sources);
  // A source can be deleted, and a person can decide something, while this is worked out.
  const { Document } = require("../../../models/documents");
  const rows = await Document.forWorkspace(workspace.id);
  const here = new Set(rows.map(({ docId }) => docId));
  const decisions = store.readDecisions(workspace.slug);
  return {
    links: [
      ...ownLinks(sources, decisions),
      ...links.filter((link) => !isRefused(decisions, link)),
    ].filter(({ a, b }) => here.has(a.docId) && here.has(b.docId)),
    everywhere,
  };
}

const canCompareIdeas = () =>
  LOCAL_EMBEDDERS.includes(process.env.EMBEDDING_ENGINE || "native");

/**
 * @returns {Promise<{links: object[], everywhere: string[], state: {reading: boolean, failed: boolean, done: number, of: number, ideas: boolean}}>}
 */
async function linksOfWorkspace(workspace) {
  const sources = await sourcesOf(workspace);
  const answer = await compute(workspace, sources);
  const found = read.readFound(workspace);
  const done = sources.filter((source) => isRead(found, source)).length;
  const job = jobs.get(workspace.id);
  if (done < sources.length || !job?.finished) queueLinks(workspace);
  const now = jobs.get(workspace.id);
  return {
    ...answer,
    state: {
      reading: Boolean(now?.running),
      failed: Boolean(now?.failedAt),
      done,
      of: sources.length,
      ideas: canCompareIdeas(),
    },
  };
}

/**
 * The links of one source, for other parts of Atlas. It gives what is known now and never throws. Reading goes on in the
 * background; `whenRead` waits for it.
 * @param {{workspace: object, docpath: string}} source
 * @returns {Promise<{docpath: string, title: string, kind: "entity"|"idea", name: string, reason: string, a: object, b: object}[]>}
 *   `a` is the passage of this source and `b` the one of the other: { text, shown, page, time, start, docId, sourceId }.
 *   `text` is the exact piece of the saved text, and `shown` the same without signs. A link that a person made can have
 *   `text: null`.
 */
async function linksOf({ workspace, docpath }) {
  try {
    const { links } = await linksOfWorkspace(workspace);
    const byId = new Map(
      (await sourcesOf(workspace)).map((source) => [source.docId, source])
    );
    const own = [...byId.values()].find((source) => source.docpath === docpath);
    if (!own) return [];
    return links
      .filter(({ a, b }) => a.docId === own.docId || b.docId === own.docId)
      .sort((x, y) => y.weight - x.weight)
      .map(({ kind, name, reason, by, a, b }) => {
        const [mine, other] = a.docId === own.docId ? [a, b] : [b, a];
        const source = byId.get(other.docId);
        return {
          docpath: source.docpath,
          title: source.title,
          kind,
          name,
          reason,
          by,
          a: mine,
          b: other,
        };
      });
  } catch (error) {
    console.error("[Atlas] Links of a source:", error.message);
    return [];
  }
}

// ------------------------------------------------------------------ reading in the background

/** @type {Map<number, {running: Promise<void>|null, again: boolean, finished: boolean, failedAt: number|null}>} */
const jobs = new Map();
/** One workspace after the other: the model does one thing at a time. */
let line = Promise.resolve();

/** A chat stops the model, and afterwards the same question is asked again. */
const patient = (ask) => async (prompt, schema) => {
  for (;;) {
    await whenChatIsQuiet();
    const answer = await untilChat(async (signal) => {
      try {
        return { is: await ask(prompt, schema, { signal }) };
      } catch (error) {
        if (signal.aborted) return null;
        throw error;
      }
    });
    if (answer) return answer.is;
  }
};

async function defaultEmbed(texts) {
  if (!canCompareIdeas()) return null;
  const { getEmbeddingEngineSelection } = require("../../helpers");
  return getEmbeddingEngineSelection().embedChunks(texts);
}

/** The workspace as it is now: it can be deleted while its sources wait. */
const current = ({ id }) =>
  require("../../../models/workspace").Workspace.get({ id });

async function readWorkspace(given, ask, embed) {
  const failed = new Set();
  let failures = 0;
  // Read one, then look again, because sources come and go meanwhile.
  for (;;) {
    await whenChatIsQuiet();
    const workspace = await current(given);
    if (!workspace) return;
    const found = read.readFound(workspace);
    const sources = await sourcesOf(workspace);
    const next = sources.find(
      (source) => !isRead(found, source) && !failed.has(source.docId)
    );
    if (!next) break;
    try {
      const record = await read.readText(next, ask);
      const vectors = record.ideas.length
        ? await embed(record.ideas.map(({ claim }) => claim))
        : null;
      record.vectors = vectors
        ? toBuffer(pack(vectors)).toString("base64")
        : null;
      if (!(await current(given))) return;
      read.readFound(workspace).sources[next.docId] = record;
      read.saveFound(workspace);
      failures = 0;
    } catch (error) {
      // Not the title: a log must not hold private words.
      console.error("[Atlas] No links for a source:", error.message);
      failed.add(next.docId);
      if (++failures >= MODEL_DOWN) throw error;
    }
  }
  const workspace = await current(given);
  if (!workspace) return;
  const sources = await sourcesOf(workspace);
  const found = read.readFound(workspace);
  failures = 0;
  let missed = 0;
  let compared = 0;
  const candidates = await inTurns({ afterChat: true }).run(
    ideaCandidates(sources, found)
  );
  for (const { tries } of candidates)
    for (const { a, b } of tries) {
      const key = pairKey(a, b);
      try {
        if (!(key in found.pairs)) {
          const [x, y] = [ideaPassage(a), ideaPassage(b)];
          found.pairs[key] = await read.sharedIdea(x.shown, y.shown, ask);
          failures = 0;
          if (++compared % 20 === 0) read.saveFound(workspace);
        }
      } catch (error) {
        // One answer that cannot be read does not stop the others. It is asked again later.
        console.error("[Atlas] Two ideas were not compared:", error.message);
        missed += 1;
        if (++failures >= MODEL_DOWN) {
          read.saveFound(workspace);
          throw error;
        }
      }
      // One shared idea is enough to link two sources.
      if (found.pairs[key]) break;
    }
  tidyFound(sources, found);
  if (await current(given)) read.saveFound(workspace);
  if (failed.size || missed)
    throw new Error("Some sources could not be read or compared.");
}

/** Nothing stays about a source that is gone or about an earlier text. */
function tidyFound(sources, found) {
  const ids = new Set(sources.map(({ docId }) => docId));
  const hashes = new Set(sources.map(({ hash }) => hash));
  for (const id of Object.keys(found.sources))
    if (!ids.has(id)) delete found.sources[id];
  for (const key of Object.keys(found.pairs))
    if (!key.split("|").every((side) => hashes.has(side.split(":")[0])))
      delete found.pairs[key];
}

/**
 * Has the new and changed sources of a workspace read. It returns at once and never throws, so saving a source and a chat never
 * wait for it.
 */
function queueLinks(
  workspace,
  {
    ask = require("../videoNotes").askLocalModel,
    embed = defaultEmbed,
    isNew = false,
  } = {}
) {
  if (!workspace?.id) return;
  const job = jobs.get(workspace.id) ?? {};
  jobs.set(workspace.id, job);
  if (job.running) {
    job.again ||= isNew;
    return;
  }
  if (!isNew && job.failedAt && Date.now() - job.failedAt < LINK_PACE.retryMs)
    return;
  job.running = line = line
    .then(() => readWorkspace(workspace, patient(ask), embed))
    .then(
      () => Object.assign(job, { finished: true, failedAt: null }),
      (error) => {
        console.error("[Atlas] Links:", error.message);
        Object.assign(job, { finished: false, failedAt: Date.now() });
      }
    )
    .then(() => {
      job.running = null;
      if (!job.again) return;
      job.again = false;
      queueLinks(workspace, { ask, embed, isNew: true });
    });
}

/** Until everything that was waiting is read. */
async function whenRead(workspace) {
  while (jobs.get(workspace.id)?.running) await jobs.get(workspace.id).running;
}

/** When Atlas starts: a moment later, so that it does not slow the start. */
function catchUpOnLinks() {
  setTimeout(async () => {
    try {
      const { Workspace } = require("../../../models/workspace");
      for (const workspace of await Workspace.where()) queueLinks(workspace);
    } catch (error) {
      console.error("[Atlas] Links:", error.message);
    }
  }, LINK_PACE.startMs).unref();
}

// ------------------------------------------------------------------ changes by a person

async function sourceIn(workspace, docId) {
  const source = (await sourcesOf(workspace)).find(
    (one) => one.docId === docId
  );
  if (!source)
    throw new store.LinkError("This source is not in this workspace.", 404);
  return source;
}

/** @param {{a: string, b: string, about: "entity"|"idea", reason: string}} link - the document ids of two sources */
async function addOwnLink(workspace, { a, b, about, reason }) {
  if (!["entity", "idea"].includes(about))
    throw new store.LinkError("Choose what connects them.");
  if (typeof reason !== "string" || !reason.trim())
    throw new store.LinkError("Write why they belong together.");
  if (a === b) throw new store.LinkError("Choose two different sources.");
  const sides = [await sourceIn(workspace, a), await sourceIn(workspace, b)];
  const [x, y] = sides.map(({ docId, sourceId }) => ({
    docId,
    sourceId,
    text: null,
    start: null,
  }));
  return store.addLink(workspace.slug, { a: x, b: y, about, reason });
}

/** Removes a link. One that Atlas found stays away. @returns {Promise<{undo: string|null}>} an id that brings it back */
async function removeLink(workspace, id) {
  const { links } = await compute(workspace, await sourcesOf(workspace));
  const link = links.find((one) => one.id === id);
  if (!link)
    throw new store.LinkError(
      "This link is not in this workspace any more.",
      404
    );
  if (link.by === "person") {
    await store.remove(workspace.slug, id);
    return { undo: null };
  }
  const { a, b, kind, key } = link;
  const refused = await store.refuse(workspace.slug, a.sourceId, b.sourceId, {
    kind,
    name: kind === "entity" ? key : undefined,
  });
  return { undo: refused.id };
}

async function undoRemoval(workspace, id) {
  if (!String(id).startsWith("refused-"))
    throw new store.LinkError(
      "This link is not in this workspace any more.",
      404
    );
  await store.remove(workspace.slug, id);
}

/** After a person deleted sources. It never throws: they are gone either way. */
async function forgetSourceLinks(workspace, ids) {
  try {
    await store.forgetSources(workspace.slug, ids);
    const found = read.readFound(workspace);
    for (const id of ids) delete found.sources[id];
    tidyFound(await sourcesOf(workspace), found);
    read.saveFound(workspace);
  } catch (error) {
    console.error("[Atlas] Links of a deleted source:", error.message);
  }
}

/** After a workspace was deleted. */
function forgetWorkspaceLinks(workspace) {
  try {
    read.dropFound(workspace);
    answers.delete(workspace.id);
    store.forgetWorkspace(workspace.slug);
  } catch (error) {
    console.error("[Atlas] Links of a deleted workspace:", error.message);
  }
}

module.exports = {
  LINK_PACE,
  addOwnLink,
  catchUpOnLinks,
  forgetSourceLinks,
  forgetWorkspaceLinks,
  linksOf,
  linksOfWorkspace,
  queueLinks,
  removeLink,
  undoRemoval,
  whenRead,
};
