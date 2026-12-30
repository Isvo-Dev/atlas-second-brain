// Says whether the document reader found text a person could read. The reader's
// own page markers and notices ("OCR required") are not text of the file.

const PAGE_MARKER = /<!--\s*page:\s*\d+\s*-->/i;
const NOT_TEXT =
  /<!--[\s\S]*?-->|!\[[^\]\n]*\]\([^)\n]*\)|\*\((?:no extractable text layer; OCR required|empty page)\)\*/gi;

const NO_READER =
  "the document reader is not installed, so Atlas could not read it";
const READER_FAILED = "the document reader could not open it";

const hasText = (text) => /[\p{L}\p{N}]/u.test(text.replace(NOT_TEXT, " "));

/** The reader's result starts with a block of fields between two "---" lines. */
function splitFields(markdown) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[^\S\n]*(?:\n|$)/.exec(markdown);
  return match
    ? { fields: match[1], body: markdown.slice(match[0].length) }
    : { fields: "", body: markdown };
}

/** What a failed reader says about itself, in plain words. */
function readerProblem(message = "") {
  if (/ failed \(/.test(message)) return READER_FAILED;
  if (/not installed/.test(message)) return NO_READER;
  return null;
}

/**
 * @param {string} markdown - the reader's result, with its fields
 * @returns {{readable: boolean, notice: string|null, label: string|null, readerProblem: string|null}}
 *   `notice` is for the place where the file was added, `label` for the Shelf.
 */
function checkReading(markdown = "") {
  const { fields, body } = splitFields(String(markdown || ""));
  const parts = body.split(PAGE_MARKER);
  // Text before the first marker belongs to no page.
  const pages = parts.length > 1 ? parts.slice(1) : parts;
  const blank = pages.filter((page) => !hasText(page)).length;
  const readable = parts.some(hasText);
  if (readable && !blank)
    return { readable, notice: null, label: null, readerProblem: null };

  // The reason only counts when the simple PDF fallback did the reading.
  const problem = /^parser_used: "?stdlib-pdf-fallback/m.test(fields)
    ? readerProblem(/^fallback_reason: .*$/m.exec(fields)?.[0])
    : null;
  if (!readable)
    return {
      readable,
      notice: `saved, but ${problem || "Atlas found no readable text in it"}`,
      label: problem ? "Not read" : "No readable text",
      readerProblem: problem,
    };
  return {
    readable,
    notice: `${blank} of ${pages.length} pages ${blank === 1 ? "has" : "have"} no readable text${
      problem === NO_READER
        ? ", because the document reader is not installed"
        : ""
    }`,
    label: `${blank} of ${pages.length} pages without text`,
    readerProblem: problem,
  };
}

module.exports = { checkReading, readerProblem };
