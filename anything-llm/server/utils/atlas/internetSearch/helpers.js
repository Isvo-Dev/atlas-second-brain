const cheerio = require("cheerio");

const MAX_INPUT = 20_000;
// Words that say nothing about the subject. arXiv finds almost nothing when they must all match.
const SMALL_WORDS = new Set(
  "a an and are as at be by can do does for from how i in into is it my not of on or our should that the their there these this to us was we what when where which who why will with you your".split(
    " "
  )
);

/** A failure whose message may be shown to a person. Other errors are shown as "could not be reached". */
class SourceError extends Error {}

/**
 * Reads one answer of a service as text.
 * @param {Function} fetchImpl
 * @param {URL} url
 * @param {AbortSignal} signal
 */
async function readText(fetchImpl, url, signal) {
  const response = await fetchImpl(url.href, { signal });
  if (response.status === 429)
    throw new SourceError("Too many requests just now. Try again later.");
  if (!response.ok)
    throw new SourceError(
      `The service answered with error ${response.status}.`
    );
  return await response.text();
}

/** Turns an answer into a list; anything unexpected in it is one readable failure. */
function parseList(text, toList) {
  let list;
  try {
    list = toList(text);
  } catch {
    list = null;
  }
  if (!Array.isArray(list))
    throw new SourceError("The answer could not be read.");
  return list;
}

/** Text of a piece of HTML, without markup, scripts and styles. */
function htmlToText(html) {
  const spaced = String(html || "")
    .slice(0, MAX_INPUT)
    .replace(/<(p|br|li|pre|div)\b/gi, " <$1");
  const $ = cheerio.load(spaced);
  $("script, style").remove();
  return $.root().text();
}

/** Plain text in which only characters such as &amp; are encoded: a "<" in it is a real "<". */
function decodeText(text) {
  const safe = String(text || "")
    .slice(0, MAX_INPUT)
    .replace(/</g, "&lt;");
  return cheerio.load(`<body>${safe}</body>`)("body").text();
}

/** The words of a query that carry meaning, without any search syntax. */
function words(query) {
  return (query.match(/[\p{L}\p{N}]+(?:[.-][\p{L}\p{N}]+)*/gu) || []).filter(
    (word) => !SMALL_WORDS.has(word.toLowerCase())
  );
}

/** A question without its small words, for services that want every word to match. Search syntax stays. */
function withoutSmallWords(query) {
  const kept = query
    .split(" ")
    .filter((word) => !SMALL_WORDS.has(word.toLowerCase()));
  return kept.join(" ") || query;
}

/** Waits, and stops waiting when the signal says so. */
function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

/**
 * Makes a queue for a service that wants its requests one at a time with a pause between them.
 * @param {number} pauseMs - time between the start of two requests
 * @returns {<T>(job: () => Promise<T>, signal?: AbortSignal) => Promise<T>}
 */
function paced(pauseMs) {
  let last = Promise.resolve();
  let next = 0;
  return (job, signal) => {
    const turn = last.then(async () => {
      signal?.throwIfAborted();
      if (next > Date.now()) await wait(next - Date.now(), signal);
      next = Date.now() + pauseMs;
      return await job();
    });
    last = turn.catch(() => {});
    return turn;
  };
}

module.exports = {
  SourceError,
  readText,
  parseList,
  htmlToText,
  decodeText,
  words,
  withoutSmallWords,
  paced,
};
