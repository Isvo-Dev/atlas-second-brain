// The words that the screens of a summary use.
import {
  clock,
  inWords,
  lineAt,
  readEpisode,
} from "../podcast/podcastText.mjs";

export const isBusy = (state) =>
  ["adding", "waiting", "reading"].includes(state);

/** What the button of a point says, or null when the source has no pages and no times. */
export function placeLabel({ page, moment }) {
  if (page !== null && page !== undefined) return `Page ${page}`;
  if (moment !== null && moment !== undefined) return clock(moment);
  return null;
}

/** Where a point opens in the reader. */
export function placeOf({ page, moment, quote }) {
  return {
    page: page ?? 1,
    at: { passage: quote, ...(moment === null ? {} : { second: moment }) },
  };
}

/** What is said at this second of a saved text with times, so that the reader can mark it. */
export function saidAt(text, second) {
  if (second === null || second === undefined) return "";
  const lines = readEpisode(text).flatMap(({ lines }) => lines);
  return lines[lineAt(lines, second)]?.text ?? "";
}

/** The address of a moment in a video on YouTube, or null for any other source. */
export function watchAt(webAddress, moment) {
  if (!webAddress || moment === null || moment === undefined) return null;
  if (!URL.canParse(webAddress)) return null;
  const url = new URL(webAddress);
  if (!/(^|\.)(youtube\.com|youtu\.be)$/.test(url.hostname)) return null;
  url.searchParams.set("t", `${Math.floor(moment)}s`);
  return url.href;
}

/** "Reading pages 4 to 9 · about 3 minutes left" */
export function stepText({ step, secondsLeft }) {
  return [
    step,
    Number.isFinite(secondsLeft) &&
      secondsLeft !== null &&
      `${inWords(secondsLeft)} left`,
  ]
    .filter(Boolean)
    .join(" · ");
}

const and = (list) =>
  list.length < 2
    ? list.join("")
    : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;

/** What a person has to know about the parts that are not in the summary, or "". */
export function gapText({ missing = [], leftOut = [] }) {
  return [
    missing.length && `Atlas could not read ${and(missing)}.`,
    leftOut.length && `Lists of references were left out: ${and(leftOut)}.`,
  ]
    .filter(Boolean)
    .join(" ");
}

/** The name under which the reader finds a source: that of its original, or that of its saved text. */
export const readerName = ({ docpath, filename }, meta) =>
  meta?.documents?.find((doc) => doc.docpath === docpath)?.filename ?? filename;

/** What the line under the bar says about one source. */
export function lineText(item) {
  const title = item.title ? `“${item.title}”` : "This source";
  if (item.status === "done") return `The summary of ${title} is ready.`;
  if (item.status === "sound")
    return "This link leads to sound. Atlas can listen to it.";
  if (item.status === "stopped")
    return `Stopped. What was read of ${title} is kept.`;
  if (item.status === "failed") return `${title}: ${item.error}`;
  return `${title} · ${stepText(item)}`;
}

const PDF_LIKE = /\.(pdf|docx|pptx|md|txt|html?)$/i;
const SOUND = /\.(mp3|m4a|wav)$/i;

/** @returns {"sound"|"document"|null} what the dialog does with a file */
export function kindOfFile(name) {
  if (SOUND.test(name)) return "sound";
  return PDF_LIKE.test(name) ? "document" : null;
}
