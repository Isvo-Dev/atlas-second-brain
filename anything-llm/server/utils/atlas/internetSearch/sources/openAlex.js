const { readText, parseList, htmlToText } = require("../helpers");

/** The abstract comes as a list of words with their places. */
function abstractText(places) {
  const words = [];
  for (const [word, at] of Object.entries(places ?? {}))
    for (const place of at) if (place < 2000) words[place] = word;
  return words.filter(Boolean).join(" ");
}

/**
 * Papers of all fields in OpenAlex (help.openalex.org/api). It is used only
 * when a key is stored, see `activeSources`.
 */
module.exports = {
  id: "openAlex",
  label: "OpenAlex",
  kinds: ["paper"],
  async search({ query, limit, signal, fetchImpl }) {
    const url = new URL("https://api.openalex.org/works");
    url.searchParams.set("search", query);
    url.searchParams.set("per_page", String(limit));
    url.searchParams.set(
      "select",
      "id,doi,display_name,publication_date,authorships,abstract_inverted_index"
    );
    url.searchParams.set("api_key", process.env.OPENALEX_API_KEY);
    const text = await readText(fetchImpl, url, signal);
    return parseList(text, (json) =>
      JSON.parse(json)
        .results.map((work) => ({
          title: htmlToText(work.display_name),
          // Only addresses of doi.org and OpenAlex itself, never one that somebody typed into a record.
          url: [work.doi, work.id].find((address) =>
            /^https:\/\/(doi\.org\/10\.|openalex\.org\/W\d+$)/.test(address)
          ),
          authors: (work.authorships ?? []).map(
            (one) => one.author?.display_name
          ),
          date: work.publication_date,
          extract: abstractText(work.abstract_inverted_index),
        }))
        .filter((work) => work.url)
    );
  },
};
