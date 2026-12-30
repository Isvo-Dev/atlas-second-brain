const { parse } = require("node-html-parser");

const UNKNOWN = "unknown";
const MAX_AUTHORS = 20;
const MAX_TITLE_LENGTH = 200;

// Names of <meta> tags, most reliable first. "Modified" dates are left out on purpose.
const DATE_TAGS = [
  "article:published_time",
  "og:article:published_time",
  "citation_publication_date",
  "citation_date",
  "citation_online_date",
  "datepublished",
  "dc.date.issued",
  "dcterms.issued",
  "dc.date",
  "parsely-pub-date",
  "sailthru.date",
  "pubdate",
  "publishdate",
  "publish-date",
  "date",
];
const AUTHOR_TAGS = [
  "citation_author",
  "author",
  "dc.creator",
  "dcterms.creator",
  "parsely-author",
  "sailthru.author",
  "article:author",
];
const PAGE_TYPES =
  /(Article|BlogPosting|SocialMediaPosting|WebPage|Report|VideoObject|PodcastEpisode)$/;

/**
 * Turns a date as a source wrote it into ISO form, no more precise than it was given.
 * Anything impossible, ambiguous or in the future is "unknown": a wrong date is worse than none.
 * @param {unknown} value
 * @returns {string} eg: "2024", "2024-05", "2024-05-03", "2024-05-03T14:00:00+02:00" or "unknown"
 */
function publishedDate(value) {
  const text = typeof value === "string" ? value.trim() : "";
  const iso =
    /^(\d{4})(?:[-/](\d{1,2})(?:[-/](\d{1,2})(?:[T ](\d{2}:\d{2})(:\d{2})?(?:\.\d+)?\s?(Z|[+-]\d{2}:?\d{2})?)?)?)?$/i.exec(
      text.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3")
    );
  if (!iso) return writtenDate(text);

  const [, year, month, day, time, seconds = ":00", zone] = iso;
  const date = [year, month, day]
    .filter(Boolean)
    .map((part) => part.padStart(2, "0"))
    .join("-");
  if (!isPlausible(date)) return UNKNOWN;
  if (!time) return date;

  // Without a time zone the exact moment is not known, only the day.
  const offset = (zone || "Z")
    .toUpperCase()
    .replace(/^([+-]\d{2})(\d{2})$/, "$1:$2");
  const moment = `${date}T${time}${seconds}${offset}`;
  if (!isPlausible(moment)) return UNKNOWN;
  return zone ? moment : date;
}

/** Dates with the month as a word, eg: "July 23, 2024" or "Tue, 23 Jul 2024 23:30:00 GMT". */
function writtenDate(text) {
  const parts =
    /^(?:[a-z]{3,9},?\s+)?(?:([a-z]{3,9})\.?\s+(\d{1,2})|(\d{1,2})\s+([a-z]{3,9})\.?),?\s+(\d{4})(?:\s+(\d{2}:\d{2}:\d{2})\s+(GMT|UTC|[+-]\d{4}))?$/i.exec(
      text
    );
  if (!parts) return UNKNOWN;
  const [, month1, day1, day2, month2, year, time, zone] = parts;
  const month =
    "janfebmaraprmayjunjulaugsepoctnovdec".indexOf(
      (month1 || month2).slice(0, 3).toLowerCase()
    ) / 3;
  if (!Number.isInteger(month) || month < 0) return UNKNOWN;
  const date = `${year}-${month + 1}-${day1 || day2}`;
  if (!time) return publishedDate(date);
  return publishedDate(`${date}T${time}${/^[+-]/.test(zone) ? zone : "Z"}`);
}

/** Whether an ISO date exists in the calendar and is not a computer's zero date or in the future. */
function isPlausible(iso) {
  const at = Date.parse(iso);
  if (Number.isNaN(at) || at === 0 || Number(iso.slice(0, 4)) < 1000)
    return false;
  // JavaScript moves 30 February to March, so check that the day survived.
  const day = iso.slice(0, 10);
  if (day.length === 10 && new Date(day).toISOString().slice(0, 10) !== day)
    return false;
  return at < Date.now() + 24 * 60 * 60 * 1000;
}

/**
 * Joins the names of the authors, without links, repeats and layout spaces.
 * @param {unknown[]} names
 * @returns {string} eg: "Ada Example; Bo Sample" or "unknown"
 */
function authorNames(names = []) {
  const unique = new Map();
  for (const name of names) {
    if (typeof name !== "string") continue;
    const clean = name.replace(/\s+/g, " ").trim();
    if (!clean || clean.length > 200 || /^(https?:|www\.)/i.test(clean))
      continue;
    if (!unique.has(clean.toLowerCase()))
      unique.set(clean.toLowerCase(), clean);
  }
  const all = [...unique.values()];
  if (all.length === 0) return UNKNOWN;
  const rest = all.length - MAX_AUTHORS;
  return [
    ...all.slice(0, MAX_AUTHORS),
    ...(rest > 0 ? [`and ${rest} more`] : []),
  ].join("; ");
}

const asList = (value) => (Array.isArray(value) ? value : [value]);

/** All JSON-LD items of the page: top level and @graph, not what is nested in them (comments, related articles). */
function jsonLdItems(root) {
  const items = [];
  for (const script of root.querySelectorAll("script")) {
    if (!/ld\+json/i.test(script.getAttribute("type") || "")) continue;
    try {
      for (const item of asList(JSON.parse(script.rawText)))
        items.push(item, ...asList(item?.["@graph"]));
    } catch {
      // A page with broken JSON-LD can still have good meta tags.
    }
  }
  return items.filter((item) => item && typeof item === "object");
}

