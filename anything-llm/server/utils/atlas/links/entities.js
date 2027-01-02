/**
 * People, organisations and products: which spellings are one name, and where each stands in a text. The rules are strict.
 * Where it is not certain who is meant, such as a first name alone, there is no name, because no link is better than a wrong one.
 */
const { atOnce } = require("../chatFirst");

const TYPES = ["person", "organisation", "product"];
/** Words that a small model takes for a name. Compared without capitals. */
const COMMON = new Set(
  (
    "monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december " +
    "project team meeting customer customers client clients company supplier suppliers vendor vendors user users manager management board director " +
    "finance marketing sales operations procurement purchasing logistics quality support engineering legal hr it office department interviewer interviewee " +
    "speaker participant report summary notes note interview research market product products service services plan budget contract phase pilot today tomorrow " +
    "ai api app crm erp pdf kpi kpis roi sla slas eu uk us usa ceo cfo coo cto b2b saas excel email internet web q1 q2 q3 q4 i we you he she they it the a an " +
    "host guest narrator moderator chair agenda action actions decision decisions introduction conclusion source sources author unknown n/a none"
  ).split(" ")
);
const TITLES =
  /^(?:(?:mr|mrs|ms|miss|mx|dr|prof|professor|sir|frau|herr)\.?\s+)+/i;
const LEGAL =
  /[\s,]+(?:gmbh(?:\s*&\s*co\.?\s*kg)?|ag|se|kg|inc|incorporated|llc|ltd|limited|plc|corp|corporation|co|bv|b\.v|nv|sa|s\.a|srl|spa|ab|oy|as|a\/s|aps|pty)\.?$/i;

