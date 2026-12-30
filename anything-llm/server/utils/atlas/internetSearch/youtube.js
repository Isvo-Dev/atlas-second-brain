const { withoutSmallWords } = require("./helpers");

const ID = /^[\w-]{11}$/;

/** The one address of a YouTube video, whatever form was pasted, or null. */
function videoAddress(address) {
  let url;
  try {
    url = new URL(String(address ?? "").trim());
  } catch {
    return null;
  }
  if (!["http:", "https:"].includes(url.protocol)) return null;
  const host = url.hostname.replace(/^(www|m|music)\./, "");
  const [, first, second] = url.pathname.split("/");
  let id = null;
  if (host === "youtu.be") id = first;
  else if (host === "youtube.com")
    id = ["shorts", "live", "embed"].includes(first)
      ? second
      : first === "watch" && url.searchParams.get("v");
  return ID.test(id || "") ? `https://www.youtube.com/watch?v=${id}` : null;
}

/** Title and channel of a public video, from the page that YouTube has for other programs (oembed.com). Null when it is gone. */
async function aboutVideo(address, { signal, fetchImpl }) {
  const url = new URL("https://www.youtube.com/oembed");
  url.searchParams.set("format", "json");
  url.searchParams.set("url", address);
  const answer = await fetchImpl(url.href, { signal });
  if (!answer.ok) return null;
  const { title, author_name: channel } = JSON.parse(await answer.text());
  return title ? { title, channel } : null;
}

/** Where a person finds more videos: the search of YouTube, in their own browser. */
const youtubeSearchPage = (query) =>
  `https://www.youtube.com/results?search_query=${encodeURIComponent(withoutSmallWords(query))}`;

module.exports = { videoAddress, aboutVideo, youtubeSearchPage };