/** The items that describe this page. A page that lists several articles describes none of them, unless one is its own. */
function itemsAboutPage(items, link) {
  const address = (value) => {
    try {
      const url = new URL(value?.["@id"] || value, link);
      return `${url.host}${url.pathname}`.replace(/\/$/, "");
    } catch {
      return null;
    }
  };
  const typed = items.filter((item) =>
    asList(item["@type"]).some((type) => PAGE_TYPES.test(type))
  );
  const own = typed.filter((item) =>
    [item.url, item.mainEntityOfPage, item["@id"]].some(
      (value) => value && address(value) === address(link)
    )
  );
  if (own.length > 0) return own;
  return typed.length === 1 ? typed : [];
}

const plainText = (text) => (text || "").replace(/\s+/g, " ").trim();
const onlyLetters = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/**
 * Leaves out the name of the site at the end of a title, eg: "First loaf | Bread Blog".
 * Any other last part belongs to the title.
 */
function withoutSiteName(title, siteName, link) {
  const [, rest, last] = /^(.+)\s[|\-–—·•»]\s(.+)$/.exec(title) || [];
  if (!rest) return title;
  const host = new URL(link).hostname.replace(/^www\./, "");
  const names = [siteName, host, ...host.split(".").slice(0, -1)];
  return names.map(onlyLetters).includes(onlyLetters(last))
    ? rest.trim()
    : title;
}

/**
 * GitHub repeats the project in its titles, eg: "GitHub - baker/bread: Tools"
 * and "bread/oven.md at main · baker/bread".
 */
function withoutGitHubParts(title, link) {
  const { hostname, pathname } = new URL(link);
  const [, owner, project] = pathname.split("/");
  if (hostname !== "github.com" || !project) return title;
  const name = `${owner}/${project}`;
  const end = ` · ${name}`;
  if (title.endsWith(end))
    return title.slice(0, -end.length).replace(/ at \S+$/, "");
  const start = `GitHub - ${name}`;
  return title.startsWith(start) ? project + title.slice(start.length) : title;
}

/** The title a page gives itself, or null. */
function pageTitle(root, tags, link) {
  const siteName = plainText(tags.get("og:site_name")?.[0]);
  const title = [
    tags.get("og:title")?.[0],
    // A drawing in the page can have a title too.
    root.querySelectorAll("title").find((el) => !el.closest("svg"))?.text,
    ...["h1", "h2", "h3"].flatMap((heading) =>
      root.querySelectorAll(heading).map((el) => el.text)
    ),
  ]
    .map(plainText)
    .find(Boolean);
  if (!title) return null;
  const own = withoutGitHubParts(withoutSiteName(title, siteName, link), link);
  return own.length > MAX_TITLE_LENGTH
    ? `${own.slice(0, MAX_TITLE_LENGTH - 1).trimEnd()}…`
    : own;
}

/**
 * Reads the title, publication date and authors a web page states about itself.
 * @param {string} html - The HTML of the page
 * @param {string} link - The address of the page
 * @returns {{title: string|null, published: string, docAuthor: string}} "unknown" for a date or author the page does not state
 */
function pageMetadata(html, link) {
  try {
    const root = parse(html);
    const tags = new Map();
    for (const meta of root.querySelectorAll("meta")) {
      // An itemprop belongs to the block around it, which can be a comment.
      const block = meta.hasAttribute("itemprop") && meta.closest("[itemtype]");
      if (block && !PAGE_TYPES.test(block.getAttribute("itemtype"))) continue;
      const name = ["property", "name", "itemprop"]
        .map((attribute) => meta.getAttribute(attribute))
        .find(Boolean)
        ?.toLowerCase();
      if (name)
        tags.set(name, [
          ...(tags.get(name) || []),
          meta.getAttribute("content"),
        ]);
    }
    const items = jsonLdItems(root);
    const own = itemsAboutPage(items, link);
    const nameOf = (author) => {
      const id = author?.["@id"];
      const name =
        typeof author === "string"
          ? author
          : author?.name ||
            (id && items.find((item) => item["@id"] === id && item.name)?.name);
      return typeof name === "string" ? name.replace(/^\s*by\s+/i, "") : null;
    };

    // A tag that is repeated with other values is about more than this page.
    const dates = DATE_TAGS.map((name) => tags.get(name) || [])
      .filter((values) => new Set(values).size === 1)
      .map(([value]) => value);
    const authors = [
      ...AUTHOR_TAGS.slice(0, 1).map((name) => tags.get(name) || []),
      ...own.map((item) => asList(item.author).map(nameOf)),
      ...AUTHOR_TAGS.slice(1).map((name) => (tags.get(name) || []).map(nameOf)),
    ];
    const firstKnown = (values) =>
      values.find((value) => value !== UNKNOWN) || UNKNOWN;
    return {
      title: pageTitle(root, tags, link),
      published: firstKnown(
        [...dates, ...own.map((item) => item.datePublished)].map(publishedDate)
      ),
      docAuthor: firstKnown(authors.map(authorNames)),
    };
  } catch (error) {
    // The text of the page matters more than its date: never lose it here.
    console.error(
      "Could not read the title, date and author of the page.",
      error
    );
    return { title: null, published: UNKNOWN, docAuthor: UNKNOWN };
  }
}

module.exports = { pageMetadata, publishedDate, authorNames };
