// What the Following page says. No "@/" imports here, so node can test it directly.

export const KINDS = {
  youtube: { label: "YouTube channel", one: "video" },
  podcast: { label: "Podcast", one: "episode" },
  substack: { label: "Substack", one: "article" },
  blog: { label: "Blog or news site", one: "article" },
};

/** The names of the pieces of this kind of feed, eg: "episodes". */
export const piecesOf = (kind) => `${KINDS[kind]?.one ?? "piece"}s`;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const count = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** "just now", "12 minutes ago", "in 1 hour" or a date */
export function when(date, now = Date.now()) {
  const time = Date.parse(date ?? "");
  if (Number.isNaN(time)) return "";
  const gap = Math.abs(now - time);
  if (gap < MINUTE) return time > now ? "in a moment" : "just now";
  const text =
    gap < HOUR
      ? count(Math.round(gap / MINUTE), "minute")
      : gap < 24 * HOUR
        ? count(Math.round(gap / HOUR), "hour")
        : null;
  if (!text) return dayOf(date);
  return time > now ? `in ${text}` : `${text} ago`;
}

/** "26 December 2026" */
export const dayOf = (date) =>
  Number.isNaN(Date.parse(date ?? ""))
    ? ""
    : new Date(date).toLocaleDateString("en-GB", {
        day: "numeric",
        month: "long",
        year: "numeric",
      });

/** "1 h 22 min" */
export function lengthOf(seconds) {
  if (!seconds) return "";
  const minutes = Math.max(1, Math.round(seconds / 60));
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
}

/** The line under the name: when Atlas looked, and when it looks again. */
export function lookedAt(follow, now) {
  if (follow.looking) return "Looking for new pieces now";
  const last = `Last looked ${when(follow.lastLookedAt, now)}`;
  if (follow.paused) return `Paused. ${last}`;
  const next = Date.parse(follow.nextLookAt ?? "");
  return next > now
    ? `${last}, next look ${when(follow.nextLookAt, now)}`
    : last;
}

/** What is said beside a piece, or "" when its button says enough. */
export function pieceNote(piece, now) {
  if (piece.state === "adding") {
    const step = piece.step || "Adding";
    return piece.progress
      ? `${step} (${Math.round(piece.progress * 100)}%)`
      : step;
  }
  if (piece.state === "waiting") {
    const later = Date.parse(piece.nextTryAt ?? "") > now;
    return later
      ? `${piece.problem ?? ""} Atlas tries again ${when(piece.nextTryAt, now)}.`.trim()
      : "Waiting to be added";
  }
  if (piece.state === "failed") return piece.problem ?? "Not added.";
  if (piece.state !== "added") return "";
  if (piece.removed) return "Removed from the workspace";
  if (piece.partial)
    return "Only the beginning: the public feed gives no more. The rest may be for paying readers.";
  if (piece.already) return "Was already in the workspace";
  return piece.summing ? "Writing a summary" : "";
}

/** The button of a piece: open it, add it, or none while Atlas works on it. */
export function pieceAction(piece, now) {
  if (piece.state === "added") return piece.removed ? "add" : "open";
  if (piece.state === "failed") return "again";
  if (piece.state === "offered") return "add";
  return Date.parse(piece.nextTryAt ?? "") > now ? "again" : null;
}

/** Whether something is going on, so that the page asks for news more often. */
export const isBusy = (follows) =>
  follows.some(
    ({ looking, pieces }) =>
      looking ||
      pieces.some(
        ({ state, summing, nextTryAt }) =>
          state === "adding" || summing || (state === "waiting" && !nextTryAt)
      )
  );
