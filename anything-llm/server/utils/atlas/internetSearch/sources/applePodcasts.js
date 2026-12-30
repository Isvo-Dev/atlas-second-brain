const { readText, parseList, paced } = require("../helpers");

// Apple allows about 20 requests in a minute (performance-partners.apple.com/search-api).
const inTurn = paced(3000);

// Shorter ones are mostly adverts and announcements.
const SHORTEST_MS = 3 * 60_000;

const length = (ms) =>
  ms > 0 ? `${Math.max(1, Math.round(ms / 60_000))} min` : "";

/** Single podcast episodes in the public directory of Apple Podcasts. It needs no key. */
module.exports = {
  id: "applePodcasts",
  label: "Apple Podcasts",
  kinds: ["podcast"],
  async search({ query, limit, signal, fetchImpl }) {
    const url = new URL("https://itunes.apple.com/search");
    url.searchParams.set("term", query);
    url.searchParams.set("media", "podcast");
    url.searchParams.set("entity", "podcastEpisode");
    // Some are left out below.
    url.searchParams.set("limit", String(limit * 2));
    const text = await inTurn(() => readText(fetchImpl, url, signal), signal);
    return parseList(text, (json) =>
      JSON.parse(json)
        .results.filter(
          ({ kind, trackViewUrl, episodeUrl, trackTimeMillis }) =>
            kind === "podcast-episode" &&
            !(trackTimeMillis < SHORTEST_MS) &&
            /^https:\/\/podcasts\.apple\.com\//.test(trackViewUrl) &&
            // An episode that only subscribers can hear has no sound here.
            /^https?:\/\//.test(episodeUrl)
        )
        .slice(0, limit)
        .map((episode) => ({
          title: episode.trackName,
          url: episode.trackViewUrl,
          authors: [episode.collectionName],
          date: episode.releaseDate,
          extract: episode.description || episode.shortDescription,
          sound: episode.episodeUrl,
          length: length(episode.trackTimeMillis),
        }))
    );
  },
};
