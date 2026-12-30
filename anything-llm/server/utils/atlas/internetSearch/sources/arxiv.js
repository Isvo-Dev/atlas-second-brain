const cheerio = require("cheerio");
const { readText, parseList, words, paced } = require("../helpers");

// arXiv asks for one request every three seconds, one at a time (info.arxiv.org/help/api/tou.html).
const inTurn = paced(3000);

/** Papers on arXiv, through its public API. All words of the query must match. */
module.exports = {
  id: "arxiv",
  label: "arXiv",
  kinds: ["paper"],
  async search({ query, limit, signal, fetchImpl }) {
    const wanted = words(query);
    if (wanted.length === 0) return [];
    const url = new URL("https://export.arxiv.org/api/query");
    url.searchParams.set(
      "search_query",
      wanted.map((word) => `all:${word}`).join(" AND ")
    );
    url.searchParams.set("max_results", String(limit));
    url.searchParams.set("sortBy", "relevance");
    const text = await inTurn(() => readText(fetchImpl, url, signal), signal);

    return parseList(text, (xml) => {
      const $ = cheerio.load(xml, { xml: true });
      if ($("feed").length === 0) return null;
      return $("entry")
        .toArray()
        .map((entry) => {
          const field = (name) => $(entry).children(name).first().text();
          const id = /\/abs\/([\w.\-/]+)$/.exec(field("id").trim());
          // arXiv reports a problem as an entry of its own.
          if (!id) throw new Error("not a paper");
          return {
            title: field("title"),
            url: `https://arxiv.org/abs/${id[1]}`,
            authors: $(entry)
              .children("author")
              .toArray()
              .map((author) => $(author).children("name").text()),
            date: field("published"),
            extract: field("summary"),
          };
        });
    });
  },
};
