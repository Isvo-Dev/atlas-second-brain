// Dates written by the web page and YouTube readers: ISO form, or "unknown".
// Older items hold the moment of import in the computer's own notation instead.
const SOURCE_DATE =
  /^(unknown|\d{4}(-\d{2}(-\d{2}(T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2}))?)?)?)$/;

/**
 * The date to store when a watched source has new content. A date that came from the source
 * itself stays. Only the older import-time stamps are renewed.
 * @param {string|undefined} published - the date stored now
 * @returns {string}
 */
function refreshedDate(published) {
  return SOURCE_DATE.test(published || "")
    ? published
    : new Date().toLocaleString();
}

module.exports = { refreshedDate };
