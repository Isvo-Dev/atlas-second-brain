/**
 * Questions that can follow an answer, made from the headings of the passages
 * it cites. No model is asked. No "@/" imports here, so node can test it.
 */

const MOST = 3;
// One suggestion is no choice.
const LEAST = 2;
const HEADING_LENGTH = 90;
const TITLE_LENGTH = 70;

const EMPTY_HEADINGS =
  /^(table of contents|(further|related) (reading|articles?|posts?|topics?)|(similar|related) topics|see also|(page|part|chapter|section|figure|table) [\divx]+|share this.*|about the authors?|read more.*|sign up.*|leave a (comment|reply))$/i;

// "2. ", "3.2 ", "01 ", and "01What" of a page that lost the space. Not "3D",
// "2026 in review" or "5 ways".
const NUMBERING =
  /^\s*(?:\d{1,2}(?:\.\d{1,2})*[.)]\s*(?=\D)|\d{1,2}(?:\.\d{1,2})+\s+|0\d\s*(?=\D)|\d{1,2}(?=\p{Lu}\p{Ll}))/u;

const SMALL_WORDS = new Set(
  "a an and are as at be but by can do does for from how i in is it its my not of on or our should so than that the their them then there these they this to was we were what when where which who why will with you your".split(
    " "
  )
);

const plain = (heading) =>
  heading
    .replace(/<[^>]*>/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*`]|(?<!\w)_|_(?!\w)/g, "")
    .replace(/\s+#+\s*$/, "")
    .replace(NUMBERING, "")
    .replace(/\s+/g, " ")
    .replace(/[\s:.]+$/, "")
    .trim();

const wordsOf = (text) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

// Without the small words, and "agents" is the same as "agent".
const keyWordsOf = (text) =>
  wordsOf(text)
    .filter((word) => !SMALL_WORDS.has(word))
    .map((word) => (word.length > 3 ? word.replace(/s$/, "") : word));

function saysSomething(heading) {
  const words = wordsOf(heading).filter((word) => /\p{L}/u.test(word));
  return (
    words.length >= 2 &&
    heading.length <= HEADING_LENGTH &&
    !EMPTY_HEADINGS.test(heading)
  );
}

/** The Markdown headings of a passage that mean something on their own. */
export function headingsOf(passage) {
  return String(passage ?? "")
    .replace(/<document_metadata>[\s\S]*?<\/document_metadata>/gi, "")
    .replace(/^(```|~~~)[\s\S]*?(^\1|$(?![\s\S]))/gm, "")
    .split("\n")
    .map((line) => line.match(/^ {0,3}#{1,6}\s+(.+)$/)?.[1])
    .filter(Boolean)
    .map(plain)
    .filter(saysSomething);
}

function shorten(title) {
  if (title.length <= TITLE_LENGTH) return title;
  const cut = title.slice(0, TITLE_LENGTH);
  return `${cut.slice(0, cut.lastIndexOf(" ") + 1 || TITLE_LENGTH).trimEnd()}…`;
}

// A file name or an address is no name a person would use in a question.
const isFileName = (title) =>
  (!/\s/.test(title) && /[._/\\]/.test(title)) ||
  /^[\w-]+(\.[\w-]+)*\.[a-z]{2,}\s/i.test(title);

function toQuestion(heading, title, isOnly) {
  const isQuestion = heading.endsWith("?");
  if (isOnly || isFileName(title))
    return isQuestion ? heading : `What about “${heading}”?`;
  return isQuestion
    ? `In “${shorten(title)}”: ${heading}`
    : `What does “${shorten(title)}” say about “${heading}”?`;
}

/**
 * How a chosen question gets into the box. A draft in it stays, but a question
 * that was chosen before and not changed makes room.
 * @param {string[]} offered - the questions to choose from
 */
export function placed(draft, question, offered) {
  const chosen = offered.find((text) => draft.endsWith(text));
  if (chosen)
    return {
      text: draft.slice(0, -chosen.length) + question,
      writeMode: "replace",
    };
  return {
    text: draft.trim() ? `\n\n${question}` : question,
    writeMode: "append",
  };
}

/**
 * Two or three questions, or none.
 * @param {{title: string, source: {chunks?: {text: string}[]}}[]} cited - the sources under the answer
 * @param {string} asked - the question that was just answered
 */
export function nextQuestions(cited, asked = "") {
  const askedWords = new Set(keyWordsOf(asked));
  const seen = new Set();
  const lists = cited.map(({ title, source }) => {
    seen.add(wordsOf(title).join(" "));
    return { title, passages: source?.chunks ?? [] };
  });

  const isNew = (heading) => {
    const key = wordsOf(heading).join(" ");
    const words = keyWordsOf(heading);
    const repeated = words.filter((word) => askedWords.has(word));
    if (seen.has(key) || repeated.length * 2 > words.length || !words.length)
      return false;
    seen.add(key);
    return true;
  };
  const perSource = lists.map(({ title, passages }) =>
    passages
      .flatMap(({ text }) => headingsOf(text))
      .filter(isNew)
      .map((heading) => toQuestion(heading, title, cited.length === 1))
  );

  const questions = [];
  const longest = Math.max(0, ...perSource.map((list) => list.length));
  for (let turn = 0; turn < longest; turn++)
    for (const list of perSource) if (list[turn]) questions.push(list[turn]);
  return questions.length < LEAST ? [] : questions.slice(0, MOST);
}
