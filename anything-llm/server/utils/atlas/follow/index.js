/**
 * Following a YouTube channel, a podcast, a Substack or a blog.
 *
 * A person agrees to one public feed for one workspace. Atlas looks at that feed
 * about once an hour and adds each new piece once. What was found is saved before
 * the work on it begins, so a restart, a crash or a night of sleep loses nothing
 * and adds nothing twice.
 */
const crypto = require("crypto");
const { shownAddress } = require("../shownAddress");
const { AGAIN, addPiece, textInFeed } = require("./addPiece");
const { FollowProblem, findFeed, getFeed } = require("./getFeed");
const { oneLine } = require("./readFeed");
const {
  changeFollow,
  changeFollows,
  followNotice,
  readFollows,
  takeFollow,
} = require("./store");

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** Changed only by tests. */
const FOLLOW_PACE = {
  startMs: 15_000,
  tickMs: MINUTE,
  lookMs: 60 * MINUTE,
  offlineMs: 15 * MINUTE,
};
const LONGEST_WAIT = DAY;
const LOOKS_AT_ONCE = 3;
/** So many new pieces of one feed are added at once. An episode takes minutes of work. */
const MOST_AT_ONCE = { episode: 3, video: 10, article: 10 };
const UNDO_FOR = 5 * MINUTE;
const MAX_FOLLOWS = 100;
const MAX_PIECES = 100;
const MAX_SEEN = 20_000;
/** A piece this much older than the follow is an old one that came back, not news. */
const OLD_PIECE = 7 * DAY;
const FOUND_FOR = 10 * MINUTE;

const iso = (time) => (time === null ? null : new Date(time).toISOString());
const now = () => new Date().toISOString();
const short = (text) =>
  crypto.createHash("sha256").update(text).digest("base64url").slice(0, 16);

/** Two names for a piece: some feeds give all pieces a new id one day, others change a title. */
const keysOf = ({ id, rawTitle, time }) =>
  [
    id && short(`id ${id}`),
    time !== null && short(`title ${rawTitle} ${time}`),
  ].filter(Boolean);

const sameAddress = (address) =>
  address.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");

const allWorkspaces = () =>
  require("../../../models/workspace").Workspace.where();

/** The workspace as it is now, or null when it was deleted while Atlas worked. */
async function stillThere({ id, slug }) {
  const { Workspace } = require("../../../models/workspace");
  const workspace = await Workspace.get({ id });
  return workspace?.slug === slug ? workspace : null;
}

/** A piece as it is saved. Its text stays out: the feed has it. */
function newPiece(kind, piece, more) {
  const [key] = keysOf(piece);
  return {
    key,
    kind: piece.videoId
      ? "video"
      : kind === "podcast" && piece.sound
        ? "episode"
        : "article",
    title: oneLine(piece.rawTitle) || "Piece without a title",
    author: oneLine(piece.rawAuthor, 150),
    published: iso(piece.time),
    link: piece.link,
    sound: piece.sound,
    seconds: piece.seconds,
    foundAt: now(),
    tries: 0,
    ...more,
  };
}

// ---------------------------------------------------------------- what a screen shows

/** The step of the pieces that are being added. @type {Map<string, {stop: AbortController, at: object}>} */
const working = new Map();
/** @type {Map<string, Promise<void>>} */
const looking = new Map();
const nameOf = (followId, key) => `${followId}:${key}`;

const shown = (address) => shownAddress(address)?.address ?? null;

function pieceView(follow, piece, inWorkspace) {
  const at = working.get(nameOf(follow.id, piece.key))?.at;
  return {
    key: piece.key,
    kind: piece.kind,
    title: piece.title,
    author: piece.author || null,
    published: piece.published,
    link: shown(piece.link),
    seconds: piece.seconds,
    state: piece.state,
    isNew: Boolean(piece.isNew),
    partial: Boolean(piece.partial),
    already: Boolean(piece.already),
    problem: piece.problem ?? null,
    nextTryAt: piece.nextTryAt ?? null,
    step: at?.step ?? null,
    progress: at?.progress ?? null,
    filename: piece.filename ?? null,
    removed: piece.state === "added" && !inWorkspace.has(piece.docpath),
    summary: piece.summary ?? null,
    summing: piece.digest === "waiting",
  };
}

