const { readText, parseList, htmlToText, words, paced } = require("../helpers");

// DOAJ asks for at most two requests in a second (doaj.org/api/docs).
const inTurn = paced(600);

/** Papers of all fields that everybody may read, from the Directory of Open Access Journals. It needs no key. */
module.exports = {
  id: "doaj",
  label: "DOAJ",
  kinds: ["paper"],
  async search({ query, limit, signal, fetchImpl }) {
    const wanted = words(query);
    if (wanted.length === 0) return [];
    // The words as one phrase, in titles, summaries and keywords.
    const phrase = `"${wanted.join(" ")}"`;
    const asked = ["title", "abstract", "keywords"]
      .map((field) => `bibjson.${field}:${phrase}`)
      .join(" OR ");
    const url = new URL(
      `https://doaj.org/api/search/articles/${encodeURIComponent(asked)}`
    );
    url.searchParams.set("pageSize", String(limit));
    const text = await inTurn(() => readText(fetchImpl, url, signal), signal);
    return parseList(text, (json) =>
      JSON.parse(json)
        .results.map(({ id, bibjson }) => ({
          title: htmlToText(bibjson.title),
          url:
            (bibjson.link ?? []).find(
              ({ type, url }) => type === "fulltext" && /^https?:\/\//.test(url)
            )?.url ?? `https://doaj.org/article/${id}`,
          authors: (bibjson.author ?? []).map(({ name }) => name),
          date: /^\d{4}$/.test(bibjson.year) ? bibjson.year : "",
          extract: htmlToText(bibjson.abstract),
        }))
        .filter(({ title }) => title)
    );
  },
};