const tidy = (name) =>
  String(name ?? "")
    .normalize("NFC")
    .replace(/[\p{Cc}\s]+/gu, " ")
    .replace(/^["'“”‘’(\[*_]+|["'“”‘’)\],;:*_]+$/gu, "")
    .replace(/['’]s$/u, "")
    .trim();
const keyOf = (name) =>
  name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const words = (name) => keyOf(name).split(" ").filter(Boolean);

/** The name without a title or legal form: "Dr. Berg" and "Berg", "Halden GmbH" and "Halden". */
function core(name, type) {
  let short = tidy(name);
  if (type === "person") short = short.replace(TITLES, "");
  if (type === "organisation") {
    short = short.replace(/^the\s+/i, "");
    while (LEGAL.test(short)) short = short.replace(LEGAL, "");
  }
  return short.trim();
}

/** Scripts without capitals, such as Hebrew, have no sign of a name. */
const looksLikeName = (name) =>
  /\p{Lu}/u.test(name) || (/\p{Lo}/u.test(name) && !/\p{Ll}/u.test(name));

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Exactly this spelling as whole words. A line break counts as a space. */
const finder = (spelling) =>
  new RegExp(
    `(?<![\\p{L}\\p{N}])${spelling.split(" ").map(escaped).join("\\s+")}(?![\\p{L}\\p{N}])`,
    "gu"
  );

function isPossible(name, type) {
  if (!TYPES.includes(type) || !looksLikeName(name)) return false;
  const parts = words(name);
  if (!parts.length || parts.length > 6 || name.length > 60) return false;
  if (name.replace(/[^\p{L}]/gu, "").length < 2) return false;
  return !parts.every((word) => COMMON.has(word) || /^\d+$/.test(word));
}

/** Two forms of a person's full name: a middle name or an initial can be missing in one. */
function samePerson(a, b) {
  const [x, y] = [words(a), words(b)];
  if (x.length < 2 || y.length < 2 || x.at(-1) !== y.at(-1)) return false;
  const [first, other] = [x[0], y[0]];
  if (first === other) {
    // "Anna M. Berg" and "Anna K. Berg" are two people.
    const [m, n] = [x.slice(1, -1), y.slice(1, -1)];
    return !m.length || !n.length || m[0][0] === n[0][0];
  }
  const short = first.length === 1 || other.length === 1;
  return short && first[0] === other[0];
}

const initials = (name) =>
  name
    .split(/[\s-]+/)
    .filter((word) => /^\p{Lu}/u.test(word))
    .map((word) => word[0])
    .join("");

/** Whether one of the texts passes. */
function* someText(texts, passes) {
  for (const text of texts) {
    if (passes(text)) return true;
    yield;
  }
  return false;
}

/**
 * Joins what was found in the sources of one workspace. With many texts this takes long, so it is done in turns.
 * @param {{docId: string, name: string, type: string}[]} found
 * @param {string[]} texts - all texts of the workspace, to see how a word is used
 * @returns {Generator<void, {key: string, name: string, type: string, spellings: string[]}[]>}
 */
function* findNames(found, texts) {
  // One vote for each source. The same name can be read as a company in one source and as a product in another.
  const votes = new Map();
  for (const { docId, name: raw, type } of found) {
    const name = core(raw, type);
    if (!isPossible(name, type)) continue;
    const entry = votes.get(keyOf(name)) ?? { names: new Map(), types: {} };
    const spelled = tidy(raw).replace(type === "person" ? TITLES : /^$/, "");
    for (const one of new Set([name, spelled]))
      entry.names.set(one, (entry.names.get(one) ?? 0) + 1);
    (entry.types[type] ??= new Set()).add(docId);
    votes.set(keyOf(name), entry);
  }
  const all = [...votes].map(([key, { names, types }]) => ({
    key,
    name: [...names].sort(
      (a, b) => b[1] - a[1] || a[0].length - b[0].length
    )[0][0],
    type: TYPES.filter((type) => types[type]).sort(
      (a, b) => types[b].size - types[a].size
    )[0],
    spellings: [...names.keys()],
  }));

  function* isCommonWord({ key, type }) {
    if (key.includes(" ") || type === "person") return false;
    return yield* someText(
      texts,
      (text) => text.includes(key) && finder(key).test(text)
    );
  }

  const long = all.filter(({ key }) => key.includes(" "));
  const short = all.filter(({ key }) => !key.includes(" "));
  const kept = [];
  // The longest form comes first, and every other form is compared with it and never with a form in between.
  for (const one of long.sort((a, b) => b.key.length - a.key.length)) {
    yield;
    const same =
      one.type === "person"
        ? kept.filter(
            (k) => k.type === "person" && samePerson(k.name, one.name)
          )
        : [];
    if (same.length === 1) same[0].spellings.push(...one.spellings);
    else if (!same.length) kept.push(one);
  }
  for (const one of short) {
    const people = kept.filter(
      (k) => k.type === "person" && words(k.name).at(-1) === one.key
    );
    const organisations = kept.filter(
      (k) => k.type !== "person" && words(k.name)[0] === one.key
    );
    const called = kept.filter(
      (k) =>
        k.type !== "person" &&
        /^\p{Lu}{2,6}$/u.test(one.name) &&
        initials(k.name) === one.name
    );
    if (one.type === "person") {
      // A surname says who it is only when one person here has it. A first name alone never does.
      if (people.length === 1 && !organisations.length)
        people[0].spellings.push(...one.spellings);
      continue;
    }
    if (people.length || (yield* isCommonWord(one))) continue;
    if (called.length === 1) called[0].spellings.push(...one.spellings);
    else if (called.length) continue;
    else if (organisations.length === 1 && organisations[0].type === one.type)
      organisations[0].spellings.push(...one.spellings);
    else if (
      !organisations.length ||
      organisations.every((k) => k.type !== one.type)
    )
      kept.push(one);
  }
  // "Customer Data Platform (CDP)": the text itself says what the letters mean.
  for (const one of kept) {
    if (one.type === "person" || !one.key.includes(" ")) continue;
    const letters = initials(one.name);
    if (letters.length < 2 || COMMON.has(letters.toLowerCase())) continue;
    const said = new RegExp(
      `${finder(one.name).source}\\s*\\(${letters}\\)`,
      "u"
    );
    if (
      !kept.some((k) => k !== one && k.name === letters) &&
      (yield* someText(texts, (text) => said.test(text)))
    )
      one.spellings.push(letters);
  }
  return kept.map((one) => ({
    ...one,
    spellings: [...new Set(one.spellings)],
  }));
}

const joinNames = (found, texts) => atOnce(findNames(found, texts));

/** "Berg" is not Anna Berg in "Tom Berg", and "Halden" is not Halden Packaging in "Halden Shipping". */
function standsAlone(text, at, length, type) {
  if (type === "person") {
    const before = /(\p{Lu}[\p{L}.'-]*)\s+$/u.exec(
      text.slice(Math.max(0, at - 40), at)
    );
    return !before || TITLES.test(`${before[1]} `);
  }
  const after = /^\s+(\p{Lu}[\p{L}&.-]*)/u.exec(
    text.slice(at + length, at + length + 40)
  );
  return !after || LEGAL.test(` ${after[1]}`);
}

/**
 * Where the names stand in one text. Of two names at one place the longer counts: "Halden Labs" is not "Halden".
 * @returns {Generator<void, Map<string, {at: number, length: number}[]>>} by the key of the name
 */
function* findPlaces(names, text, tokens = tokensOf(text)) {
  const hits = [];
  for (const { key, type, spellings } of names)
    for (const spelling of spellings) {
      yield;
      if (!words(spelling).every((word) => tokens.has(word))) continue;
      const part = key.includes(" ") && !spelling.includes(" ");
      for (const match of text.matchAll(finder(spelling)))
        if (!part || standsAlone(text, match.index, match[0].length, type))
          hits.push({ key, at: match.index, length: match[0].length });
    }
  hits.sort((a, b) => b.length - a.length);
  const taken = [];
  const places = new Map();
  for (const { key, at, length } of hits) {
    yield;
    if (taken.some((one) => at < one.at + one.length && one.at < at + length))
      continue;
    taken.push({ at, length });
    if (!places.has(key)) places.set(key, []);
    places.get(key).push({ at, length });
  }
  for (const list of places.values()) list.sort((a, b) => a.at - b.at);
  return places;
}

const placesOf = (...given) => atOnce(findPlaces(...given));

const tokensOf = (text) => new Set(words(text));

module.exports = {
  TYPES,
  core,
  findNames,
  findPlaces,
  finder,
  isPossible,
  joinNames,
  keyOf,
  placesOf,
  tidy,
  tokensOf,
};
