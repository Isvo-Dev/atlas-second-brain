/** Reads the list of episodes from a podcast feed (RSS). */

const MAX_EPISODES = 50;
const MAX_ITEMS = 20_000;
const MAX_ITEM_CHARS = 500_000;
const MAX_TEXT_CHARS = 2_000;
const MAX_TAG_CHARS = 8_000;
const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decode(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, name) => {
    if (name[0] !== "#") return NAMED[name.toLowerCase()] ?? whole;
    const code = /^#x/i.test(name)
      ? parseInt(name.slice(2), 16)
      : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

/**
 * Where an opening tag starts and ends, or null. Everything here reads a feed only once from front to back: a feed that is
 * broken, or made to be slow, must not hold up Atlas.
 */
function openTag(lower, tag, from = 0) {
  for (let at = from; ; at += 1) {
    at = lower.indexOf(`<${tag}`, at);
    if (at < 0) return null;
    if (!/[\s>/]/.test(lower[at + tag.length + 1] ?? "")) continue;
    const end = lower.indexOf(">", at);
    return end < 0 ? null : { at, end: end + 1 };
  }
}

/** The text of the first such element, without markup, or "". */
function textOf(xml, tag) {
  const lower = xml.toLowerCase();
  const open = openTag(lower, tag);
  const close = open ? lower.indexOf(`</${tag}>`, open.end) : -1;
  if (close < 0) return "";
  const inside = xml.slice(open.end, close).trim();
  const isCdata = inside.startsWith("<![CDATA[") && inside.endsWith("]]>");
  return decode(
    (isCdata ? inside.slice(9, -3) : inside).slice(0, MAX_TEXT_CHARS)
  )
    .replace(/<[^<>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The address of the sound of an episode, or null. */
function soundOf(item) {
  const lower = item.toLowerCase();
  for (let tag = openTag(lower, "enclosure"); tag; ) {
    const address = /\surl\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(
      item.slice(tag.at, Math.min(tag.end, tag.at + MAX_TAG_CHARS))
    );
    const found = decode((address?.[1] ?? address?.[2] ?? "").trim());
    if (found) return found;
    tag = openTag(lower, "enclosure", tag.end);
  }
  return null;
}

/** The text of each episode. One that is not closed ends where the next one starts. */
function* itemsOf(xml) {
  const lower = xml.toLowerCase();
  let item = openTag(lower, "item");
  for (let count = 0; item && count < MAX_ITEMS; count += 1) {
    const next = openTag(lower, "item", item.end);
    const text = xml.slice(item.end, next?.at ?? xml.length);
    yield text.slice(0, MAX_ITEM_CHARS);
    item = next;
  }
}

/** "1:02:03", "62:03" or "3723" → 3723, or null */
function secondsOf(duration) {
  if (!/^\d+(:\d{1,2}){0,2}$/.test(duration)) return null;
  return duration.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
}

const dayOf = (date) => {
  const time = Date.parse(date);
  return Number.isNaN(time) ? null : new Date(time).toISOString().slice(0, 10);
};

/** Whether a downloaded text is a feed. */
const isFeed = (text) => /<rss[\s>]/i.test(text.slice(0, 4096));

/** The newest first. Some feeds start with the oldest one. An episode without a date stays with the one before it. */
function newestFirst(episodes) {
  let last = Infinity;
  const dated = episodes.map((episode) => {
    last = Number.isNaN(episode.time) ? last : episode.time;
    return { episode, time: last };
  });
  return dated
    .sort((a, b) => (a.time === b.time ? 0 : b.time - a.time))
    .map(({ episode }) => episode);
}

/**
 * The newest episodes with sound.
 * @param {string} xml
 * @param {string} base - The address of the feed
 * @returns {{show: string, episodes: {title: string, published: string|null, seconds: number|null, address: string}[]}}
 */
function readFeed(xml, base) {
  const first = openTag(xml.toLowerCase(), "item");
  const head = xml.slice(0, first?.at ?? xml.length);
  const episodes = [];
  for (const item of itemsOf(xml)) {
    const address = soundOf(item);
    if (!address || !URL.canParse(address, base)) continue;
    const date = textOf(item, "pubdate");
    episodes.push({
      time: Date.parse(date),
      title: textOf(item, "title") || "Episode without a title",
      published: dayOf(date),
      seconds: secondsOf(textOf(item, "itunes:duration")),
      address: new URL(address, base).href,
    });
  }
  return {
    show: textOf(head, "title"),
    episodes: newestFirst(episodes)
      .slice(0, MAX_EPISODES)
      .map(({ time: _time, ...episode }) => episode),
  };
}

module.exports = { isFeed, readFeed };
