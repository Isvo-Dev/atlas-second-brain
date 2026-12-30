const { withoutSmallWords } = require("../helpers");
const { ask } = require("../openLibraryCatalogue");

/**
 * Books in the catalogue of Open Library, through its public search
 * (openlibrary.org/dev/docs/api/search). Its pages ask for a human visitor, so
 * Atlas never opens them, see `readBook`.
 */
module.exports = {
  id: "openLibrary",
  label: "Open Library",
  kinds: ["book"],
  async search({ query, limit, signal, fetchImpl }) {
    // Signs such as ":" and "*" are commands in this search.
    const wanted = withoutSmallWords(query).replace(/[^\p{L}\p{N}\s'-]/gu, " ");
    if (!/[\p{L}\p{N}]/u.test(wanted)) return [];
    const words = wanted.replace(/\s+/g, " ").trim();
    return (await ask(words, limit, signal, fetchImpl)).map((book) => ({
      ...book,
      extract:
        book.firstSentence ||
        (book.subjects.length
          ? `About: ${book.subjects.slice(0, 8).join(", ")}`
          : ""),
    }));
  },
};
