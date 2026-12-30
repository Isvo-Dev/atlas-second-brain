// Words and choices of the page that finds new sources.
// No "@/" imports here, so node can test it directly.
const KINDS = [
  { id: "paper", label: "Papers", one: "Paper" },
  { id: "podcast", label: "Podcasts", one: "Podcast episode" },
  { id: "video", label: "Videos", one: "Video" },
  { id: "article", label: "Articles", one: "Article" },
  { id: "post", label: "Discussions", one: "Discussion" },
  { id: "book", label: "Books", one: "Book" },
];

/** The kinds a person can choose, only those that a service can search now. */
export function kindChoices(services) {
  const known = KINDS.filter(({ id }) =>
    services.some(({ kinds }) => kinds.includes(id))
  );
  return [{ id: "all", label: "Everything" }, ...known];
}

/** The results under the heading of their kind, best first. */
export function inGroups(results) {
  return KINDS.map((kind) => ({
    ...kind,
    results: results.filter((result) => result.kind === kind.id),
  })).filter(({ results }) => results.length);
}

const KIND_WORDS =
  "(?:papers|studies|podcasts|episodes|videos|youtubes?|youtube videos|talks|articles|blog posts|books|literature)";
const FIND =
  "(?:find|look up|look for|search for|get|show|give|collect|gather)";
const ABOUT_WORDS = "(?:about|on|into|regarding|related to|covering)";
const REQUESTS = [
  // "Do some research about X", "I need research on X", "Research: X"
  `(?:(?:i )?(?:do|run|start|find|get|make|give|want|need)(?: me)? )?(?:(?:some|a|a bit of|a little|a quick|deep|quick) )*research(?: ${ABOUT_WORDS} |: ?)(.+)`,
  // "Help me research X", "Research X"
  "research (?!(?:method|design|question|plan|paper|finding|result|gap|show|say|suggest|team|budget|note)s?\\b)(.+)",
  // "Look up academic papers, podcasts, YouTubes about X"
  `${FIND} (?!the (?!latest|newest|best|most))(?:[^\\s]+ ){0,6}?${KIND_WORDS}\\b.*? (?:${ABOUT_WORDS}) (.+)`,
  // "Find an article about X", "Find cold chain podcasts"
  `${FIND} (?:me )?an? (?:[a-z]+ )?(?:paper|podcast|video|article|book|talk) ${ABOUT_WORDS} (.+)`,
  `${FIND} (?:me )?(?:(?:some|good|recent|academic|new) )*(?!(?:the|some|good|recent|academic|new|me|all)\\b)(.+?) ${KIND_WORDS}(?:(?:,| and| or)+ ${KIND_WORDS})*`,
  // "Are there any good podcasts about X", "What papers are there on X"
  `(?:are there|what are|which are|what|which|any|i'?m looking for|i am looking for|(?:i )?(?:need|want))(?: (?:any|some|good|the best|recent|academic|new))* ${KIND_WORDS}(?:(?:,| and| or)+ ${KIND_WORDS})*(?: (?:are there|exist|can you find|should i (?:read|watch|listen to)))? ${ABOUT_WORDS} (.+)`,
  `(?:do |make )?(?:a )?deep dive ${ABOUT_WORDS} (.+)`,
  `(?:find|look up|collect|gather) (?:me )?(?:everything|what (?:experts|people|others|researchers|scientists) (?:say|think|write)) ${ABOUT_WORDS} (.+)`,
  "what has been (?:written|published|researched) (?:about|on) (.+)",
  // "Look into X", "Search the internet for X"
  "(?:look into|investigate|read up on) (?!(?:why|whether|if|it|that|the)\\b)(.+)",
  "(?:search|look on|check) (?:the )?(?:internet|web|online) (?:for|about) (.+)",
].map((words) => new RegExp(`^${words}$`, "i"));