function followView(workspace, follow, inWorkspace) {
  const pieces = [...follow.pieces].sort((a, b) =>
    (b.published ?? b.foundAt).localeCompare(a.published ?? a.foundAt)
  );
  return {
    id: follow.id,
    workspace: { slug: workspace.slug, name: workspace.name },
    kind: follow.kind,
    name: follow.name,
    site: shown(follow.site ?? follow.feed),
    auto: follow.auto,
    paused: follow.paused,
    followedAt: follow.followedAt,
    lastLookedAt: follow.lastLookedAt,
    nextLookAt: follow.paused ? null : follow.nextLookAt,
    looking: looking.has(follow.id),
    problem: follow.problem,
    notice: follow.notice,
    newCount: pieces.filter(({ isNew }) => isNew).length,
    pieces: pieces.map((piece) => pieceView(follow, piece, inWorkspace)),
  };
}

/** What one workspace follows, with the pieces that came. */
async function listFollows(workspace) {
  const follows = readFollows(workspace);
  if (!follows.length) return { follows: [], notice: followNotice(workspace) };
  const { Document } = require("../../../models/documents");
  const rows = await Document.forWorkspace(workspace.id);
  const inWorkspace = new Set(rows.map(({ docpath }) => docpath));
  return {
    follows: follows.map((one) => followView(workspace, one, inWorkspace)),
    notice: followNotice(workspace),
  };
}

/** How many pieces nobody has looked at yet. */
const countNew = (workspace) =>
  readFollows(workspace)
    .flatMap(({ pieces }) => pieces)
    .filter(({ isNew }) => isNew).length;

// ---------------------------------------------------------------- following

/** What a person just looked at, so that Follow does not load the feed again. @type {Map<string, {at: number, found: object}>} */
const previews = new Map();

function forgetOldPreviews() {
  for (const [address, { at }] of previews)
    if (Date.now() - at > FOUND_FOR || previews.size > 20)
      previews.delete(address);
}

/** Looks what is behind an address, before a person agrees to anything. Nothing is saved. */
async function previewFollow(typed) {
  const found = await findFeed(typed);
  const { address, feed } = found;
  forgetOldPreviews();
  previews.set(address, { at: Date.now(), found });
  return {
    address,
    name: feed.name,
    kind: feed.kind,
    author: feed.author || null,
    site: shown(feed.site ?? address),
    later: Boolean(found.later),
    pieces: feed.pieces.slice(0, 5).map((piece) => ({
      title: oneLine(piece.rawTitle) || "Piece without a title",
      published: iso(piece.time),
      seconds: piece.seconds,
      partial: feed.kind === "substack" && textInFeed(piece).cut,
    })),
  };
}

/**
 * Follows a feed. Older pieces stay where they are. The latest one is offered, or
 * added at once when the person asked for it.
 * @param {{address: string, auto?: boolean, latest?: boolean}} choice
 * @returns {Promise<string>} the id of the follow
 */
async function startFollow(
  workspace,
  userId,
  { address, auto = true, latest = false }
) {
  const known = previews.get(address);
  const fresh = known && Date.now() - known.at < FOUND_FOR;
  const found = fresh ? known.found : await findFeed(address);
  const { feed } = found;
  // To find the feed can take a while.
  if (!(await stillThere(workspace)))
    throw new FollowProblem("gone", "This workspace does not exist any more.");
  const at = now();
  const id = crypto.randomUUID();
  const newest = feed.pieces.slice(0, 1).map((piece) =>
    newPiece(feed.kind, piece, {
      state: latest ? "waiting" : "offered",
      asked: latest,
      isNew: latest,
    })
  );
  changeFollows(workspace, (follows) => {
    if (
      follows.some(
        (one) => sameAddress(one.feed) === sameAddress(found.address)
      )
    )
      throw new FollowProblem(
        "twice",
        `${workspace.name} already follows ${feed.name}.`
      );
    if (follows.length >= MAX_FOLLOWS)
      throw new FollowProblem(
        "many",
        `One workspace can follow ${MAX_FOLLOWS} feeds. Stop following one first.`
      );
    follows.unshift({
      id,
      userId: userId ?? null,
      kind: feed.kind,
      name: feed.name,
      author: feed.author,
      site: feed.site,
      feed: found.address,
      auto: Boolean(auto),
      paused: false,
      followedAt: at,
      etag: found.etag,
      lastModified: found.lastModified,
      lastLookedAt: at,
      nextLookAt: nextLook(
        found.later ? FOLLOW_PACE.offlineMs : FOLLOW_PACE.lookMs
      ),
      // The first list tells what is older than this follow.
      awaitsList: Boolean(found.later),
      failures: 0,
      problem: null,
      notice: null,
      seen: feed.pieces.flatMap(keysOf).slice(0, MAX_SEEN),
      pieces: newest,
    });
  });
  previews.delete(address);
  work();
  return id;
}

