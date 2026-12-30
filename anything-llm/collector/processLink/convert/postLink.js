/**
 * Links to posts on social sites. X has an official service that gives a single
 * public post without a key. LinkedIn and Instagram do not allow programs to
 * read posts, so nothing is asked there.
 * https://docs.x.com/x-for-websites/oembed-api
 */
const { parse } = require("node-html-parser");

const SERVICE = "https://publish.x.com/oembed";
const MAX_BYTES = 100_000;
const MAX_REDIRECTS = 2;
const WAIT_MS = 10_000;

const X_HOST = /^((www|mobile|m)\.)?(x|twitter)\.com$/;
const X_POST =
  /^\/(?:i\/(?:web\/)?|(\w{1,15})\/)status(?:es)?\/(\d{1,20})(?:\/|$)/;
const CLOSED_SITES = [
  // With the country in front, eg: de.linkedin.com
  ["LinkedIn", /^((www|m|[a-z]{2})\.)?linkedin\.com$/],
  ["Instagram", /^((www|m)\.)?(instagram\.com|instagr\.am)$/],
];

// X cuts long posts near 280 characters, or 140 in scripts such as Japanese, and ends them with this sign.
const CUT_SIGN = /…$/;
const SHORTEST_CUT = 130;
/** Links at the end stand for a picture, a video, a quoted post or a page. */
const LINKS_AT_END = /(\s*(https:\/\/t\.co|pic\.(twitter|x)\.com)\/\S+)+\s*$/;

const NOT_SAVED = "Nothing was saved.";
const INSTEAD = "Save the post as a PDF or text file and add that file.";
/**
 * Off until it is settled what happens to a saved post that its author
 * deletes on X. Then also show "Post on X" in the menu of Add source.
 */
const savesPosts = () => process.env.ATLAS_SAVE_X_POSTS === "true";

const REFUSALS = {
  off: `Atlas does not read posts from X yet. ${NOT_SAVED} ${INSTEAD}`,
  notOnePost: `Atlas can add a single post from X, not this page. Open the post and copy its link. ${NOT_SAVED}`,
  gone: `This post is not there any more, or the link is wrong. ${NOT_SAVED}`,
  private: `X does not show this post to everyone. It may be private or protected. ${NOT_SAVED}`,
  later: `X did not answer. Try again later. ${NOT_SAVED}`,
  unreadable: `The answer from X could not be read. ${NOT_SAVED} ${INSTEAD}`,
  cut: `X gives only the beginning of this long post. ${NOT_SAVED} ${INSTEAD}`,
  noText: `This post has no text of its own, only a picture, a video or a link. ${NOT_SAVED}`,
};

class Refusal extends Error {}
const refuse = (kind) => {
  throw new Refusal(REFUSALS[kind]);
};

/** The body as text, or a refusal once it is larger than any post. */
async function limitedText(response) {
  const parts = [];
  let size = 0;
  for await (const part of response.body ?? []) {
    size += part.length;
    if (size > MAX_BYTES) refuse("unreadable");
    parts.push(part);
  }
  return Buffer.concat(parts).toString("utf8");
}

