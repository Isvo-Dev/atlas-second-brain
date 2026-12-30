/**
 * Gets public feeds, and finds the feed behind an address that a person pasted:
 * a YouTube channel, a podcast, a Substack or a blog. Only the public internet
 * is asked, also after a redirect, and without any login or cookie.
 */
const http = require("node:http");
const https = require("node:https");
const dns = require("node:dns");
const { setTimeout: pause } = require("node:timers/promises");
const zlib = require("node:zlib");
const { isIP } = require("node:net");
const { promisify } = require("node:util");
const cheerio = require("cheerio");
const {
  isPublicAddress,
  publicFetch,
} = require("../internetSearch/publicFetch");
const { shownAddress } = require("../shownAddress");
const { isFeed, readFeed } = require("./readFeed");

const gunzip = promisify(zlib.gunzip);
const MAX_BYTES = 25 * 1024 * 1024;
const SILENT_MS = 20_000;
const LONGEST_MS = 60_000;
const GUESSES =
  "/feed /feed.xml /rss.xml /atom.xml /feed.atom /index.xml /rss".split(" ");

/** An error whose text is for the person. `code` says what kind it is. */
class FollowProblem extends Error {
  constructor(code, message, more = {}) {
    super(message);
    this.code = code;
    Object.assign(this, more);
  }
}

const NOT_PUBLIC =
  "This address does not lead to a public website, so Atlas does not open it.";