/** Ends the work on pieces of one follow. */
function stopWork(followId) {
  for (const [name, { stop }] of working)
    if (name.startsWith(`${followId}:`)) stop.abort();
}

/** Follows that were stopped a moment ago, for Undo. @type {Map<string, {workspaceId: number, follow: object}>} */
const stopped = new Map();

/** Stops following. What was added stays in the workspace. */
function stopFollow(workspace, id) {
  const follow = takeFollow(workspace, id);
  if (!follow) return false;
  stopWork(id);
  stopped.set(id, { workspaceId: workspace.id, follow });
  setTimeout(() => stopped.delete(id), UNDO_FOR).unref();
  return true;
}

/** Follows again what was stopped a moment ago, with all that is known about it. */
function undoStop(workspace, id) {
  const { workspaceId, follow } = stopped.get(id) ?? {};
  if (!follow || workspaceId !== workspace.id) return false;
  changeFollows(workspace, (follows) => {
    if (
      follows.some((one) => sameAddress(one.feed) === sameAddress(follow.feed))
    )
      throw new FollowProblem(
        "twice",
        `${workspace.name} already follows ${follow.name}.`
      );
    // Its work was stopped in the middle.
    for (const piece of follow.pieces)
      if (piece.state === "adding") piece.state = "waiting";
    follows.unshift(follow);
  });
  stopped.delete(id);
  work();
  return true;
}

/** @param {{paused?: boolean, auto?: boolean}} changes */
function setFollow(workspace, id, { paused, auto }) {
  const follow = changeFollow(workspace, id, (one) => {
    if (typeof auto === "boolean") one.auto = auto;
    if (typeof paused !== "boolean") return;
    one.paused = paused;
    // What came in the meantime is found at once.
    if (!paused)
      Object.assign(one, { nextLookAt: now(), failures: 0, problem: null });
  });
  if (follow && paused === true) stopWork(id);
  if (follow && paused === false)
    lookAt(workspace, id).catch((error) =>
      console.error("[Atlas] following:", error.message)
    );
  return Boolean(follow);
}

/** A person wants this piece now, also when it failed before or Atlas does not add by itself. */
function askForPiece(workspace, id, key) {
  let found = false;
  changeFollow(workspace, id, ({ pieces }) => {
    const piece = pieces.find((one) => one.key === key);
    if (!piece) return;
    found = true;
    if (["waiting", "adding"].includes(piece.state)) piece.nextTryAt = null;
    else
      Object.assign(piece, {
        state: "waiting",
        tries: 0,
        nextTryAt: null,
        problem: null,
      });
    piece.asked = true;
  });
  if (found) work();
  return found;
}

/** The New mark goes when a person opened a piece, or said that all are known. */
const markSeen = (workspace, id, key) =>
  Boolean(
    changeFollow(workspace, id, ({ pieces }) => {
      for (const piece of pieces)
        if (key === undefined || piece.key === key) piece.isNew = false;
    })
  );

// ---------------------------------------------------------------- looking

/** A little different each time, so that not all feeds are asked in the same minute. */
const nextLook = (ms) =>
  new Date(Date.now() + ms * (1 + Math.random() / 10)).toISOString();

/** The texts of new pieces until they are added. After a restart the feed is read again. @type {Map<string, Map<string, object>>} */
const texts = new Map();

function keepTexts(id, pieces) {
  const byKey = new Map();
  for (const piece of pieces.slice(0, 200)) byKey.set(keysOf(piece)[0], piece);
  texts.set(id, byKey);
}

const listed = (count, one) => `${count} new ${one}${count === 1 ? "" : "s"}`;

/** Puts what is new in the feed into the follow. */
function takeNew(follow, feed) {
  const seen = new Set(follow.seen);
  const isKnown = (piece) => keysOf(piece).some((key) => seen.has(key));
  const oldest =
    Date.parse(follow.followedAt) - (follow.awaitsList ? 0 : OLD_PIECE);
  const fresh = feed.pieces
    .filter(
      (piece) =>
        !isKnown(piece) && !(piece.time !== null && piece.time < oldest)
    )
    .map((piece) => newPiece(follow.kind, piece, { isNew: true }))
    // A feed can hold the same piece twice.
    .filter(
      ({ key }, place, all) => all.findIndex((one) => one.key === key) === place
    );
  for (const key of feed.pieces.flatMap(keysOf)) {
    // The latest keys stay when the list gets too long.
    seen.delete(key);
    seen.add(key);
  }
  follow.seen = [...seen].slice(-MAX_SEEN);
  if (follow.awaitsList && !fresh.length)
    follow.pieces = feed.pieces
      .slice(0, 1)
      .map((piece) => newPiece(follow.kind, piece, { state: "offered" }));
  follow.awaitsList = false;
  if (!fresh.length) return;

  const most = MOST_AT_ONCE[fresh[0].kind];
  fresh.forEach((piece, place) => {
    piece.state = follow.auto && place < most ? "waiting" : "offered";
  });
  follow.notice =
    follow.auto && fresh.length > most
      ? `${listed(fresh.length, "piece")} came at once. Atlas adds the newest ${most}. The others are in the list, and you can add each one yourself.`
      : null;
  const busy = follow.pieces.filter(({ state }) =>
    ["waiting", "adding"].includes(state)
  );
  const rest = follow.pieces.filter((piece) => !busy.includes(piece));
  follow.pieces = [...fresh, ...busy, ...rest].slice(
    0,
    Math.max(MAX_PIECES, busy.length + most)
  );
}

