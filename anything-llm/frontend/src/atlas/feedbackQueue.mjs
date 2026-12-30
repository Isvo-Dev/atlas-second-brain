/**
 * Feedback comments: the queue saved on this device and the text that leaves it.
 * Nothing here writes to a server.
 */
import { FEEDBACK_KINDS, feedbackKindLabel } from "./feedbackKind.mjs";

export const FEEDBACK_EMAIL = "";
export const QUEUE_STORAGE_KEY = "atlas.feedback.queue.v1";
const MAILTO_BODY_SAFE_LIMIT = 1750;
const SHORTENED_NOTE =
  "\n\n[Shortened to fit in an e-mail. Paste the full report below if needed.]";

const OLD_CATEGORIES = { feature: "idea", polish: "look" };

/** Comments saved by an older Atlas get today's labels and file paths. */
function upgradeItem({ categoryLabel, ...item }) {
  const category =
    OLD_CATEGORIES[item.category] ??
    item.category ??
    (/bug/i.test(categoryLabel) ? "bug" : undefined);
  item.category = FEEDBACK_KINDS.some(({ id }) => id === category)
    ? category
    : "idea";
  if (typeof item.likelyFile === "string")
    item.likelyFile = item.likelyFile.replace(/^anything-llm\//, "");
  return item;
}

function deviceStorage(name) {
  try {
    return globalThis[name] || null;
  } catch {
    return null;
  }
}

function readQueue(storage) {
  try {
    const parsed = JSON.parse(storage?.getItem(QUEUE_STORAGE_KEY) || "[]");
    return Array.isArray(parsed)
      ? parsed
          .filter((item) => item && typeof item === "object")
          .map(upgradeItem)
      : [];
  } catch {
    return [];
  }
}

/** Returns false when the comments could not be saved on this device. */
export function saveQueue(items, storage = deviceStorage("localStorage")) {
  if (!storage) return false;
  try {
    if (!items.length) storage.removeItem(QUEUE_STORAGE_KEY);
    else storage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(items));
    return true;
  } catch {
    return false;
  }
}

/** Reads the saved queue and moves an older per-session queue into it once. */
export function loadSavedQueue(
  storage = deviceStorage("localStorage"),
  session = deviceStorage("sessionStorage")
) {
  const saved = readQueue(storage);
  const known = new Set(saved.map((item) => item.id));
  const old = readQueue(session).filter((item) => !known.has(item.id));
  const queue = [...saved, ...old];
  if (!old.length || saveQueue(queue, storage)) {
    try {
      session?.removeItem(QUEUE_STORAGE_KEY);
    } catch {
      /* sessionStorage unavailable */
    }
  }
  return queue;
}

function formatSingleItemMarkdown(item, index = null) {
  const label = feedbackKindLabel(item.category);
  const heading =
    index !== null
      ? `### ${index + 1}. ${label} — ${item.screen || item.route}`
      : `### Atlas Visual Feedback (${label}) — ${item.screen || item.route}`;
  return [
    heading,
    `- **Comment:** ${item.comment || "(no comment added)"}`,
    `- **Screen & Region:** ${item.screen || item.route} → **${item.region || "UI Surface"}**`,
    item.likelyFile ? `- **Likely Source File:** \`${item.likelyFile}\`` : null,
    item.componentHint
      ? `- **React Component:** \`${item.componentHint}\``
      : null,
    item.testId ? `- **Test ID:** \`${item.testId}\`` : null,
    `- **Selector:** \`${item.selector}\``,
    item.nearestHeading
      ? `- **Section Heading:** "${item.nearestHeading}"`
      : null,
    item.snippet ? `- **Clicked Text / Label:** "${item.snippet}"` : null,
    item.role ? `- **ARIA Role:** ${item.role}` : null,
    `- **Route / State:** \`${item.route}\` · workspace \`${item.workspace}\` · view \`${item.workspaceView}\` · theme \`${item.appearance}/${item.colorMode}\` (${item.viewport})`,
    `- **Bounds / Captured:** rect ${item.bounds} · ${item.capturedAt}`,
  ]
    .filter(Boolean)
    .join("\n");
}

export function formatBatchPacket(items) {
  if (!items.length) return "";
  if (items.length === 1) {
    return formatSingleItemMarkdown(items[0], null);
  }
  const header = [
    `## Atlas Visual Feedback Batch (${items.length} comments)`,
    "",
  ];
  const body = items.map((it, idx) => formatSingleItemMarkdown(it, idx));
  return [...header, body.join("\n\n---\n\n")].join("\n");
}

/** Text cut inside an emoji leaves half a character, which a link cannot hold. */
function dropHalfCharacters(text) {
  return text.replace(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
    ""
  );
}

function formatCompactEmailBody(items) {
  const full = formatBatchPacket(items);
  if (full.length <= MAILTO_BODY_SAFE_LIMIT) {
    return { body: full, truncated: false };
  }
  const compactLines = [
    `Atlas Feedback Batch (${items.length} comments):`,
    "",
    ...items.map(
      (it, idx) =>
        `${idx + 1}. [${feedbackKindLabel(it.category)}] ${it.comment || "(no comment)"}\n   Screen: ${it.screen || it.route} > ${it.region || "UI"} | File: ${it.likelyFile || "unknown"}\n   Selector: ${it.selector}${it.snippet ? ` ("${it.snippet}")` : ""} | Theme: ${it.appearance}/${it.colorMode}`
    ),
  ].join("\n");

  if (compactLines.length <= MAILTO_BODY_SAFE_LIMIT) {
    return { body: compactLines, truncated: false };
  }
  return {
    body: compactLines.slice(0, MAILTO_BODY_SAFE_LIMIT - 120) + SHORTENED_NOTE,
    truncated: true,
  };
}

/** The exact e-mail: the review shows it and the link carries it. */
export function buildEmailDraft(items) {
  const { body, truncated } = formatCompactEmailBody(items);
  const subject =
    items.length === 1
      ? `[Atlas ${feedbackKindLabel(items[0].category)}] ${items[0].route}`
      : `[Atlas Feedback Batch · ${items.length} comments]`;
  return {
    to: FEEDBACK_EMAIL,
    subject,
    body: dropHalfCharacters(body),
    truncated,
  };
}

export function mailtoHref({ to, subject, body }) {
  return `mailto:${to}?subject=${encodeURIComponent(
    subject
  )}&body=${encodeURIComponent(body)}`;
}
