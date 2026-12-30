/** When two topics are the same one, and how a name is tidied. */
const MAX_CHARS = 40;

// Words where the s belongs to the meaning: "news" is not more than one "new".
const KEEPS_S = new Set(
  "arms customs glasses goods means news series species woods works".split(" ")
);

const clean = (topic) =>
  String(topic ?? "")
    .normalize("NFC")
    .replace(/[\p{C}\s]+/gu, " ")
    .replace(/^[\s#"'`*.,;:-]+|[\s"'`*.,;:-]+$/g, "");

/** "leases" → "lease". Only where the end of an English word leaves no doubt. */
function singular(word) {
  if (word.length < 4 || KEEPS_S.has(word) || !/^[a-z]+$/.test(word))
    return word;
  if (/[^aeiou]ies$/.test(word) && word.length > 4)
    return word.replace(/ies$/, "y");
  if (/(ss|x|ch|sh)es$/.test(word)) return word.replace(/es$/, "");
  return /[^sui]s$/.test(word) ? word.replace(/s$/, "") : word;
}

/** The same for "Office move", "office-moves" and "#office move". */
const keyOf = (topic) =>
  clean(topic)
    .toLowerCase()
    .split(/[\s_/-]+/)
    .map(singular)
    .join(" ");

/**
 * Topics without doubles. One that the workspace already has gets the name it has there.
 * @param {string[]} topics
 * @param {string[]} known
 */
function tidyTopics(topics, known = []) {
  const names = new Map();
  for (const name of known)
    if (!names.has(keyOf(name))) names.set(keyOf(name), name);
  const tidy = new Map();
  for (const topic of Array.isArray(topics) ? topics : []) {
    const name = typeof topic === "string" ? clean(topic) : "";
    const key = keyOf(name);
    if (!key || name.length > MAX_CHARS || tidy.has(key)) continue;
    tidy.set(key, names.get(key) ?? name);
  }
  return [...tidy.values()];
}

module.exports = { keyOf, tidyTopics };