function waitAfter(problem, failures) {
  if (problem.waitMs) return Math.max(problem.waitMs, FOLLOW_PACE.lookMs);
  // A short problem of the site is mostly over soon.
  if (problem.code === "offline" || (problem.again && failures < 4))
    return FOLLOW_PACE.offlineMs;
  return Math.min(
    LONGEST_WAIT,
    FOLLOW_PACE.lookMs * 2 ** Math.min(failures, 10)
  );
}

async function look(given, id) {
  const workspace = await stillThere(given);
  const follow =
    workspace && readFollows(workspace).find((one) => one.id === id);
  if (!follow) return;
  try {
    const { feed, movedTo, etag, lastModified } = await getFeed(
      follow.feed,
      follow
    );
    changeFollow(workspace, id, (one) => {
      Object.assign(one, {
        lastLookedAt: now(),
        nextLookAt: nextLook(FOLLOW_PACE.lookMs),
        failures: 0,
        problem: null,
      });
      if (movedTo) one.feed = movedTo;
      if (!feed) return;
      Object.assign(one, { etag, lastModified });
      takeNew(one, feed);
      if (one.pieces.some(({ state }) => state === "waiting"))
        keepTexts(id, feed.pieces);
    });
  } catch (error) {
    if (!(error instanceof FollowProblem)) throw error;
    changeFollow(workspace, id, (one) => {
      const gone = error.code === "gone";
      Object.assign(one, {
        lastLookedAt: now(),
        nextLookAt: nextLook(waitAfter(error, one.failures)),
        failures: one.failures + 1,
        paused: one.paused || gone,
        problem: gone
          ? `${error.message} Atlas stopped looking. What was added stays.`
          : error.message,
      });
    });
  }
  work();
}

/** Looks at one feed now. A second call waits for the same look. */
function lookAt(workspace, id) {
  if (!looking.has(id))
    looking.set(
      id,
      look(workspace, id).finally(() => looking.delete(id))
    );
  return looking.get(id);
}

// ---------------------------------------------------------------- adding

/** The next saved piece that waits, in any workspace. */
async function nextPiece(isMine) {
  for (const workspace of await allWorkspaces())
    for (const follow of readFollows(workspace))
      for (const piece of follow.pieces) {
        if (follow.paused && !piece.asked) continue;
        if (Date.parse(piece.nextTryAt ?? 0) > Date.now()) continue;
        if (isMine(piece)) return { workspace, follow, piece };
      }
  return null;
}

const changePiece = (workspace, followId, key, changes) =>
  changeFollow(workspace, followId, ({ pieces }) => {
    const piece = pieces.find((one) => one.key === key);
    if (piece) Object.assign(piece, changes);
  });

/** What the feed says about an article, with its text. */
async function textFor(follow, piece) {
  if (piece.kind !== "article") return null;
  const kept = texts.get(follow.id)?.get(piece.key);
  if (kept) return kept;
  const { feed } = await getFeed(follow.feed);
  keepTexts(follow.id, feed.pieces);
  return texts.get(follow.id).get(piece.key) ?? null;
}

const digest = () => {
  try {
    return require("../digest").digestSource ?? null;
  } catch (error) {
    if (error.code !== "MODULE_NOT_FOUND")
      console.error("[Atlas] following, summaries:", error.message);
    return null;
  }
};

