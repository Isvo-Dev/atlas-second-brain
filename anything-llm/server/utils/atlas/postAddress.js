// The same names as in the collector's postLink.js. A test keeps them the same.
const POST_SITES = [
  /^((www|mobile|m)\.)?(x|twitter)\.com$/,
  /^((www|m|[a-z]{2})\.)?linkedin\.com$/,
  /^((www|m)\.)?(instagram\.com|instagr\.am)$/,
];

/**
 * Whether "Post on X" may hand this address to the link reader. That one reads
 * X, and says for LinkedIn and Instagram why it does not read them.
 * @param {unknown} address
 */
function isPostAddress(address) {
  if (typeof address !== "string" || !URL.canParse(address)) return false;
  const { protocol, hostname } = new URL(address);
  return (
    /^https?:$/.test(protocol) && POST_SITES.some((site) => site.test(hostname))
  );
}

module.exports = { isPostAddress };
