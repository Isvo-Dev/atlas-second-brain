/**
 * Words, numbers, signs and places in a text. Line breaks and Markdown do not count. Accents, spaces between words, signs
 * and units do: "schon" is not "schön", "not able" is not "notable" and 5 is not -5.
 */

const PLACE =
  /<!--\s*page:\s*(\d+)\s*-->|\[(?:visual|audio|speech) (\d+(?:\.\d+)?)s[^\]\n]*\]:?/gi;
const PLACEHOLDER =
  /^\*\((?:empty page|no extractable text layer[^)\n]*)\)\*\s*$/gim;
const PASSAGE_WORDS = 50;
const MAX_HITS = 5000;
const MAX_COMPARED = 400; // words of one quotation that are compared one by one
const FEW = 200; // places of a word that are looked at one by one
const MAX_STEPS = 20_000; // words compared for one quotation that stands nearly the same in very many places

const blank = (match) => " ".repeat(match.length);

// What a page does not show: the tags of a web page, the address of a link, the number of a footnote, a list mark.
const NOT_TEXT = [
  /<!--[^>]*-->/g,
  /<\/?(?:a|b|i|em|strong|u|p|br|hr|div|span|img|ul|ol|li|h[1-6]|table|thead|tbody|tr|td|th|code|pre|blockquote|iframe|small|mark|cite|q)(?:\s+[\w-]+(?:\s*=\s*(?:"[^"<>]*"|'[^'<>]*'|[^\s"'<>]+))?)*\s*\/?>/gi,
  /(?<=\])\((?:https?:|mailto:|#|\/)[^()\s]*(?:\s+"[^"\n]*")?\)/g,
  /(?<=[\p{L}\p{M}.,;:!?)"”’»])\[\^?\d{1,3}\]/gu,
  /^[ \t]*(?:(?:[-*+•‣◦]|#{1,6})[ \t]+|>(?![ \t]*[\d.])[ \t]*)+/gm,
];
const withoutLayout = (text) =>
  NOT_TEXT.reduce((rest, pattern) => rest.replace(pattern, blank), text);

// Scripts that put no space between words: every sign counts by itself.
const SPACELESS = String.raw`[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}ー]`;
const LETTER = String.raw`(?:(?!${SPACELESS})[\p{L}\p{M}\p{N}])`;
const TOKEN = new RegExp(
  [
    String.raw`(?<number>(?<![\p{L}\p{M}\p{Nd}])(?:\p{Nd}{1,3}(?:[ \u00a0\u202f\u2009'’]\p{Nd}{3})+(?!\p{Nd})(?:[.,]\p{Nd}+)?|\p{Nd}+(?:[.,]\p{Nd}+)*|(?<![\p{L}\p{M}\p{N}.])\.\p{Nd}+))`,
    String.raw`(?<single>${SPACELESS}\p{M}*)`,
    // A hyphen or a soft hyphen between letters is inside a word, also at the end of a line.
    String.raw`(?<word>${LETTER}+(?:(?<=[\p{L}\p{M}])(?:\u00ad|[-‐‑])(?:[^\S\n]*\n\s*)?(?=\p{L})${LETTER}+)*)`,
    String.raw`(?<sign>[\p{Sc}%‰°<>≤≥≠≈±×÷√∞−+^]|(?<!=)=(?!=)|~(?=\p{Nd})|(?<=\p{Nd} ?)[-–—](?= ?\p{Nd})|(?<=\p{Nd})[/:](?=\p{Nd})|(?<![\p{L}\p{M}\p{N})\]])[-–‐‑](?=[\p{Sc}.]?\p{Nd}))`,
  ].join("|"),
  "gu"
);
const DASH = /[-‐‑–—−]/g;
const LINE_HYPHEN = /[-‐‑][^\S\n]*\n\s*/g;
const SOFT_HYPHEN = /\u00ad(?:[^\S\n]*\n\s*)?/g;
// "MW" is not "mW", so units after a number keep their capital letters.
const UNIT =
  /^(?:[pnµμmkKMGT]?(?:W|Wh|g|m|B|b|J|N|V|Hz|Pa|eV)|[mM][lL]|[KMmGgkTt])$/;
const ZEROS = [
  0x660, 0x6f0, 0x966, 0x9e6, 0xa66, 0xae6, 0xb66, 0xbe6, 0xc66, 0xce6, 0xd66,
  0xe50, 0xed0, 0x1040, 0x17e0, 0xff10,
];

/** 0 to 9 for the digits of every script. */
const digitsOf = (raw) =>
  raw.replace(/\p{Nd}/gu, (digit) => {
    const code = digit.codePointAt(0);
    const zero = ZEROS.find((z) => code >= z && code <= z + 9);
    return zero ? String(code - zero) : digit;
  });

/** 007 and 7, 1.50 and 1.5 are the same value. Kept as text, because long numbers would be rounded. */
function valueOf(whole, part = "") {
  const rest = part.replace(/0+$/, "");
  return `${whole.replace(/^0+(?=\d)/, "") || "0"}${rest && `.${rest}`}`;
}

/** "1.200" can be 1200 or 1.2, so a number has one or two values. The likelier one comes first. */
function numberValues(raw) {
  const spaced = raw.match(/^(\d{1,3}(?:[^\d.,]\d{3})+)(?:[.,](\d+))?$/);
  if (spaced) return [valueOf(spaced[1].replace(/\D/g, ""), spaced[2])];
  const [whole, part, more] = raw.split(/[.,]/);
  if (part === undefined) return [valueOf(whole)];
  if (more === undefined) {
    const decimal = valueOf(whole, part);
    return /^[1-9]\d{0,2}[.,]\d{3}$/.test(raw)
      ? [valueOf(whole + part), decimal]
      : [decimal];
  }
  const bare = raw.replace(/[.,]/g, "");
  if (/^[1-9]\d{0,2}([.,])\d{3}(?:\1\d{3})*$/.test(raw)) return [bare];
  if (/^\d{1,2}(?:,\d{2})+,\d{3}$/.test(raw)) return [bare]; // 12,34,567 in India
  // 1,234,567.89 and 1.234.567,89: the last separator is the decimal one.
  const last = raw.match(
    /^([1-9]\d{0,2}([.,])\d{3}(?:\2\d{3})*)(?!\2)[.,](\d+)$/
  );
  if (last) return [valueOf(last[1].replace(/\D/g, ""), last[3])];
  return [raw]; // a date or a version
}

/** One form for the ways to store the same letters. ² stays another sign than 2. */
const plainLetters = (raw) =>
  raw
    .replace(SOFT_HYPHEN, "")
    .replace(/[^\p{No}\p{Nl}]+/gu, (part) => part.normalize("NFKC"));

/**
 * @typedef {{ start: number, end: number, raw: string, key: string, form: string, sign: boolean, single: boolean, values: string[]|null, label: boolean }} Token
 *   `key` finds a word again, `form` also keeps its hyphens, where a line break stands for a hyphen that can be one or not.
 * @param {string} raw
 * @returns {Token[]}
 */
function tokenize(raw) {
  const tokens = [];
  const text = withoutLayout(raw);
  for (const match of text.matchAll(TOKEN)) {
    const { number, single, sign } = match.groups;
    const start = match.index;
    const token = {
      start,
      end: start + match[0].length,
      raw: match[0],
      sign: Boolean(sign),
      single: Boolean(single),
      values: null,
      label: false,
    };
    if (number) {
      token.raw = digitsOf(number);
      token.values = numberValues(token.raw);
      token.key = `#${token.values[0]}`;
      // The 4 in "GPT-4" is part of a name.
      token.label = /\p{L}-$/u.test(text.slice(Math.max(0, start - 2), start));
    } else if (sign) token.key = plainLetters(sign).replace(DASH, "-");
    else {
      const before = tokens.at(-1);
      const letters = plainLetters(match[0]);
      const isUnit =
        before?.values && start - before.end <= 1 && UNIT.test(letters);
      const word = isUnit
        ? letters.replace(/^K(?=.)/, "k")
        : letters.toLowerCase();
      token.form = word.replace(LINE_HYPHEN, "\n").replace(DASH, "-");
      token.key = token.form.replace(/[\n-]/g, "");
    }
    token.form ??= token.key;
    tokens.push(token);
  }
  return tokens;
}

/** How many words these are. Two signs of a script without spaces count as one word. */
const wordCount = (tokens) =>
  tokens.reduce((n, t) => n + (t.sign ? 0 : t.single ? 0.5 : 1), 0);

/** "docu-(line break)ment" can be "document" and "docu-ment". "re-sign" is not "resign". */
function sameForm(a, b) {
  if (a === b) return true;
  if (!a.includes("\n") && !b.includes("\n")) return false;
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else if (a[i] === "\n") {
      i++;
      if (b[j] === "-") j++;
    } else if (b[j] === "\n") {
      j++;
      if (a[i] === "-") i++;
    } else return false;
  }
  return true;
}

const spaced = (raw) => raw.replace(/[\u00a0\u202f\u2009]/g, " ");

/** Whether two words or numbers say the same. 1,250 and 1.250 can be two numbers, so they do not. */
function sameWord(a, b) {
  if (a.key !== b.key) return false;
  if (!a.values) return sameForm(a.form, b.form);
  if (spaced(a.raw) === spaced(b.raw)) return true;
  return !(a.values.length > 1 && b.values?.length > 1);
}

const lettersOnly = (raw) =>
  plainLetters(raw).replace(LINE_HYPHEN, "").replace(DASH, "");

/** Whether two words that say the same are also written the same. The first word may start with a capital letter. */
function sameWriting(a, b, isFirst) {
  if (a.values) return spaced(a.raw) === spaced(b.raw);
  const [x, y] = [lettersOnly(a.raw), lettersOnly(b.raw)];
  return x === y || (isFirst && x.slice(1) === y.slice(1));
}

const shouts = (tokens) => !tokens.some((t) => /\p{Ll}/u.test(t.raw));

/** The punctuation between two words, without spaces, Markdown and the kind of quotation mark. */
const between = (text, a, b) =>
  text
    .slice(a.end, b.start)
    .replace(/\ufeff/g, "\u200b") // "not able" without a space on the screen is not "not able"
    .replace(/[\s\u200e\u200f\u202a-\u202e\u2066-\u2069*_`#|\\~[\]]/g, "")
    .normalize("NFKC")
    .replace(/["“”„‟«»‹›‘’‚‛'′「」『』]+/g, "'")
    .replace(DASH, "-");

const asks = (text, at) =>
  /^[\s"'“”’»)\]」』*_]*[?？]/.test(text.slice(at, at + 8));
const MAGNITUDE =
  /^(?:hundred|thousand|million|billion|trillion|tausend|mio|mrd|milliarden?|millionen|m|bn|k)$/;

/** The comparable form of a title. Accents do not count here, because people leave them out in a list of sources. */
const keyOf = (text) =>
  tokenize(String(text ?? ""))
    .filter((t) => !t.sign)
    .map((t) =>
      t.values ? t.raw : t.key.normalize("NFD").replace(/\p{M}/gu, "")
    )
    .join("");

/** A piece of text in parts, so that a screen can mark the words that differ. */
function markedParts(text, words, differs) {
  const parts = [];
  const add = (piece, marked) => {
    if (!piece) return;
    if (parts.at(-1)?.differs === marked) parts.at(-1).text += piece;
    else parts.push({ text: piece, differs: marked });
  };
  words.forEach((word, i) => {
    if (i)
      add(
        text.slice(words[i - 1].end, word.start).replace(/\s+/g, " "),
        differs[i - 1] && differs[i]
      );
    add(
      text.slice(word.start, word.end).replace(/\u00ad\s*|[-‐‑]\s+/g, ""),
      differs[i]
    );
  });
  return parts;
}

const joinedKeys = (keys) => `\n${keys.join("\n")}\n`;

/**
 * A text to look for, cut into words once, because it is looked for in many sources.
 * @param {string|{ text: string, tokens: Token[] }} given
 */
function prepare(given) {
  if (typeof given !== "string") return given;
  const text = withoutLayout(given);
  return { text, tokens: tokenize(text) };
}

/** A source text, ready to be searched. */
class SearchableText {
  constructor(raw) {
    this.places = [];
    this.text = String(raw ?? "")
      .replace(PLACE, (match, page, second, at) => {
        this.places.push(
          page ? { at, page: Number(page) } : { at, second: Number(second) }
        );
        return blank(match);
      })
      .replace(PLACEHOLDER, blank);
    this.bare = withoutLayout(this.text);
    this.tokens = tokenize(this.bare);
    this.positions = new Map();
    this.values = new Set();
    // Every word stands between two marks, so a match starts and ends where a word does.
    this.starts = new Map();
    let length = 0;
    const keys = this.tokens.map((token, i) => {
      this.starts.set(length, i);
      length += token.key.length + 1;
      if (!this.positions.has(token.key)) this.positions.set(token.key, []);
      this.positions.get(token.key).push(i);
      for (const value of token.values ?? []) this.values.add(value);
      // "100 200" in a table can also be two numbers.
      if (token.values && /[^\d.,]/.test(token.raw))
        for (const part of token.raw.split(/[^\d.,]/))
          this.values.add(valueOf(part));
      return token.key;
    });
    this.joined = joinedKeys(keys);
  }

  get empty() {
    return this.tokens.length === 0;
  }

  /**
   * Every place that says the same as a text, word for word.
   * @returns {Generator<{ first: number, last: number, exact: boolean, cut: boolean, numbers: boolean, change: object }>}
   *   `exact` is false when only capital letters, punctuation or the writing of a number differ. `cut` is true when the
   *   source has a sign right before or after, eg: "5 degrees" where the source says "-5 degrees".
   */
  *matches(given) {
    const { text, tokens: wanted } = prepare(given);
    if (!wanted.some((t) => !t.sign)) return;
    for (const first of this.candidates(wanted)) {
      const found = this.tokens.slice(first, first + wanted.length);
      if (wanted.every((word, i) => sameWord(word, found[i])))
        yield this.describe(text, wanted, found, first);
    }
  }

  /** Where the same words stand. The rarest word says where to look; without a rare one the whole text is searched. */
  *candidates(wanted) {
    let rarest = null;
    for (let i = 0; i < wanted.length; i++) {
      const places = this.positions.get(wanted[i].key);
      if (!places) return;
      if (!rarest || places.length < rarest.places.length)
        rarest = { i, places };
    }
    if (rarest.places.length <= FEW) {
      for (const place of rarest.places) {
        const first = place - rarest.i;
        if (
          first >= 0 &&
          wanted.every((word, i) => word.key === this.tokens[first + i]?.key)
        )
          yield first;
      }
      return;
    }
    const pattern = joinedKeys(wanted.map((t) => t.key));
    let steps = 0;
    let at = this.joined.indexOf(pattern);
    while (at !== -1 && steps < MAX_STEPS) {
      steps += wanted.length;
      yield this.starts.get(at);
      at = this.joined.indexOf(pattern, at + 1);
    }
  }

  describe(text, wanted, found, first) {
    const last = first + wanted.length - 1;
    const anyCase = shouts(wanted) || shouts(found);
    const differs = wanted.map(
      (word, i) =>
        !sameWriting(word, found[i], i === 0) && !(anyCase && !word.values)
    );
    const samePunctuation =
      asks(text, wanted.at(-1).end) === asks(this.bare, found.at(-1).end) &&
      wanted.every(
        (word, i) =>
          !i ||
          between(text, wanted[i - 1], word) ===
            between(this.bare, found[i - 1], found[i])
      );
    const before = this.tokens[first - 1];
    const after = this.tokens[last + 1];
    const touches = (a, b) => a && b && !this.bare.slice(a.end, b.start).trim();
    const isFigure = (token) => Boolean(token.values) || token.sign;
    const cutBefore =
      isFigure(wanted[0]) && before?.sign && touches(before, found[0]);
    const cutAfter =
      isFigure(wanted.at(-1)) &&
      touches(found.at(-1), after) &&
      (after.sign || MAGNITUDE.test(after.key));
    const cut = Boolean(cutBefore || cutAfter);
    const shown = [
      ...(cutBefore ? [before] : []),
      ...found,
      ...(cutAfter ? [after] : []),
    ];
    return {
      first,
      last,
      cut,
      exact: !cut && samePunctuation && !differs.includes(true),
      numbers: wanted.some((word, i) => word.values && differs[i]),
      change: {
        report: markedParts(text, wanted, differs),
        source: markedParts(
          this.text,
          shown,
          shown.map((token) => differs[found.indexOf(token)] ?? true)
        ),
      },
    };
  }

  /** The best of those places: written the same, then written differently, then cut off. */
  find(text) {
    let best = null;
    for (const match of this.matches(text)) {
      if (match.exact) return match;
      if (!best || (best.cut && !match.cut)) best = match;
    }
    return best;
  }

  placeAt(position) {
    return this.places.findLast((place) => place.at <= position) ?? null;
  }

  /**
   * The passage that shares most with the sentence. Rare words count more. It never runs across a page.
   * `shared` is how many different words they have in common.
   */
  nearest(given, span = PASSAGE_WORDS) {
    const hits = [];
    const weight = new Map();
    const words = prepare(given).tokens.filter((t) => !t.sign);
    const known = [...new Set(words.map((t) => t.key))]
      .map((key) => ({ key, found: this.positions.get(key) }))
      .filter(({ found }) => found)
      .sort((a, b) => a.found.length - b.found.length);
    // The rarest words first. Words that are everywhere say nothing and would take long in a big source.
    for (const { key, found } of known) {
      if (hits.length && hits.length + found.length > MAX_HITS) break;
      weight.set(key, Math.log(1 + this.tokens.length / found.length));
      for (const i of found.slice(0, MAX_HITS)) hits.push({ i, key });
    }
    hits.sort((a, b) => a.i - b.i);
    const pages = hits.map((h) => this.placeAt(this.tokens[h.i].start));
    let best = null;
    // Two pointers: `inside` counts the words of the sentence between `from` and `to`.
    const inside = new Map();
    let score = 0;
    let from = 0;
    for (let to = 0; to < hits.length; to++) {
      const key = hits[to].key;
      const seen = inside.get(key) ?? 0;
      if (seen === 0) score += weight.get(key);
      inside.set(key, seen + 1);
      while (
        hits[to].i - hits[from].i >= span ||
        pages[from] !== pages[to] ||
        inside.get(hits[from].key) > 1
      ) {
        const left = inside.get(hits[from].key) - 1;
        inside.set(hits[from].key, left);
        if (left === 0) score -= weight.get(hits[from].key);
        from++;
      }
      if (!best || score > best.score + 1e-9)
        best = {
          score,
          first: hits[from].i,
          last: hits[to].i,
          shared: [...inside.values()].filter(Boolean).length,
        };
    }
    return best;
  }

  /**
   * The place that says nearly the same, word by word, and the words that differ. Null when there is none.
   * @param {number} most - the part of the words that may differ, eg: 0.4
   */
  similar(given, most) {
    const { text: wantedText, tokens: wanted } = prepare(given);
    const n = wanted.length;
    if (!n || n > MAX_COMPARED) return null;
    const keys = new Set(wanted.map((t) => t.key));
    let known = 0;
    for (const key of keys) if (this.positions.has(key)) known++;
    if (known / keys.size < 1 - most - 0.1) return null;
    const near = this.nearest(
      { tokens: wanted },
      Math.max(PASSAGE_WORDS, 2 * n)
    );
    if (!near) return null;

    const from = Math.max(0, near.first - n);
    const words = this.tokens.slice(from, near.last + n + 1);

    // The fewest changes that turn the wanted words into any run of words of the source.
    const width = words.length + 1;
    const cost = new Uint16Array((n + 1) * width);
    for (let i = 1; i <= n; i++) {
      cost[i * width] = i;
      for (let j = 1; j < width; j++) {
        const same = sameWord(wanted[i - 1], words[j - 1]) ? 0 : 1;
        cost[i * width + j] = Math.min(
          cost[(i - 1) * width + j - 1] + same,
          cost[(i - 1) * width + j] + 1,
          cost[i * width + j - 1] + 1
        );
      }
    }
    let end = 0;
    for (let j = 1; j < width; j++)
      if (cost[n * width + j] < cost[n * width + end]) end = j;
    const changes = cost[n * width + end];
    if (changes / n > most) return null;

    const inReport = Array(n).fill(false);
    const inSource = [];
    let i = n;
    let j = end;
    while (i > 0) {
      const here = cost[i * width + j];
      const same = j > 0 && sameWord(wanted[i - 1], words[j - 1]);
      if (j > 0 && here === cost[(i - 1) * width + j - 1] + (same ? 0 : 1)) {
        inReport[--i] = !same;
        inSource.unshift(!same);
        j--;
      } else if (here === cost[(i - 1) * width + j] + 1) inReport[--i] = true;
      else {
        inSource.unshift(true);
        j--;
      }
    }
    if (!inSource.length) return null;
    const found = words.slice(j, end);
    return {
      share: changes / n,
      first: from + j,
      last: from + end - 1,
      report: markedParts(wantedText, wanted, inReport),
      source: markedParts(this.text, found, inSource),
    };
  }

  /** What to show for a match: some words around it, and its page or second. */
  passage(match) {
    if (!match) return null;
    const place = this.placeAt(this.tokens[match.first].start);
    const nextPlace = this.places.find(
      (p) => p.at > this.tokens[match.last].start
    );
    const start = Math.max(
      place?.at ?? 0,
      this.tokens[Math.max(0, match.first - 8)].start
    );
    const end = Math.min(
      nextPlace?.at ?? Infinity,
      this.tokens[Math.min(this.tokens.length - 1, match.last + 12)].end
    );
    const shown = (from, until) =>
      this.text.slice(from, until).replace(/\s+/g, " ").trim().slice(0, 800);
    return {
      text: shown(start, end),
      // Only the words that match, for the reader to find and mark.
      words: shown(this.tokens[match.first].start, this.tokens[match.last].end),
      page: place?.page ?? null,
      second: place?.second ?? null,
    };
  }
}

module.exports = {
  SearchableText,
  prepare,
  tokenize,
  wordCount,
  keyOf,
  blank,
};
