const MAX = 1000;
/** @type {Map<string, object>} */
const results = new Map();

/** What the services said about each address. It is public, and gone after a restart. */
function rememberResults(found) {
  for (const result of found) {
    results.delete(result.url);
    results.set(result.url, result);
  }
  for (const url of results.keys()) {
    if (results.size <= MAX) break;
    results.delete(url);
  }
}

const knownResult = (url) => results.get(url) ?? null;

module.exports = { rememberResults, knownResult };
