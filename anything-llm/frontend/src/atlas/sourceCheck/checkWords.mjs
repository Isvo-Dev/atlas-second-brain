/** The words of "Check sources": what was found, sorted for a person to read. */

export const LIMITS =
  "This check compares text. It does not judge whether a claim is true, or whether a source supports it. It runs on this computer and sends nothing out.";

const times = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const quoted = (words) => words.map((w) => `“${w}”`).join(" and ");

const short = (words) =>
  words.length > 200 ? `${words.slice(0, 200)}…` : words;

/** Why a person has to look, for each reason of the server. */
const REASONS = {
  short: ({ which }) =>
    `${which} stands in the source. So few words can also be there by chance.`,
  "short-missing": ({ which, where }) =>
    `${which} is not in ${where}. So few words can also be only a way of speaking.`,
  added: ({ detail }) =>
    `${short(detail)} was added to the quotation. Read the source to see whether the sense is still the same.`,
  "short-parts": () =>
    "The words beside the dots are too few to compare. Read the source to see what was left out.",
  far: () =>
    "The parts beside the dots stand far apart in the source. Read whether they belong together.",
  sense: ({ detail }) =>
    `The dots stand for “${short(detail)}”. That can change the sense. Read the source.`,
  elsewhere: ({ which }) =>
    `${which} is not in this source, but in another source of this sentence.`,
  cut: () =>
    "In the source a sign or a word belongs to this number. Without it the number says something else.",
  order: () => "The parts stand in another order in the source.",
  number: () => "The same number, written in another way.",
  punctuation: () =>
    "The same words. Only capital letters or punctuation differ.",
  "left-out": ({ detail }) => `The dots stand for “${short(detail)}”.`,
};

/** Why a part of the text was not compared. */
const SKIPPED = {
  "no-source-named": "No citation such as [1] belongs to this sentence.",
  unclosed:
    "A quotation mark has no partner, so Atlas cannot tell where the quotation starts or ends.",
  code: "This is code.",
  "in-sources": "This stands in the list of sources.",
};

/** Why a place is not found, or what a person should know about it. */
function noteOf(item) {
  if (item.outcome !== "not-found" && REASONS[item.reason])
    return REASONS[item.reason]({
      detail: item.detail ?? "",
      which: item.quote ? `“${item.quote}”` : "This",
      where: item.uncited ? "any source of this workspace" : "this source",
    });
  if (item.outcome === "read" && !item.passage)
    return "Not in these words in the source, and no passage comes close. Read the source to judge it yourself.";
  if (item.outcome === "read")
    return "Not in these words in the source. Read the nearest passage to judge it yourself.";
  if (item.status === "quote-found")
    return "The quotation is in the source. The words around it were not compared.";
  if (item.status === "number-missing")
    return `${item.missing.join(" and ")} ${item.missing.length === 1 ? "is" : "are"} not in this source.`;
  if (item.outcome !== "not-found") return "";
  if (item.status === "unreadable")
    return "This source has no text that Atlas can read.";
  if (item.reason === "no-entry")
    return `${item.marker} is not in the list of sources of this text.`;
  if (item.reason === "not-in-workspace")
    return "This source is not in this workspace, so there is nothing to compare with.";
  if (item.status === "quote-missing")
    return `${quoted(item.missing)} ${item.missing.length === 1 ? "is" : "are"} not in this source.`;
  return "No source in this workspace has these words.";
}

const byLine = (a, b) => a.line - b.line;

/**
 * The groups in the order a person needs them. Only what needs attention starts open.
 * @param {object} result - the answer of the server
 */
