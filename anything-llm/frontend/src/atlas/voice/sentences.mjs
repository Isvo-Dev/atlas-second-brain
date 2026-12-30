import messageToSpeech from "../../utils/chat/messageToSpeech.js";

export const SPOKEN_LIMIT = 12;

const HIDDEN = [
  ["```", "```"],
  ["~~~", "~~~"],
  ["<think>", "</think>"],
];
const SHORT_FORMS = new Set(
  "dr mr mrs ms prof st vs no nr fig approx ca bzw usw inkl ggf".split(" ")
);
const WAIT = -1;

// Where a link, a citation, inline code or an address ends, so that dots inside it do not count.
function skip(text, at, final) {
  const rest = text.slice(at);
  const line = rest.split("\n", 1)[0];
  const open = !final && line.length === rest.length;
  if (/^https?:\/\//.test(rest)) {
    const address = line.match(/^\S+/)[0];
    if (open && address.length === line.length) return WAIT;
    return at + address.replace(/[.,;:!?)]+$/, "").length;
  }
  if (rest[0] === "`") {
    const end = line.indexOf("`", 1);
    if (end > 0) return at + end + 1;
    return open ? WAIT : at + 1;
  }
  if (rest[0] === "[") {
    const link = line.match(/^\[[^\]]*\](\([^)]*\))?/);
    if (link && (link[1] || (link[0] !== line && line[link[0].length] !== "(")))
      return at + link[0].length;
    return open ? WAIT : at + 1;
  }
  return at;
}

function isShortForm(before) {
  if (/^\s*\d+$/.test(before) || /(^|\D)\d{1,2}$/.test(before)) return true;
  const word = before.match(/[\p{L}.]+$/u)?.[0] ?? "";
  return (
    /^\p{Lu}$/u.test(word) ||
    /^(\p{L}\.)+\p{L}$/u.test(word) ||
    SHORT_FORMS.has(word.toLowerCase())
  );
}

// The end of the first sentence in the text, or WAIT when it may still go on.
function sentenceEnd(text, final) {
  let i = 0;
  while (i < text.length) {
    for (const [start] of HIDDEN) {
      if (text.startsWith(start, i)) return i;
      if (!final && start.startsWith(text.slice(i))) return WAIT;
    }
    const next = skip(text, i, final);
    if (next === WAIT) return WAIT;
    if (next > i) {
      i = next;
      continue;
    }
    if (text[i] === "\n") return i + 1;
    if (/[.!?…]/.test(text[i])) {
      const close = i + text.slice(i).match(/^[.!?…]+["'”»)\]*_]*/)[0].length;
      if (close === text.length) return final ? close : WAIT;
      const short = text[i] === "." && isShortForm(text.slice(0, i));
      if (/\s/.test(text[close]) && !short) return close;
      i = close;
      continue;
    }
    i += 1;
  }
  return final ? text.length : WAIT;
}

function speakable(raw) {
  const text = messageToSpeech(
    raw
      .replace(/\[(?:CONTEXT\s*)?\d+(?:\s*,\s*\d+)*\](?!\()/gi, "")
      .replace(/(?<!\]\()https?:\/\/[^\s)]*[^\s).,;:!?]/g, "the link")
  ).replace(/\s+([.,;:!?])/g, "$1");
  return /[\p{L}\p{N}]/u.test(text) ? text : "";
}

/**
 * Turns an answer that is still being written into sentences to speak, each once and in order.
 * `more` is true when the answer was longer than what is spoken.
 */
export function createSentenceReader({ limit = SPOKEN_LIMIT } = {}) {
  let text = "";
  let count = 0;
  const reader = { more: false, add, end: () => take(true) };

  function add(piece) {
    text += piece ?? "";
    return take(false);
  }

  function take(final) {
    const ready = [];
    while ((text = text.trimStart())) {
      const hidden = HIDDEN.find(([start]) => text.startsWith(start));
      if (hidden) {
        const end = text.indexOf(hidden[1], hidden[0].length);
        if (end < 0) {
          if (final) text = "";
          break;
        }
        text = text.slice(end + hidden[1].length);
        continue;
      }
      const end = sentenceEnd(text, final);
      if (end === WAIT) break;
      const sentence = speakable(text.slice(0, end));
      text = text.slice(end);
      if (!sentence) continue;
      if (count < limit) ready.push(sentence);
      else reader.more = true;
      count += 1;
    }
    return ready;
  }

  return reader;
}