async function addNext({ workspace, follow, piece }) {
  const { key, tries } = piece;
  const name = nameOf(follow.id, key);
  const own = {
    stop: new AbortController(),
    at: { step: "Adding", progress: null },
  };
  working.set(name, own);
  const save = (changes) => changePiece(workspace, follow.id, key, changes);
  save({ state: "adding", problem: null });
  let lost = null;
  try {
    const { signal } = own.stop;
    // Without the feed, an article can still be read from its page.
    const source = await textFor(follow, piece).catch((error) => {
      lost = error;
      return null;
    });
    signal.throwIfAborted();
    const {
      docpath,
      filename,
      partial = false,
      already = false,
    } = await addPiece({
      workspace,
      follow,
      piece,
      source,
      tries,
      signal,
      onStep: (at) => Object.assign(own.at, at),
    });
    save({
      state: "added",
      docpath,
      filename,
      partial,
      already,
      asked: false,
      nextTryAt: null,
      addedAt: now(),
      digest: digest() ? "waiting" : null,
    });
  } catch (error) {
    if (own.stop.signal.aborted) save({ state: "waiting" });
    else {
      const told = error instanceof FollowProblem;
      if (!told) console.error("[Atlas] A followed piece:", error.message);
      const passing = !told || (lost && error.code === "empty");
      const wait = passing ? AGAIN[tries] : error.tryAgainMs;
      save({
        state: wait ? "waiting" : "failed",
        tries: tries + 1,
        nextTryAt: wait ? new Date(Date.now() + wait).toISOString() : null,
        problem: told ? error.message : "Atlas could not add this piece.",
      });
    }
  } finally {
    working.delete(name);
  }
}

async function digestNext({ workspace, follow, piece }) {
  let summary = null;
  try {
    const answer = await digest()?.({ workspace, docpath: piece.docpath });
    if (answer?.ok) summary = oneLine(answer.summary, 600) || null;
  } catch (error) {
    console.error("[Atlas] The summary of a followed piece:", error.message);
  }
  changePiece(workspace, follow.id, piece.key, { digest: null, summary });
}

/** Each lane does one piece after the other. An episode takes minutes, so it does not hold up the articles. */
const lanes = {
  episodes: {
    isMine: (piece) => piece.state === "waiting" && piece.kind === "episode",
    run: addNext,
  },
  texts: {
    isMine: (piece) => piece.state === "waiting" && piece.kind !== "episode",
    run: addNext,
  },
  summaries: {
    isMine: (piece) => piece.state === "added" && piece.digest === "waiting",
    run: digestNext,
  },
};

async function runLane(lane) {
  if (lane.running) {
    lane.again = true;
    return;
  }
  lane.running = true;
  try {
    do {
      lane.again = false;
      for (let next; (next = await nextPiece(lane.isMine)); ) {
        await lane.run(next);
        if (lane !== lanes.summaries) runLane(lanes.summaries);
      }
    } while (lane.again);
    if (lane === lanes.texts) texts.clear();
  } catch (error) {
    // The next minute tries again.
    console.error("[Atlas] following:", error.message);
  } finally {
    lane.running = false;
  }
}

function work() {
  for (const lane of Object.values(lanes)) runLane(lane);
}

// ---------------------------------------------------------------- the clock

let ticking = false;

/** Looks at every feed whose time has come. After a night of sleep that is each one, once. */
async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    const due = [];
    for (const workspace of await allWorkspaces())
      for (const { id, paused, nextLookAt } of readFollows(workspace))
        if (!paused && !(Date.parse(nextLookAt) > Date.now()))
          due.push(() => lookAt(workspace, id));
    const next = async () => {
      for (let run; (run = due.shift()); )
        await run().catch((error) =>
          console.error("[Atlas] following:", error.message)
        );
    };
    await Promise.all(Array.from({ length: LOOKS_AT_ONCE }, next));
    work();
  } catch (error) {
    console.error("[Atlas] following:", error.message);
  } finally {
    ticking = false;
  }
}

/** Atlas stopped in the middle of these. Whether one was saved just before is checked when it is its turn. */
async function takeUpAgain() {
  for (const workspace of await allWorkspaces())
    for (const { id, pieces } of readFollows(workspace))
      if (pieces.some(({ state }) => state === "adding"))
        changeFollow(workspace, id, (follow) => {
          for (const piece of follow.pieces)
            if (piece.state === "adding") piece.state = "waiting";
        });
}

/** When Atlas starts. */
function startFollowing() {
  setTimeout(async () => {
    await takeUpAgain().catch((error) =>
      console.error("[Atlas] following:", error.message)
    );
    await tick();
    setInterval(tick, FOLLOW_PACE.tickMs).unref();
  }, FOLLOW_PACE.startMs).unref();
}

module.exports = {
  FOLLOW_PACE,
  FollowProblem,
  askForPiece,
  countNew,
  listFollows,
  lookAt,
  markSeen,
  previewFollow,
  setFollow,
  startFollow,
  startFollowing,
  stopFollow,
  takeUpAgain,
  tick,
  undoStop,
};
