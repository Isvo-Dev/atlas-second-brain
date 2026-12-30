const {
  readText,
  parseList,
  htmlToText,
  decodeText,
  withoutSmallWords,
} = require("../helpers");

// Titles of posts that were removed.
const REMOVED = /^\[(dead|flagged|deleted)\]$/;

/** Posts and comments on Hacker News, through its public search (hn.algolia.com/api). */
module.exports = {
  id: "hackerNews",
  label: "Hacker News",
  kinds: ["post"],
  async search({ query, limit, signal, fetchImpl }) {
    const url = new URL("https://hn.algolia.com/api/v1/search");
    url.searchParams.set("query", withoutSmallWords(query));
    url.searchParams.set("tags", "(story,comment)");
    url.searchParams.set("hitsPerPage", String(limit));
    const text = await readText(fetchImpl, url, signal);
    return parseList(text, (json) =>
      JSON.parse(json)
        .hits.filter(
          (hit) =>
            /^\d+$/.test(hit.objectID) &&
            !REMOVED.test(hit.title || hit.story_title)
        )
        .map((hit) => ({
          title: hit.title
            ? decodeText(hit.title)
            : `Comment on: ${decodeText(hit.story_title) || "a post"}`,
          // The discussion, not the article it links to: author and date belong to the post.
          url: `https://news.ycombinator.com/item?id=${hit.objectID}`,
          authors: [hit.author],
          date: hit.created_at,
          extract:
            htmlToText(hit.comment_text || hit.story_text) ||
            (hit.url ? `Links to ${hit.url}` : ""),
        }))
    );
  },
};
