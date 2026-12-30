/**
 * What a person decided about links: the links and names they made, what they kept, and what is "not related". One file per
 * workspace, in its library folder, so every backup has it. The form is checked below, where the file is read.
 */
const fs = require("fs");
const path = require("path");
const { v4: uuidv4 } = require("uuid");
const { confineWithin, getVaultRoot, validateSlug } = require("../config");

const FILE = "links.json";
const NAME_KINDS = ["entity", "concept", "idea"];
const LONGEST_NAME = 200;
const LONGEST_REASON = 300;
const LONGEST_PASSAGE = 2000;

/** Something the person can put right. Its words are shown on the screen. */
class LinkError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const empty = () => ({
  version: 1,
  names: [],
  places: [],
  links: [],
  refused: [],
});

function fileOf(slug) {
  const root = getVaultRoot();
  return confineWithin(
    root,
    path.join(root, "workspaces", validateSlug(slug), FILE)
  );
}

/** Throws when the file is there and cannot be read, so that a damaged file is never written over. */
function readDecisions(slug) {
  let raw;
  try {
    raw = fs.readFileSync(fileOf(slug), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return empty();
    throw error;
  }
  let saved;
  try {
    saved = JSON.parse(raw);
  } catch {
    saved = null;
  }
  if (saved?.version !== 1)
    throw new LinkError(
      "Atlas cannot read the saved links of this workspace. Nothing was changed.",
      500
    );
  return { ...empty(), ...saved };
}

const wait = (ms) => new Promise((done) => setTimeout(done, ms));

/** Windows can hold a file for a moment, for example while a backup reads it. */
async function replaceFile(from, to) {
  for (let attempt = 1; ; attempt++) {
    try {
      return fs.renameSync(from, to);
    } catch (error) {
      if (
        attempt === 20 ||
        !["EPERM", "EACCES", "EBUSY"].includes(error.code)
      ) {
        fs.rmSync(from, { force: true });
        throw error;
      }
      await wait(100);
    }
  }
}

const turns = new Map();

/** One change after the other, so that two clicks at the same time both stay. */
function change(slug, edit) {
  const clean = validateSlug(slug);
  const turn = (turns.get(clean) ?? Promise.resolve()).then(async () => {
    const saved = readDecisions(clean);
    const result = edit(saved);
    const file = fileOf(clean);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = path.join(
      path.dirname(file),
      `.tmp_links_${process.pid}_${uuidv4()}`
    );
    fs.writeFileSync(temporary, `${JSON.stringify(saved, null, 2)}\n`);
    await replaceFile(temporary, file);
    return result;
  });
  const settled = turn.catch(() => {});
  turns.set(clean, settled);
  settled.then(() => turns.get(clean) === settled && turns.delete(clean));
  return turn;
}

const stamp = (kind) => ({
  id: `${kind}-${uuidv4()}`,
  createdAt: new Date().toISOString(),
});

function line(value, longest, what) {
  const text = String(value ?? "")
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ")
    .trim();
  if (text.length > longest)
    throw new LinkError(`${what} can have at most ${longest} letters.`);
  return text;
}

const sameName = (a, b) =>
  a.normalize("NFKC").toLowerCase() === b.normalize("NFKC").toLowerCase();

/** The name with these words, or a new one. A name that was used before is used again. */
function useName(saved, { id, kind, name, by = "person" }) {
  if (id) {
    const known = saved.names.find((one) => one.id === id);
    if (!known) throw new LinkError("This name is not in this workspace.", 404);
    return known;
  }
  if (!NAME_KINDS.includes(kind))
    throw new LinkError("Choose what connects them.");
  const words = line(name, LONGEST_NAME, "A name");
  if (!words) throw new LinkError("Type a name, a key concept or an idea.");
  const known = saved.names.find(
    (one) => one.kind === kind && sameName(one.name, words)
  );
  if (known) return known;
  const made = { ...stamp("name"), kind, name: words, by };
  saved.names.push(made);
  return made;
}

const samePlace = (a, b) =>
  a.docId === b.docId && (a.text ?? null) === (b.text ?? null);

function addPlace(saved, nameId, passage) {
  const known = saved.places.find(
    (place) => place.nameId === nameId && samePlace(place.passage, passage)
  );
  if (known) return known;
  const made = { ...stamp("place"), nameId, passage, by: "person" };
  saved.places.push(made);
  return made;
}

const dropUnusedNames = (saved) => {
  const used = new Set(saved.places.map(({ nameId }) => nameId));
  saved.names = saved.names.filter(({ id }) => used.has(id));
};

const samePair = (one, a, b) =>
  (one.a === a && one.b === b) || (one.a === b && one.b === a);

/**
 * @param {{a: object, b: object, reason?: string, kind?: "own"|"same-idea", about?: "entity"|"idea"}} link - both sides as in the
 *   form of a passage. `about` says for the person's own link whether a name or an idea connects them.
 */
function addLink(slug, { a, b, reason = "", kind = "own", about }) {
  const words = line(reason, LONGEST_REASON, "A reason");
  return change(slug, (saved) => {
    const same = saved.links.find(
      (one) =>
        one.kind === kind &&
        ((samePlace(one.a, a) && samePlace(one.b, b)) ||
          (samePlace(one.a, b) && samePlace(one.b, a)))
    );
    if (same) {
      if (words) same.reason = words;
      if (about) same.about = about;
      return same;
    }
    const made = { ...stamp("link"), kind, about, reason: words, a, b };
    saved.links.push(made);
    // A person who links them has changed their mind about "not related".
    saved.refused = saved.refused.filter(
      (one) => one.kind !== "same-idea" || !samePair(one, a.docId, b.docId)
    );
    return made;
  });
}

/** Puts one or more passages under a name. Two sources under the same name are linked. */
const addToName = (slug, name, passages) =>
  change(slug, (saved) => {
    const used = useName(saved, name);
    for (const passage of passages) addPlace(saved, used.id, passage);
    return used;
  });

/** "This link is wrong." For a name it counts for that name only, and otherwise for the two sources. */
const refuse = (slug, a, b, { kind = "same-idea", name } = {}) =>
  change(slug, (saved) => {
    const known = saved.refused.find(
      (one) => one.kind === kind && one.name === name && samePair(one, a, b)
    );
    if (known) return known;
    const made = { ...stamp("refused"), a, b, kind, name };
    saved.refused.push(made);
    // What was kept before is refused now.
    saved.links = saved.links.filter(
      (one) =>
        one.kind !== "same-idea" || !samePair(made, one.a.docId, one.b.docId)
    );
    return made;
  });

/** Takes away one link, one passage of a name, or one "not related". */
const remove = (slug, id) =>
  change(slug, (saved) => {
    let found = false;
    for (const list of ["links", "places", "refused"]) {
      const left = saved[list].filter((one) => one.id !== id);
      found ||= left.length < saved[list].length;
      saved[list] = left;
    }
    if (!found)
      throw new LinkError("This link is not in this workspace any more.", 404);
    dropUnusedNames(saved);
  });

/** After sources were taken out of the workspace: nothing about them stays. */
async function forgetSources(slug, docIds) {
  if (!docIds.length || !fs.existsSync(fileOf(slug))) return;
  const gone = new Set(docIds);
  const isGone = ({ docId, sourceId }) => gone.has(docId) || gone.has(sourceId);
  await change(slug, (saved) => {
    saved.links = saved.links.filter(({ a, b }) => !isGone(a) && !isGone(b));
    saved.refused = saved.refused.filter(
      ({ a, b }) => !gone.has(a) && !gone.has(b)
    );
    saved.places = saved.places.filter(({ passage }) => !isGone(passage));
    dropUnusedNames(saved);
  });
}

/** After the whole workspace was deleted or emptied. */
const forgetWorkspace = (slug) => fs.rmSync(fileOf(slug), { force: true });

module.exports = {
  LinkError,
  NAME_KINDS,
  LONGEST_PASSAGE,
  readDecisions,
  addLink,
  addToName,
  refuse,
  remove,
  forgetSources,
  forgetWorkspace,
};