// The polite start of a request. It is taken off first, as often as it is there.
const POLITE =
  /^(?:hi|hey|hello|atlas|please|kindly|(?:can|could|would|will) you|i(?: would|'d) like(?: you)?|i (?:want|need)(?: you)? to|help me|let's|let us|to|and|also|now|then|do me a favou?r)\b[\s,:]*/i;
const KIND_LIST = new RegExp(
  `[,:;]? ?(?:(?:,|and|or) ?)*${KIND_WORDS}(?:(?:, ?| and | or )+${KIND_WORDS})+$`,
  "i"
);
const ENDING =
  /(?:[\s,]+(?:for me|please|thanks|thank you|online|on the (?:internet|web)|(?:and )?then (?:you )?\S.*|and (?:you )?(?:look|find|search|get|show|give|add|sum|tell|make)\b.*))$/i;
// What a person already has in Atlas is asked in the chat, not on the internet.
const MINE =
  /\b(?:my|our|these|those|this|attached|uploaded|above)\b(?=.*\b(?:about|on|into)\b)|\b(?:in|from|on|of|through|across) (?:my|our|the|these|those|this) (?:\S+ )?(?:sources?|library|shelf|papers?|notes?|documents?|files?|folder|workspace|chats?|meetings?|transcripts?|podcasts?|videos?|articles?)\b/i;

/** The topic in a request such as "Please look up papers and podcasts about software factories", or null. */
export function askedTopic(text) {
  if (text.length > 300 || text.trim().includes("\n") || MINE.test(text))
    return null;
  let words = text.replace(/\s+/g, " ").replace(/’/g, "'").trim();
  const asks = words.endsWith("?");
  words = words.replace(/[\s.?!]+$/, "");
  const all = words;
  while (POLITE.test(words)) words = words.replace(POLITE, "");
  // "Research X?" without "can you" is a question about research.
  if (asks && words === all && /^research /i.test(words)) return null;
  while (ENDING.test(words)) words = words.replace(ENDING, "");
  // "... about X, papers, podcasts and videos"
  if (/ about | on /i.test(words.replace(KIND_LIST, "")))
    words = words.replace(KIND_LIST, "");
  for (const request of REQUESTS) {
    const topic = request
      .exec(words)?.[1]
      .replace(/^["“'\s]+|["”'\s,;:]+$/g, "");
    if (topic && !/^(?:my|our|this|these|those|it|that|them)\b/i.test(topic))
      return topic;
  }
  return null;
}

/** The words that are sent: what was typed, on one line, without the request around the topic. */
export function searchWords(text) {
  return (askedTopic(text) ?? text).replace(/\s+/g, " ").trim();
}

function listed(names) {
  if (names.length < 2) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** Which services get the search words with this choice. */
export function whoGetsTheWords(services, kind) {
  const asked = services.filter(
    ({ kinds }) => kind === "all" || kinds.includes(kind)
  );
  // YouTube is only asked what the found videos are called.
  const names = asked
    .flatMap(({ label, asks }) => asks?.slice(0, 1) ?? [label])
    .filter((name, i, all) => all.indexOf(name) === i);
  const looksUp = asked.some(({ asks }) => asks?.includes("YouTube", 1));
  return `When you press Search, these words go to ${listed(names)}.${looksUp ? " YouTube is asked for the titles of the videos that were found, without your words." : ""}`;
}

const ABOUT = {
  arXiv: "arXiv has free research papers",
  DOAJ: "DOAJ lists journals that everybody may read",
  "dev.to": "dev.to has posts by software developers",
  "Hacker News": "Hacker News is a forum about technology",
};

/** What the less known services are, for this choice. */
export function aboutServices(services, kind) {
  const known = services
    .filter(({ kinds }) => kind === "all" || kinds.includes(kind))
    .map(({ label }) => ABOUT[label])
    .filter(Boolean);
  return known.length ? `${listed(known)}.` : "";
}

/** How the search ended. No answer is something else than nothing found. */
export function outcome({ results, failed }, services, kind) {
  if (results.length)
    return `${results.length} ${results.length === 1 ? "result" : "results"}`;
  const asked = services.filter(
    ({ kinds }) => kind === "all" || kinds.includes(kind)
  );
  const silent = asked.filter(({ label }) =>
    failed.some(({ source }) => source === label)
  );
  if (!silent.length) return "Nothing was found. Try fewer or other words.";
  if (silent.length === asked.length)
    return asked.length === 1
      ? `${asked[0].label} did not answer, so nothing was searched. Try again later.`
      : "None of the services answered, so nothing was searched. Try again later.";
  return "The services that answered found nothing. Try fewer or other words, or try again later.";
}

const SAVES = {
  paper:
    "Saves the whole paper when it is free to read, otherwise its summary.",
  podcast:
    "Atlas listens to the episode on this computer. That takes several minutes.",
  video: "Saves the captions of the video, with the times.",
  book: "Saves what the catalogue says about the book, not the book itself.",
  article: "Saves the text of the article.",
  post: "Saves the text of the discussion.",
};

/** What "Add to library" saves for a result of this kind. */
export function whatIsSaved(kind) {
  return SAVES[kind] ?? "Saves the text of the page.";
}

function shownDate(date) {
  if (/^\d{4}$/.test(date)) return date;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return "No date";
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

function shownAuthors(authors) {
  if (!authors.length) return "No author given";
  if (authors.length <= 3) return listed(authors);
  return `${authors[0]} and ${authors.length - 1} others`;
}

/** Author, date, kind and service of one result, on one line. */
export function resultLine({ authors, date, kind, source, length }) {
  const one = KINDS.find(({ id }) => id === kind)?.one;
  // The date of a shared video is not known, only when it was shared.
  const day = kind === "video" && date === "unknown" ? null : shownDate(date);
  return [shownAuthors(authors), day, length, one, source]
    .filter(Boolean)
    .join(" · ");
}

const minutes = (seconds) => {
  const n = Math.max(1, Math.round(seconds / 60));
  return `about ${n} ${n === 1 ? "minute" : "minutes"} left`;
};

/** How far one add is, in words. */
export function addLine({ state, step, secondsLeft, note, error }) {
  if (state === "added") return note ? `Added. ${note}` : "Added";
  if (state === "already") return "Already in this library";
  if (state === "stopped") return "Stopped. Nothing was saved.";
  if (state === "failed") return error;
  if (state === "waiting") return "Waiting for its turn";
  return [step, secondsLeft && minutes(secondsLeft)]
    .filter(Boolean)
    .join(" · ");
}

export const isRunning = ({ state }) =>
  state === "waiting" || state === "working";

/** The list as one sentence, for the top of it. */
export function addsLine(adds) {
  const done = adds.filter(({ state }) => /^(added|already)$/.test(state));
  const running = adds.filter(isRunning).length;
  return `${done.length} of ${adds.length} in your library${running ? "" : `. ${done.length ? "You can ask about them now." : "Nothing was added."}`}`;
}
