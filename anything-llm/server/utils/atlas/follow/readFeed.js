/**
 * Reads a public feed: RSS (podcasts, Substack, blogs) or Atom (YouTube, blogs).
 *
 * A feed comes from outside and can be broken, huge or made to hurt. So the text
 * is walked once from start to end, never searched again from an earlier place,
 * and Atlas gets a turn in between. What was read before a fault still counts.
 */
const { setImmediate: turn } = require("node:timers/promises");
const cheerio = require("cheerio");

/** Atlas gets a turn after so many milliseconds. A feed that takes too long counts as broken. */
const BUSY_MS = 20;
const LONGEST_MS = 10_000;
const MAX_ITEMS = 5_000;
const MAX_DEPTH = 100;
const MAX_TAG = 8_192;
const MAX_TEXT = 400_000;
/** A page is no piece: an address, a kind and a size are in the attributes. */
const WITH_ATTRIBUTES = ["link", "enclosure", "content", "summary"];

const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decode(text) {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|\w{2,6});/gi, (all, name) => {
    if (name[0] !== "#") return NAMED[name.toLowerCase()] ?? all;
    const code = /^#x/i.test(name)
      ? parseInt(name.slice(2), 16)
      : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

/** The text between two tags. Parts in CDATA are taken as they are. */
function valueOf(raw) {
  let text = "";
  let at = 0;
  while (at < raw.length) {
    const open = raw.indexOf("<![CDATA[", at);
    if (open < 0) break;
    const close = raw.indexOf("]]>", open);
    text += decode(raw.slice(at, open));
    text += raw.slice(open + 9, close < 0 ? raw.length : close);
    at = close < 0 ? raw.length : close + 3;
  }
  return (text + decode(raw.slice(at))).trim();
}

function attributesOf(tag) {
  const found = {};
  const next = /\s*([^\s=>"']+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
  next.lastIndex = tag.search(/\s|$/);
  for (let m = next.exec(tag); m; m = next.exec(tag))
    found[m[1].toLowerCase()] ??= decode(m[2] ?? m[3]).trim();
  return found;
}

/** Where a tag ends. An address in quotes can hold a ">". */
function endOfTag(xml, from) {
  const end = xml.indexOf(">", from);
  if (end < 0 || end - from > MAX_TAG) return end;
  const quotes = xml.slice(from, end).split('"').length - 1;
  if (quotes % 2 === 0) return end;
  const rest = xml.slice(end, end + MAX_TAG);
  const quote = rest.indexOf('"');
  const later = quote < 0 ? -1 : rest.indexOf(">", quote);
  return later < 0 ? end : end + later;
}

/** Whether a text is a feed and not, for example, a web page. */
const isFeed = (text) => /<(rss|feed|rdf:RDF)[\s>]/i.test(text.slice(0, 4096));

/** Collects the direct children of one element: the head of the feed, or one piece. */
const newElement = () => ({ fields: {}, links: [], enclosures: [] });

function keep(element, { name, parent, tag, raw }) {
  const path = parent ? `${parent}>${name}` : name;
  const attributes = WITH_ATTRIBUTES.includes(name) ? attributesOf(tag) : {};
  if (!parent && name === "enclosure") element.enclosures.push(attributes);
  if (!parent && (name === "link" || name === "atom:link") && attributes.href)
    element.links.push(attributes);
  if (Object.hasOwn(element.fields, path)) return;
  const value =
    attributes.type === "xhtml" ? raw : valueOf(raw.slice(0, MAX_TEXT));
  if (value) element.fields[path] = value;
}

/**
 * @param {string} xml
 * @returns {Promise<{head: object, items: object[], complete: boolean}>} raw
 *   elements; `complete` is false when the feed stops in the middle
 */
async function walk(xml) {
  const head = newElement();
  const items = [];
  let item = null;
  let stack = [];
  let at = 0;
  const began = Date.now();
  let rested = began;
  let steps = 0;
  let ended = false;

  /** Closes the innermost open element with this name, and what a broken feed left open inside it. */
  const close = (name, end) => {
    const place = stack.findLastIndex((open) => open.name === name);
    if (place < 0) return;
    const { from, tag } = stack[place];
    if (place <= 1)
      keep(item ?? head, {
        name,
        parent: place === 1 ? stack[0].name : null,
        tag,
        raw: xml.slice(from, end),
      });
    stack = stack.slice(0, place);
  };

  while (items.length < MAX_ITEMS) {
    if (++steps % 200 === 0 && Date.now() - rested > BUSY_MS) {
      if (Date.now() - began > LONGEST_MS)
        return { head, items, complete: false };
      await turn();
      rested = Date.now();
    }
    const open = xml.indexOf("<", at);
    if (open < 0) break;
    if (xml.startsWith("<![CDATA[", open) || xml.startsWith("<!--", open)) {
      const mark = xml[open + 2] === "[" ? "]]>" : "-->";
      const end = xml.indexOf(mark, open);
      if (end < 0) return { head, items, complete: false };
      at = end + 3;
      continue;
    }
    const end = endOfTag(xml, open);
    if (end < 0) return { head, items, complete: false };
    at = end + 1;
    if (end - open > 2 * MAX_TAG || "?!".includes(xml[open + 1])) continue;
    const tag = xml.slice(open + 1, end);
    const closing = tag[0] === "/";
    const name = /^[^\s/>]*/
      .exec(closing ? tag.slice(1) : tag)[0]
      .toLowerCase();
    const isItem = name === "item" || name === "entry";

    if (closing) {
      if (isItem && item) {
        items.push(item);
        item = null;
        stack = [];
      } else if (["rss", "feed", "rdf:rdf"].includes(name)) ended = true;
      else close(name, open);
    } else if (isItem) {
      // A piece that was never closed ends where the next one begins.
      if (item) items.push(item);
      item = newElement();
      stack = [];
    } else if (["rss", "feed", "rdf:rdf", "channel"].includes(name)) continue;
    else if (tag.endsWith("/")) {
      if (stack.length <= 1)
        keep(item ?? head, {
          name,
          parent: stack[0]?.name ?? null,
          tag: tag.slice(0, -1),
          raw: "",
        });
    } else if (stack.length < MAX_DEPTH) stack.push({ name, tag, from: at });
  }
  return { head, items, complete: ended || items.length === MAX_ITEMS };
}

// ---------------------------------------------------------------- HTML as text

const LEFT_OUT = new Set(
  "script style iframe svg img form button input noscript audio video source picture head".split(
    " "
  )
);
/** Boxes that ask to subscribe or share, which are no part of the piece. */
const BOXES =
  /subscription-widget|button-wrapper|captioned-button|share-dialog/;
const BLOCKS = new Set(
  "p div section article header footer blockquote figure figcaption ul ol table tr pre hr dl dt dd main aside".split(
    " "
  )
);

/** A piece of HTML as plain text with headings and lists. */
function textOfHtml(html) {
  const part = String(html ?? "").slice(0, MAX_TEXT);
  if (!/[<&]/.test(part)) return part.trim();
  // This reader takes one pass, also through broken or very deep HTML.
  const $ = cheerio.load(part, { xml: { xmlMode: false } });
  const out = [];
  const waiting = [...$.root().contents().toArray()].reverse();
  while (waiting.length) {
    const node = waiting.pop();
    if (typeof node === "string") {
      out.push(node);
      continue;
    }
    if (node.type === "text") {
      out.push(node.data.replace(/\s+/g, " "));
      continue;
    }
    if (!node.children || LEFT_OUT.has(node.name)) continue;
    if (BOXES.test(node.attribs?.class ?? "")) continue;
    let [before, after] = ["", ""];
    const heading = /^h([1-6])$/.exec(node.name);
    if (heading)
      [before, after] = [`\n\n${"#".repeat(Math.max(2, heading[1]))} `, "\n\n"];
    else if (node.name === "li") [before, after] = ["\n- ", "\n"];
    else if (node.name === "br") before = "\n";
    else if (node.name === "td" || node.name === "th") after = " | ";
    else if (BLOCKS.has(node.name)) [before, after] = ["\n\n", "\n\n"];
    out.push(before);
    if (after) waiting.push(after);
    for (let i = node.children.length - 1; i >= 0; i--)
      waiting.push(node.children[i]);
  }
  return out
    .join("")
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .replace(/\n- \n+/g, "\n- ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const oneLine = (html, longest = 300) =>
  textOfHtml(String(html ?? "").slice(0, 4_000))
    .replace(/^#+ /, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, longest);

// ---------------------------------------------------------------- the pieces

const timeOf = (date) => {
  const time = Date.parse(date ?? "");
  // A clock that is wrong must not keep a piece on top for years.
  return Number.isNaN(time) ? null : Math.min(time, Date.now());
};

/** "1:02:03", "62:03" or "3723" as seconds, or null */
function secondsOf(duration = "") {
  if (!/^\d{1,6}(:\d{1,2}){0,2}$/.test(duration)) return null;
  return duration.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
}

function absolute(address, base) {
  if (!address || !URL.canParse(address, base)) return null;
  const url = new URL(address, base);
  return ["http:", "https:"].includes(url.protocol) ? url.href : null;
}

const pageLink = ({ fields, links }, base) =>
  absolute(
    fields.link ||
      links.find(({ rel = "alternate" }) => rel === "alternate")?.href,
    base
  );

const isSound = ({ type = "", url = "", href = "" }) =>
  /^audio\//i.test(type) || /\.(mp3|m4a|ogg|wav)(\?|$)/i.test(url || href);

function pieceOf(raw, base) {
  const { fields, links, enclosures } = raw;
  const link = pageLink(raw, base);
  const sound =
    enclosures.find(isSound) ??
    links.find((one) => one.rel === "enclosure" && isSound(one));
  const time = timeOf(
    fields.pubdate || fields.published || fields["dc:date"] || fields.updated
  );
  const videoId = /^[\w-]{11}$/.exec(fields["yt:videoid"] ?? "")?.[0] ?? null;
  return {
    id: fields.guid || fields.id || link || sound?.url || "",
    rawTitle: fields.title || fields["media:group>media:title"] || "",
    time,
    link: videoId ? `https://www.youtube.com/watch?v=${videoId}` : link,
    videoId,
    sound: absolute(sound?.url ?? sound?.href, base),
    seconds: secondsOf(fields["itunes:duration"]),
    rawAuthor:
      fields["dc:creator"] ||
      fields["author>name"] ||
      fields["itunes:author"] ||
      fields.author ||
      "",
    whole: fields["content:encoded"] || fields.content || "",
    short: fields.description || fields.summary || "",
  };
}

/**
 * @typedef {object} Piece
 * @property {string} id - The feed's own name for it
 * @property {string} rawTitle
 * @property {number|null} time - When it was published
 * @property {string|null} link
 * @property {string|null} videoId
 * @property {string|null} sound - The address of the recording
 * @property {string} whole - HTML that should hold all of it, or ""
 * @property {string} short - HTML of a description, or ""
 */

/** What kind of feed this is, by what it holds and who made it. */
function kindOf(head, pieces, base) {
  if (pieces.some(({ videoId }) => videoId)) return "youtube";
  if (/^https:\/\/www\.youtube\.com\/feeds\//.test(base)) return "youtube";
  const newest = pieces.slice(0, 20);
  const heard = newest.filter(({ sound }) => sound).length;
  if (heard && heard >= 0.7 * newest.length) return "podcast";
  return /^substack$/i.test(head.fields.generator ?? "") ||
    /\.substack\.com$/i.test(new URL(base).hostname)
    ? "substack"
    : "blog";
}

/**
 * @param {string} xml
 * @param {string} base - The address of the feed
 * @returns {Promise<{name: string, kind: string, site: string|null, author: string, pieces: Piece[], complete: boolean}>} the newest piece first
 */
async function readFeed(xml, base) {
  const { head, items, complete } = await walk(xml);
  const pieces = items
    .map((item) => pieceOf(item, base))
    .filter(({ id, rawTitle }) => id || rawTitle);
  // Some feeds begin with the oldest one. Without dates the order of the feed counts.
  const dated = pieces.filter(({ time }) => time !== null);
  if (dated.length === pieces.length) pieces.sort((a, b) => b.time - a.time);
  return {
    name: oneLine(head.fields.title, 150) || new URL(base).hostname,
    kind: kindOf(head, pieces, base),
    site: pageLink(head, base),
    author: oneLine(
      head.fields["itunes:author"] ||
        head.fields["author>name"] ||
        head.fields.author,
      150
    ),
    pieces,
    complete,
  };
}

module.exports = { isFeed, oneLine, readFeed, textOfHtml };
