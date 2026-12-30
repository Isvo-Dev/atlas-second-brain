/**
 * What the search looks for. "Which author charges a late fee?" asks about late fees. The first two words only say what the answer
 * should name, but they pull the search towards texts about authors, and the right passage stays under the limit. The model still
 * gets the whole question.
 */
const ASKS_FOR_SOURCE =
  /^\s*(?:which|what) (?:(?:of (?:the|these|my) )?(?:authors?|writers?|sources?|articles?|documents?|books?|texts?))\s+/i;

/** With fewer words there is too little left to search for. */
const FEWEST_WORDS = 3;

function searchText(question) {
  const text = String(question ?? "");
  const rest = text.replace(ASKS_FOR_SOURCE, "");
  return rest.trim().split(/\s+/).length < FEWEST_WORDS ? text : rest;
}

module.exports = { searchText };
