/**
 * Labels a feedback comment from its words: a bug, an idea or something about
 * the look. No network and no model. When the words do not tell, it is an idea.
 */
export const FEEDBACK_KINDS = [
  { id: "bug", label: "Bug" },
  { id: "idea", label: "Idea" },
  { id: "look", label: "Look" },
];

export function feedbackKindLabel(kind) {
  return FEEDBACK_KINDS.find(({ id }) => id === kind)?.label ?? "Idea";
}

// Words people say before they start, mostly when they dictate.
const FILLERS =
  /^(?:(?:um+|uh+|hm+|so|ok|okay|hey|hi|well|yeah|yes|and|also|please|just)\b\s*)+/;

// The comment starts by asking for something that is not there yet.
const ASKS_FOR_NEW =
  /^(?:add|allow|let|give|i wish|i want to|i would like to|id like to|why cant (?:i|we))\b/;
const ASKS =
  /^(?:make|show|hide|remove|move|put|change|rename|keep|use|sort|group|replace|turn|dont|maybe|perhaps|can (?:you|we|i|it)|could (?:you|we|i|it)|it would be|would be|it should|this should|i want|i would like|id like)\b/;
const MORE_ROOM =
  /^(?:add|give)\b.*\b(?:more|bit|little|some)\b.*\b(?:space|spacing|room|padding|margin|contrast|colou?r)\b/;

// It does something wrong, whatever else the comment is about.
const FAILS = [
  /\b(?:doesnt|didnt|dont|wont|isnt|arent|not|never|stopped|stops) (?:even |really |always )?work(?:s|ing)?\b/,
  /\b(?:nothing happens|nothing happened|crash(?:es|ed|ing)?|broken|broke|fr[eo]ezes?|frozen|gets? stuck|is stuck|hangs)\b/,
  /\b(?:doesnt|didnt|wont) (?!look|feel|need|have|match|fit|line|understand|know|expect|like|stand)\w+/,
  /\b(?:isnt|arent|not) (?:loading|saving|opening|closing|responding|showing|updating|playing|there)\b/,
  /\bdont (?:do anything|load|open|close|save|show up|respond|update)\b/,
  /\bcant (?!read|see|tell|we\b|i\b|you\b)\w+/,
  /(?<!\b(?:i|you|we|people) )\bcant read\b/,
  /\bkeeps? (?:loading|spinning|crashing|closing|jumping|freezing|resetting|disappearing|losing|failing)\b/,
  /\bstop(?:s|ped) \w+ing\b/,
  /\bnever (?:finishes|loads|opens|ends|stops|saves|appears|comes)\b/,
];

// Words that often mean a bug, unless the comment is about the look.
const SOUNDS_WRONG =
  /\b(?:bugs?|errors?|wrong|incorrect|fail(?:s|ed|ing)?|lost|gone|missing|disappear(?:s|ed)?|vanished|typos?|misspelled|takes forever|too slow|very slow)\b/;

const LOOK = [
  /\b(?:colou?rs?|fonts?|contrast|spacing|padding|margins?|white ?space|(?:mis)?aligned|alignment|overlap(?:s|ping)?|layout|rounded|shadows?)\b/,
  /\b(?:bigger|smaller|larger|wider|narrower|taller|darker|lighter|brighter|bolder|thinner|thicker)\b/,
  /\btoo (?:\w+ )?(?:big|small|large|tiny|wide|narrow|tall|dark|bright|light|pale|thin|thick|bold|close|far apart|crowded|cramped|busy)\b/,
  /\b(?:ugly|pretty|prettier|crowded|cluttered|cramped|messy|unreadable|illegible)\b/,
  /\b(?:cut off|off cent(?:er|re)|not cent(?:ered|red)|(?:too much|more|less|no|empty) space|hard to (?:read|see))\b/,
  /\b(?:i|you|we|people) cant (?:really )?read\b/,
  /\bcant see the (?:text|words?|letters)\b/,
  /\blooks? (?:\w+ )?(?:nice|nicer|good|better|bad|weird|strange|odd|off|old|cheap|wrong|different|outdated|empty|dull)\b/,
  /\bmove\b.*\b(?:up|down|left|right|top|bottom|higher|lower|closer|middle)\b/,
];

/** Lower case, without the apostrophes that dictation leaves out anyway. */
function plainWords(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/['’‘`]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\b(?:cannot|can not)\b/g, "cant")
    .replace(/\b(does|did|do|is|are) not\b/g, "$1nt")
    .replace(/\bwill not\b/g, "wont")
    .trim()
    .replace(FILLERS, "");
}

/** Returns "bug", "idea" or "look". */
export function feedbackKind(text) {
  const words = plainWords(text);
  const matches = (rules) => rules.some((rule) => rule.test(words));

  if (MORE_ROOM.test(words)) return "look";
  if (ASKS_FOR_NEW.test(words)) return "idea";

  const asks = ASKS.test(words);
  // "Show a message when the upload does not work" asks, it does not report.
  const onlyACase = asks && /\b(?:when|if|so that)\b/.test(words);
  if (!onlyACase && matches(FAILS)) return "bug";
  if (matches(LOOK)) return "look";
  if (/\bfix\b/.test(words)) return "bug";
  if (!asks && SOUNDS_WRONG.test(words)) return "bug";
  return "idea";
}