export function groupsOf(result) {
  const all = [
    ...result.citations,
    ...result.quotations.map((q) => ({ ...q, uncited: true })),
  ]
    .map((item) => ({
      ...item,
      note: noteOf(item),
      isNote: item.note === true,
    }))
    .sort(byLine);
  const those = (outcome) => all.filter((item) => item.outcome === outcome);
  return [
    {
      id: "not-found",
      title: "Not found",
      open: true,
      items: those("not-found"),
    },
    {
      id: "changed",
      title: "Found, but changed",
      open: true,
      items: those("changed"),
    },
    {
      id: "written",
      title: "Found, written differently",
      open: true,
      items: those("written"),
    },
    {
      id: "copied",
      title: "Copied without quotation marks",
      open: true,
      items: result.copied.map((c) => ({
        ...c,
        sentence: c.text,
        note: `${c.words} words in a row are the same as in the source. ${
          c.cited
            ? "The source is named, but the passage is not marked as a quotation."
            : "The source is not named here."
        }${c.also.length ? ` Also in: ${c.also.join(", ")}.` : ""}`,
      })),
    },
    {
      id: "read",
      title: "For you to read",
      open: false,
      items: those("read"),
    },
    {
      id: "found",
      title: "Found word for word",
      open: false,
      items: those("found"),
    },
    {
      id: "skipped",
      title: "Not compared",
      open: false,
      items: (result.skipped ?? []).map(({ text, line, reason }) => ({
        sentence: text,
        line,
        note: SKIPPED[reason],
      })),
    },
  ].filter((group) => group.items.length);
}

/** Only when every sentence was compared and stands in its source as it is written. */
const isAllFine = (result) =>
  result.citations.length > 0 &&
  result.citations.every(
    (c) => c.status === "verbatim" && c.outcome === "found"
  ) &&
  ![
    result.quotations,
    result.copied,
    result.agreement,
    result.unreadable,
    result.skipped ?? [],
  ].some((list) => list.length);

/** One line that says how it went. "No problems found" is as far as a text comparison can go. */
export function headline(result) {
  const count = Object.fromEntries(
    groupsOf(result).map(({ id, items }) => [id, items.length])
  );
  const places = result.citations.length + result.quotations.length;
  if (!places && !result.copied.length)
    return result.sources
      ? "There is nothing to compare in this text."
      : "This workspace has no sources to compare with.";
  const parts = [
    count["not-found"] && `${count["not-found"]} not found`,
    count.changed && `${count.changed} changed`,
    count.written && `${count.written} written differently`,
    count.read && `${count.read} for you to read`,
    count.found && `${count.found} found word for word`,
  ].filter(Boolean);
  const checked = places
    ? `${times(places, "place", "places")} checked: ${parts.join(", ")}.`
    : "";
  const copied = result.copied.length
    ? `${times(result.copied.length, "passage", "passages")} copied without quotation marks.`
    : "";
  const skipped = count.skipped
    ? `${times(count.skipped, "passage", "passages")} not compared.`
    : "";
  return [isAllFine(result) && "No problems found.", checked, copied, skipped]
    .filter(Boolean)
    .join(" ");
}

/** What a person should know before they rely on the result. */
export function remarks(result) {
  const empty =
    !result.citations.length &&
    !result.quotations.length &&
    !result.copied.length;
  const list = [];
  if (!result.sources && !empty)
    list.push("This workspace has no sources to compare with.");
  if (!result.sources)
    list.push(
      "Add the sources of this text to the workspace, then check again."
    );
  else if (empty)
    list.push(
      "It has no numbered citations such as [1], no quotation, and no passage of 12 or more words from a source of this workspace."
    );
  else if (!result.numbered)
    list.push(
      "This text has no numbered citations such as [1], so Atlas cannot tell which source a claim belongs to. It compared only the quotations and longer passages."
    );
  if (result.unreadable.length)
    list.push(
      `Not compared, because Atlas cannot read ${result.unreadable.length === 1 ? "its" : "their"} text: ${result.unreadable.join(", ")}.`
    );
  return list;
}

/** "3 sources cited, 2 independent", and why. */
export function agreementWords({ cited, independent, same, notes }) {
  const why = [
    ...same.map((titles) => `${titles.join(" and ")} are the same text.`),
    notes.length &&
      `${notes.join(" and ")} ${notes.length === 1 ? "is a note" : "are notes"}, not a source of ${notes.length === 1 ? "its" : "their"} own.`,
  ].filter(Boolean);
  return `${cited} sources cited, ${independent} independent. ${why.join(" ")}`;
}

/** "page 3" or "at 1:05", or "" when the text has no such place. */
export function placeWords(passage) {
  if (passage?.page) return `page ${passage.page}`;
  if (passage?.second === null || passage?.second === undefined) return "";
  const seconds = Math.floor(passage.second);
  return `at ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
