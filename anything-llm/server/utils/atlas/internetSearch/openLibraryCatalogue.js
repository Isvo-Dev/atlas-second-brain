const { readText, parseList, paced } = require("./helpers");

// Open Library asks for at most one request a second without an account.
const inTurn = paced(1000);

const FIELDS =
  "key,title,subtitle,author_name,first_publish_year,first_sentence,subject";

const texts = (value) =>
  [value].flat().filter((one) => typeof one === "string" && one.trim());

/** The books of an answer, with only the parts that have the right form. */
function booksIn(json) {
  return JSON.parse(json)
    .docs.filter((book) => /^\/works\/OL\d+W$/.test(book.key))
    .map((book) => ({
      url: `https://openlibrary.org${book.key}`,
      title: [...texts(book.title), ...texts(book.subtitle)].join(": "),
      authors: texts(book.author_name),
      date: String(book.first_publish_year ?? ""),
      firstSentence: texts(book.first_sentence)[0] ?? "",
      subjects: texts(book.subject),
    }))
    .filter((book) => book.title);
}

async function ask(query, limit, signal, fetchImpl) {
  const url = new URL("https://openlibrary.org/search.json");
  url.searchParams.set("q", query);
  url.searchParams.set("fields", FIELDS);
  url.searchParams.set("limit", String(limit));
  const text = await inTurn(() => readText(fetchImpl, url, signal), signal);
  return parseList(text, booksIn);
}

/**
 * One book of the catalogue by its address, or null when it is not there.
 * @param {string} address - https://openlibrary.org/works/OL…W
 */
async function readBook(address, { signal, fetchImpl }) {
  const key = /^https:\/\/openlibrary\.org(\/works\/OL\d+W)$/.exec(
    address
  )?.[1];
  if (!key) return null;
  const books = await ask(`key:${key}`, 1, signal, fetchImpl);
  return books.find((book) => book.url === address) ?? null;
}

module.exports = { ask, readBook };
