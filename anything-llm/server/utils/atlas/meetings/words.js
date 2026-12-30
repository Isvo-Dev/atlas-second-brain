/** Small tools to compare words: whether a sentence of the model really stands on a line that was said. */
const COMMON = new Set(
  (
    "that this with from have will your they them then than what when where which about would could should there their were been into over just only also some " +
    "very more most much many does done here because after before again still each other these those being going want need make take today next week good yes well okay please thank thanks " +
    "meeting call somebody everybody anybody people thing things " +
    "the and for are was but not you all can has had her his our out who how why any new now one two may ask get let say see too use way did its per him she off own got put yet " +
    "der die das und ist ein eine wir ich mit auf von für zum zur den dem des sie nicht auch noch"
  ).split(" ")
);

/** The beginnings of the words that say something, and numbers of any length. */
const stems = (text) =>
  new Set(
    (
      String(text ?? "")
        .toLowerCase()
        .match(/\d+(?:[.,]\d+)*|\p{L}{3,}/gu) ?? []
    )
      .filter((word) => !COMMON.has(word))
      .map((word) => (/^\d/.test(word) ? word : word.slice(0, 5)))
  );

const NUMBER_WORDS =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty".split(
    " "
  );

/** Every number in a text, written the same way: "14,000" and "14000", "two" and "2". */
function numbersIn(text) {
  const lower = String(text ?? "").toLowerCase();
  const digits = (lower.match(/\d+(?:[.,]\d+)*/g) ?? []).map((number) =>
    // A point or a comma before three digits only groups them.
    number
      .replace(/[.,](?=\d{3}(?!\d))/g, "")
      .replace(",", ".")
      .replace(/^0+(?=\d)/, "")
  );
  const words = (lower.match(/\p{L}+/gu) ?? [])
    .map((word) => NUMBER_WORDS.indexOf(word))
    .filter((number) => number >= 0)
    .map(String);
  return { digits, all: new Set([...digits, ...words]) };
}

/** A score for every line: rare words that it shares with the query count more. */
function scoreLines(query, lines) {
  const wanted = query instanceof Set ? query : stems(query);
  const own = lines.map(stems);
  const weight = new Map();
  for (const word of wanted) {
    const count = own.filter((words) => words.has(word)).length;
    if (count) weight.set(word, Math.log(1 + lines.length / count));
  }
  return own.map((words) =>
    [...weight].reduce(
      (sum, [word, value]) => sum + (words.has(word) ? value : 0),
      0
    )
  );
}

const firstName = (name) => String(name ?? "").split(" ")[0];

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const says = (text, name) =>
  Boolean(name) &&
  new RegExp(`(?<![\\p{L}\\p{N}])${escape(name)}(?![\\p{L}\\p{N}])`, "u").test(
    text
  );

/** The people of a meeting that a text names, by full name or by a first name that only one of them has. */
function peopleIn(text, people) {
  return people.filter((person) => {
    if (says(text, person)) return true;
    const first = firstName(person);
    return (
      /^\p{Lu}/u.test(first) &&
      !/^(?:Speaker|Sprecher|Unknown)$/i.test(first) &&
      people.filter((other) => firstName(other) === first).length === 1 &&
      says(text, first)
    );
  });
}

/**
 * People that a question names. A first name that several of them have means all of these, and `shared` says so.
 * @returns {{who: string[], shared: string[]}}
 */
function askedPeople(text, people) {
  const full = people.filter((person) => says(text, person));
  const rest = full.reduce(
    (left, person) => left.replaceAll(person, " "),
    text
  );
  const parts = people.filter(
    (person) =>
      !full.includes(person) &&
      person
        .split(" ")
        .some((part) => /^\p{Lu}\p{L}/u.test(part) && says(rest, part))
  );
  const shared = [
    ...new Set(
      parts
        .flatMap((person) => person.split(" "))
        .filter(
          (part) =>
            says(rest, part) &&
            parts.filter((one) => one.split(" ").includes(part)).length > 1
        )
    ),
  ];
  return {
    who: people.filter((one) => [...full, ...parts].includes(one)),
    shared,
  };
}

module.exports = {
  askedPeople,
  firstName,
  numbersIn,
  peopleIn,
  scoreLines,
  stems,
};
