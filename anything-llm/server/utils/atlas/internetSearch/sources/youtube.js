const { readText, parseList, decodeText } = require("../helpers");
const { videoAddress } = require("../youtube");

/**
 * The search of YouTube itself (developers.google.com/youtube/v3/docs/search/list).
 * It is used only when a key is stored, see `activeSources`.
 */
module.exports = {
  id: "youtube",
  label: "YouTube",
  kinds: ["video"],
  async search({ query, limit, signal, fetchImpl }) {
    const url = new URL("https://www.googleapis.com/youtube/v3/search");
    for (const [name, value] of Object.entries({
      part: "snippet",
      type: "video",
      // Atlas reads the captions, so a video without them is of no use.
      videoCaption: "closedCaption",
      maxResults: String(limit),
      q: query,
      key: process.env.YOUTUBE_API_KEY,
    }))
      url.searchParams.set(name, value);
    const text = await readText(fetchImpl, url, signal);
    return parseList(text, (json) =>
      JSON.parse(json)
        .items.map(({ id, snippet }) => ({
          title: decodeText(snippet.title),
          url: videoAddress(`https://www.youtube.com/watch?v=${id.videoId}`),
          authors: [decodeText(snippet.channelTitle)],
          date: snippet.publishedAt,
          extract: decodeText(snippet.description),
        }))
        .filter(({ url }) => url)
    );
  },
};
