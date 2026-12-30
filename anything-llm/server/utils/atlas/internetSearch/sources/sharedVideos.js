const { readText, parseList, withoutSmallWords, words } = require("../helpers");
const { videoAddress, aboutVideo } = require("../youtube");

const MAX_LOOKED_AT = 200;
const day = (date) =>
  new Date(date).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

/**
 * YouTube videos without a key. YouTube does not let programs open its search
 * page, so Atlas looks for videos that people shared on Hacker News
 * (hn.algolia.com/api). YouTube then only says what each of them is called.
 */
module.exports = {
  id: "sharedVideos",
  label: "YouTube videos on Hacker News",
  asks: ["Hacker News", "YouTube"],
  kinds: ["video"],
  async search({ query, limit, signal, fetchImpl }) {
    if (words(query).length === 0) return [];
    const url = new URL("https://hn.algolia.com/api/v1/search");
    url.searchParams.set("query", `${withoutSmallWords(query)} youtube.com`);
    url.searchParams.set("tags", "story");
    url.searchParams.set("hitsPerPage", String(MAX_LOOKED_AT));
    const text = await readText(fetchImpl, url, signal);
    const shared = new Map();
    for (const hit of parseList(text, (json) => JSON.parse(json).hits)) {
      const address = videoAddress(hit.url);
      if (address && hit.title && !shared.has(address))
        shared.set(address, hit);
    }
    const videos = await Promise.all(
      [...shared].slice(0, limit).map(async ([address, hit]) => {
        // Without an answer the video is still shown, with the title it was shared with.
        const known = await aboutVideo(address, { signal, fetchImpl }).catch(
          () => ({ title: hit.title.replace(/\s*\[video\]\s*$/i, "") })
        );
        signal?.throwIfAborted();
        return (
          known && {
            title: known.title,
            source: "YouTube",
            url: address,
            authors: [known.channel ?? ""],
            date: "",
            extract: `Shared on Hacker News on ${day(hit.created_at)}.`,
          }
        );
      })
    );
    return videos.filter(Boolean);
  },
};