const isService = (url) => url.href.split(/[?#]/)[0] === SERVICE;

/** Asks the official address, and follows a redirect only to that same address. */
async function askX(address, signal) {
  const query = { url: address, omit_script: "1", dnt: "1", lang: "en" };
  let url = new URL(`${SERVICE}?${new URLSearchParams(query)}`);
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    const response = await fetch(url, {
      redirect: "manual",
      signal,
      headers: { "User-Agent": "Atlas", Accept: "application/json" },
    });
    const { status } = response;
    if (status === 200) return JSON.parse(await limitedText(response));
    await response.body?.cancel();
    if (status === 404) refuse("gone");
    if (status === 401 || status === 403) refuse("private");
    if (status === 429 || status >= 500) refuse("later");
    const location = response.headers.get("location");
    if (status < 300 || status >= 400 || !URL.canParse(location, url))
      refuse("unreadable");
    url = new URL(location, url);
    if (!isService(url)) refuse("unreadable");
  }
  return refuse("unreadable");
}

/** eg: "December 22, 2026" as "2026-12-22", or null */
function isoDate(text) {
  if (!/^[A-Z][a-z]+ \d{1,2}, \d{4}$/.test(text)) return null;
  const date = new Date(`${text} UTC`);
  return isNaN(date) ? null : date.toISOString().slice(0, 10);
}

/** Text, author, date and address from the answer of X. */
function postFrom(answer, id) {
  if (typeof answer?.html !== "string" || typeof answer.url !== "string")
    refuse("unreadable");
  const own = URL.canParse(answer.url) ? new URL(answer.url) : null;
  const [, handle, ownId] = X_POST.exec(own?.pathname) ?? [];
  if (!own || !X_HOST.test(own.hostname) || !handle || ownId !== id)
    refuse("unreadable");
  if (typeof answer.author_name !== "string") refuse("unreadable");

  const quote = parse(answer.html.replace(/<br\s*\/?>/gi, "\n"));
  const text = quote.querySelector("blockquote > p")?.text.trim() ?? "";
  const words = text.replace(LINKS_AT_END, "").trim();
  if (!words) refuse("noText");
  if (CUT_SIGN.test(words) && words.length >= SHORTEST_CUT) refuse("cut");
  return {
    text,
    name: answer.author_name.replace(/\s+/g, " ").trim() || handle,
    handle,
    published: isoDate(quote.querySelectorAll("a").at(-1)?.text.trim() ?? ""),
    address: `https://x.com/${handle}/status/${id}`,
  };
}

/** Why nothing may be asked at this address, or null. */
function whyNotAsked(link) {
  if (!URL.canParse(link)) return null;
  const { hostname, pathname } = new URL(link);
  const closed = CLOSED_SITES.find(([, host]) => host.test(hostname));
  if (closed)
    return `${closed[0]} does not allow programs to read posts. ${INSTEAD}`;
  return X_HOST.test(hostname) && !X_POST.test(pathname)
    ? REFUSALS.notOnePost
    : null;
}

/** Whether it leads to a site where Atlas does not open pages itself. */
const isPostSite = (link) =>
  Boolean(whyNotAsked(link)) ||
  (URL.canParse(link) && X_HOST.test(new URL(link).hostname));

/**
 * Reads the post behind a link, when the link leads to a social site.
 * @param {string} link
 * @param {{waitMs?: number}} [options]
 * @returns {Promise<null | {refusal: string} | {post: {text: string, name: string, handle: string, published: string|null, address: string}}>}
 *   null when the link leads anywhere else
 */
async function readPostLink(link, { waitMs = WAIT_MS } = {}) {
  const refusal = whyNotAsked(link);
  if (refusal) return { refusal };
  if (!isPostSite(link)) return null;
  if (!savesPosts()) return { refusal: REFUSALS.off };
  const [, handle = "i", id] = X_POST.exec(new URL(link).pathname);

  try {
    // Without the rest of the link, which can say who shared it.
    const address = `https://x.com/${handle}/status/${id}`;
    const answer = await askX(address, AbortSignal.timeout(waitMs));
    return { post: postFrom(answer, id) };
  } catch (error) {
    if (error instanceof Refusal) return { refusal: error.message };
    const kind = error instanceof SyntaxError ? "unreadable" : "later";
    return { refusal: REFUSALS[kind] };
  }
}

/** The post as the text of a source, so that an answer can say who wrote it and when. */
function postAsText({ text, name, handle, published, address }) {
  const day =
    published &&
    new Date(published).toLocaleDateString("en-GB", {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
  const head = `Post on X by ${name} (@${handle})${day ? `, ${day}` : ""}`;
  return `${head}\n\n${text}\n\n${address}`;
}

/** eg: "Ada Example on X: Bread needs time." */
function postTitle({ text, name }) {
  const words = text.replace(LINKS_AT_END, "").replace(/\s+/g, " ").trim();
  const start =
    words.length > 70 ? `${words.slice(0, 70).replace(/\s\S*$/, "")}…` : words;
  return `${name} on X: ${start}`;
}

module.exports = { readPostLink, isPostSite, postAsText, postTitle };
