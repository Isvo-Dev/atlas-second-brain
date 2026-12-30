/**
 * The authors that a question names. "What does Claire Moreau say about X?" asks for the sources of one person, but the search
 * compares only the meaning of a passage, and most passages do not hold the name of their author. So the best passages of a named
 * author are read too. The search limit stays as it is for everything else.
 */

/** Passages for each named author, and the most authors of one question. */
const PASSAGES = 2;
const MOST_AUTHORS = 5;

// What Atlas and its readers write when they do not know the author, or when Atlas made the text.
const NOBODY = /^(unknown|no author|atlas\b|@agent|obsidian vault|n\/a|none)/i;

const known = (author) =>
  typeof author === "string" && author.trim() && !NOBODY.test(author.trim())
    ? author.trim()
    : null;

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const holds = (text, name, flags) =>
  new RegExp(
    `(?<![\\p{L}\\p{N}])${escape(name)}(?![\\p{L}\\p{N}])`,
    flags
  ).test(text);

/**
 * The full name counts in any case. The last name alone counts only as it is written, so that "brown" is not Ms Brown.
 * @param {string} question
 * @param {string[]} authors - the authors of the sources that may be searched
 * @returns {string[]}
 */
function namedAuthors(question, authors) {
  const text = String(question ?? "");
  return [...new Set(authors)]
    .filter((author) => {
      const name = known(author);
      if (!name) return false;
      if (holds(text, name, "iu")) return true;
      const words = name.split(/\s+/);
      const last = words.at(-1);
      return words.length > 1 && last.length > 2 && holds(text, last, "u");
    })
    .slice(0, MOST_AUTHORS);
}

/** A passage with its author, so that the model does not give the words of one person to another. */
function withAuthor(source) {
  const author = known(source?.docAuthor);
  return author ? `Written by ${author}:\n${source.text}` : source.text;
}

module.exports = { PASSAGES, namedAuthors, withAuthor };
