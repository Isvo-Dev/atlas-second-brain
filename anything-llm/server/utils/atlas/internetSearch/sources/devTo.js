const { readText, parseList, words, paced } = require("../helpers");

// dev.to refuses requests that follow each other quickly.
const inTurn = paced(3000);

const stem = (word) => word.toLowerCase().replace(/(ies|y|es|s)$/, "");

/**
 * Articles on dev.to of the past year, through its public API (developers.forem.com/api).
 * Its search matches loosely and puts the newest first, so the topic tag is asked first, and only
 * articles with all words of the query are kept.
 */
module.exports = {
  id: "devTo",
  label: "dev.to",
  kinds: ["article"],
  async search({ query, limit, signal, fetchImpl }) {
    const wanted = words(query);
    if (wanted.length === 0) return [];
    const tag = wanted
      .join("")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
    const found = new Map();

    const ask = async (path, params) => {
      const url = new URL(path, "https://dev.to");
      for (const [name, value] of Object.entries({
        ...params,
        top: "365",
        per_page: "60",
      }))
        url.searchParams.set(name, value);
      const text = await inTurn(() => readText(fetchImpl, url, signal), signal);
      for (const article of parseList(text, JSON.parse)) {
        const tags = [article?.tag_list, article?.tags].flat().filter(Boolean);
        const content = [
          article?.title,
          article?.description,
          article?.body_markdown,
          ...tags,
        ]
          .join(" ")
          .toLowerCase();
        const fits =
          tags.includes(tag) ||
          wanted.every((word) => content.includes(stem(word)));
        if (fits && /^https:\/\/dev\.to\//.test(article.url))
          found.set(article.url, {
            title: article.title,
            url: article.url,
            authors: [article.user?.name],
            date: article.published_at,
            extract: article.description,
          });
      }
    };

    // Either request can fail alone. That only matters when nothing was found.
    let problem = null;
    const attempt = (path, params) =>
      ask(path, params).catch((error) => {
        if (signal.aborted) throw error;
        problem = error;
      });
    if (tag && wanted.length <= 3) await attempt("/api/articles", { tag });
    if (found.size < limit) await attempt("/api/articles/search", { q: query });
    if (problem && found.size === 0) throw problem;
    return [...found.values()];
  },
};