const NO_ANSWER = "The site did not answer in time.";
const OFFLINE = ["ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "ENETDOWN"];

function problemOf(error) {
  if (error instanceof FollowProblem) return error;
  const { code } = error;
  if (code === "ADDRESS_BLOCKED")
    return new FollowProblem("blocked", NOT_PUBLIC);
  if (code === "TOO_LARGE")
    return new FollowProblem(
      "large",
      "This list is too large for Atlas to read."
    );
  if (OFFLINE.includes(code))
    return new FollowProblem(
      "offline",
      "Atlas could not reach this site. Check the address and your internet connection."
    );
  if (error.name === "TimeoutError" || code === "SILENT")
    return new FollowProblem("slow", NO_ANSWER);
  return new FollowProblem("failed", "The connection to this site failed.");
}

function problemOfStatus(status, headers) {
  const wait = Number(headers["retry-after"]);
  const more = wait > 0 ? { waitMs: Math.min(wait, 86_400) * 1000 } : {};
  if (status === 404)
    return new FollowProblem(
      "missing",
      "The site says that this page or feed does not exist."
    );
  if (status === 410)
    return new FollowProblem(
      "gone",
      "The site says that this feed is gone for good."
    );
  if (status === 401 || status === 403)
    return new FollowProblem(
      "refused",
      "The site does not let Atlas read this without signing in."
    );
  if (status === 429)
    return new FollowProblem(
      "busy",
      "The site asked Atlas to come back later.",
      more
    );
  return new FollowProblem(
    "failed",
    `The site has a problem at the moment (error ${status}).`,
    { ...more, again: status >= 500 && !more.waitMs }
  );
}

/** The name is checked while connecting, so the checked address is the one that is used. */
const publicLookup = (lookup) => (host, options, done) =>
  lookup(host, { ...options, all: true }, (error, found) => {
    if (error) return done(error);
    if (!found.length || !found.every((one) => isPublicAddress(one.address)))
      return done(
        Object.assign(new Error("Not on the public internet."), {
          code: "ADDRESS_BLOCKED",
        })
      );
    return options.all
      ? done(null, found)
      : done(null, found[0].address, found[0].family);
  });

/** One request, for publicFetch, which checks each address and follows the redirects. */
function sendOnce(url, { signal, lookup, headers }) {
  return new Promise((resolve, reject) => {
    const request = (url.protocol === "https:" ? https : http).get(
      url,
      {
        signal,
        lookup: publicLookup(lookup),
        agent: false,
        headers: {
          "User-Agent": "Atlas",
          Accept: "application/rss+xml, application/atom+xml, */*;q=0.8",
          "Accept-Encoding": "gzip",
          ...headers,
        },
      },
      (response) => {
        const parts = [];
        let size = 0;
        const fail = (code) =>
          response.destroy(Object.assign(new Error(code), { code }));
        if (Number(response.headers["content-length"]) > MAX_BYTES)
          fail("TOO_LARGE");
        response.on("data", (part) => {
          size += part.length;
          if (size > MAX_BYTES) return fail("TOO_LARGE");
          parts.push(part);
        });
        response.on("error", reject);
        response.on("end", () =>
          resolve({
            status: response.statusCode,
            headers: response.headers,
            body: Buffer.concat(parts),
          })
        );
      }
    );
    request.setTimeout(SILENT_MS, () =>
      request.destroy(Object.assign(new Error("SILENT"), { code: "SILENT" }))
    );
    request.on("error", reject);
  });
}

async function textOf(body, headers) {
  let bytes = body;
  if (/gzip/i.test(headers["content-encoding"] ?? "") && body.length)
    bytes = await gunzip(body, { maxOutputLength: MAX_BYTES }).catch(
      (error) => {
        throw error.code === "ERR_BUFFER_TOO_LARGE"
          ? Object.assign(error, { code: "TOO_LARGE" })
          : error;
      }
    );
  const named =
    /charset=["']?([\w-]+)/i.exec(headers["content-type"] ?? "")?.[1] ??
    /^[^<]{0,3}<\?xml[^>]{0,100}?encoding=["']([\w-]+)/i.exec(
      bytes.toString("latin1", 0, 200)
    )?.[1];
  try {
    return new TextDecoder(named ?? "utf-8").decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

/** Changed only by tests. `againMs`: YouTube often refuses its feeds for a while and then answers again. */
const network = {
  lookup: dns.lookup,
  sendOnce,
  againMs: [1_000, 3_000],
  againYouTubeMs: [1_000, 3_000, 6_000],
};

/**
 * @param {string} address
 * @param {{etag?: string, lastModified?: string, signal?: AbortSignal}} [options] - what the site said the last time, so that it only answers when something is new
 * @returns {Promise<{notModified: boolean, text: string, url: string, movedTo: string|null, etag: string|null, lastModified: string|null}>}
 */
async function getText(address, { etag, lastModified, signal } = {}) {
  const longest = AbortSignal.timeout(LONGEST_MS);
  let last = null;
  // Where it moved for good, as long as each step on the way was for good.
  let movedTo = null;
  let forGood = true;
  try {
    const answer = await publicFetch(address, {
      signal: signal ? AbortSignal.any([signal, longest]) : longest,
      lookup: network.lookup,
      send: async (url, options) => {
        last = await network.sendOnce(url, {
          ...options,
          headers: {
            ...(etag && { "If-None-Match": etag }),
            ...(lastModified && { "If-Modified-Since": lastModified }),
          },
        });
        const { location } = last.headers;
        if ([301, 308].includes(last.status) && location && forGood)
          movedTo = URL.canParse(location, url)
            ? new URL(location, url).href
            : null;
        else if ([302, 303, 307].includes(last.status)) forGood = false;
        return last;
      },
    });
    const notModified = answer.status === 304;
    if (!answer.ok && !notModified)
      throw problemOfStatus(answer.status, last.headers);
    return {
      notModified,
      text: notModified ? "" : await textOf(last.body, last.headers),
      url: answer.url,
      movedTo,
      etag: last.headers.etag ?? null,
      lastModified: last.headers["last-modified"] ?? null,
    };
  } catch (error) {
    if (signal?.aborted) throw error;
    throw problemOf(longest.aborted ? longest.reason : error);
  }
}

/** Like getText, but asks again when the site has a short problem. */
async function getPatiently(address, options) {
  const waits = address.startsWith("https://www.youtube.com/feeds/")
    ? network.againYouTubeMs
    : network.againMs;
  for (const ms of waits) {
    try {
      return await getText(address, options);
    } catch (error) {
      if (!error.again) throw error;
      await pause(ms, null, { signal: options?.signal });
    }
  }
  return getText(address, options);
}

/** Reads a feed that is known. Null as `feed` means that nothing changed. */
async function getFeed(address, options) {
  const answer = await getPatiently(address, options);
  if (answer.notModified) return { ...answer, feed: null };
  if (!isFeed(answer.text))
    throw new FollowProblem(
      "no-feed",
      "The site gave a web page and not its list of new pieces."
    );
  const feed = await readFeed(answer.text, answer.url);
  if (!feed.pieces.length && !feed.complete)
    throw new FollowProblem(
      "broken",
      "The list of new pieces is broken at the moment, so Atlas could not read it."
    );
  return { ...answer, feed };
}

// ---------------------------------------------------------------- from a pasted address to a feed

const channelFeed = (id) =>
  `https://www.youtube.com/feeds/videos.xml?channel_id=${id}`;
const CHANNEL =
  /(?:feeds\/videos\.xml\?channel_id=|"externalId":")(UC[\w-]{22})/;

async function youtubeFeed(url) {
  if (url.pathname === "/feeds/videos.xml") return url.href;
  const list = url.pathname === "/playlist" && url.searchParams.get("list");
  if (list)
    return `https://www.youtube.com/feeds/videos.xml?playlist_id=${encodeURIComponent(list)}`;
  const id = /^\/channel\/(UC[\w-]{22})(\/|$)/.exec(url.pathname)?.[1];
  if (id) return channelFeed(id);

  let page = url.href;
  const isVideo =
    url.hostname === "youtu.be" || /^\/(watch|shorts|live)/.test(url.pathname);
  if (isVideo) {
    // YouTube's public answer about a video names its channel.
    const { text } = await getPatiently(
      `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url.href)}`
    );
    page = JSON.parse(text).author_url;
  } else if (!/^\/(@[^/]+|c\/[^/]+|user\/[^/]+)/.test(url.pathname))
    throw new FollowProblem(
      "no-feed",
      "This is not the page of a YouTube channel. Open the channel, copy its address and paste it here."
    );
  const { text } = await getPatiently(page);
  const found = CHANNEL.exec(text)?.[1];
  if (!found)
    throw new FollowProblem(
      "no-feed",
      "Atlas could not find this channel on YouTube. Open the channel, copy its address and paste it here."
    );
  return channelFeed(found);
}

/** The channel without its videos, for when YouTube shows the channel and does not give its feed. */
async function channelOnly(address) {
  const id = new URL(address).searchParams.get("channel_id");
  if (!id) return null;
  const site = `https://www.youtube.com/channel/${id}`;
  const { text } = await getPatiently(site);
  const $ = cheerio.load(text.slice(0, 2_000_000));
  const name = $('meta[property="og:title"]').attr("content")?.trim();
  if (!name) return null;
  const feed = { name, kind: "youtube", site, author: name, pieces: [] };
  return { address, feed, etag: null, lastModified: null, later: true };
}

/** Apple lists the public feed of a podcast. It gives the name to anyone who asks, without a key. */
async function appleFeed(url) {
  const id = /\/id(\d+)/.exec(url.pathname)?.[1];
  const { text } = id
    ? await getText(`https://itunes.apple.com/lookup?id=${id}&entity=podcast`)
    : { text: "{}" };
  const feed = JSON.parse(text).results?.find((one) => one.feedUrl)?.feedUrl;
  if (!feed)
    throw new FollowProblem(
      "no-feed",
      "Apple lists no public feed for this page. Paste the address of the podcast itself."
    );
  return feed;
}

/** What is known about a service without asking the page. */
async function knownFeed(url) {
  const host = url.hostname.replace(/^(www|m|music)\./, "");
  if (host === "youtube.com" || host === "youtu.be") return youtubeFeed(url);
  if (host === "podcasts.apple.com") return appleFeed(url);
  if (host.endsWith("spotify.com"))
    throw new FollowProblem(
      "no-feed",
      "Spotify gives no public feed. Look up the same podcast in Apple Podcasts, or on its own website, and paste that address."
    );
  const name =
    host === "substack.com"
      ? /^\/@([\w-]+)/.exec(url.pathname)?.[1]
      : host === "open.substack.com" &&
        /^\/pub\/([\w-]+)/.exec(url.pathname)?.[1];
  return name ? `https://${name}.substack.com/feed` : null;
}

/** The feeds that a web page names, without the one of its comments. */
function namedFeeds(html, base) {
  const $ = cheerio.load(html.slice(0, 1_000_000), { xml: { xmlMode: false } });
  return $("link")
    .toArray()
    .map(({ attribs }) => attribs)
    .filter(
      ({ rel = "", type = "", href, title = "" }) =>
        href &&
        /\balternate\b/i.test(rel) &&
        /^application\/(rss|atom)\+xml/i.test(type) &&
        !/comments/i.test(`${href} ${title}`) &&
        URL.canParse(href, base)
    )
    .map(({ href }) => {
      const feed = new URL(href, base);
      // The page of one Substack post names only the feed of its section.
      feed.searchParams.delete("sectionId");
      return feed.href;
    });
}

const NOTHING_FOUND =
  "Atlas found no public feed at this address. Paste the address of a YouTube channel, a podcast, a Substack or a blog.";

/** @returns {URL} */
function typedAddress(typed) {
  const text = String(typed ?? "").trim();
  if (!text) throw new FollowProblem("no-address", "Paste an address first.");
  let full = text;
  if (/^@[\w.-]+$/.test(text)) full = `https://www.youtube.com/${text}`;
  else if (!/^[a-z][a-z\d+.-]*:\/\//i.test(text)) full = `https://${text}`;
  const shown = shownAddress(full);
  if (!shown || /\s/.test(text) || text.length > 2_000)
    throw new FollowProblem("no-address", "This is not a web address.");
  if (shown.keyRemoved)
    throw new FollowProblem(
      "private",
      "This address holds a personal key, so the feed is not public. Atlas follows public feeds only."
    );
  return new URL(full);
}

/**
 * Finds the feed for what a person pasted.
 * @returns {Promise<{address: string, feed: object, etag: string|null, lastModified: string|null, later?: true}>} `later`: the pieces are not known yet
 */
async function findFeed(typed) {
  const url = typedAddress(typed);
  try {
    const known = await knownFeed(url);
    if (known) {
      try {
        return { address: known, ...(await getFeed(known)) };
      } catch (error) {
        const channel =
          error.again && CHANNEL.test(known) && (await channelOnly(known));
        if (!channel) throw error;
        return channel;
      }
    }

    const page = await getPatiently(url.href);
    if (isFeed(page.text))
      return {
        ...page,
        address: page.url,
        feed: await readFeed(page.text, page.url),
      };
    const named = namedFeeds(page.text, page.url).slice(0, 3);
    const guesses = GUESSES.map((path) => new URL(path, page.url).href);
    for (const address of new Set([...named, ...guesses])) {
      try {
        const found = await getFeed(address);
        if (found.feed.pieces.length) return { address, ...found };
      } catch (error) {
        // The next address may be the right one, but not when the whole site is away.
        if (["offline", "slow", "busy"].includes(error.code)) throw error;
      }
    }
  } catch (error) {
    if (error instanceof SyntaxError)
      throw new FollowProblem("no-feed", NOTHING_FOUND);
    throw problemOf(error);
  }
  throw new FollowProblem("no-feed", NOTHING_FOUND);
}

module.exports = { FollowProblem, findFeed, getFeed, getText, network };
