const BUILT_IN = /^data:image\//i;
// The start of every tag, except a few that hold no attribute and only shape text.
const TAG = /<(?!\/?(b|br|em|i|kbd|mark|s|strong|sub|sup|u)\s*\/?>)/gi;
const asText = (html) => html.replace(TAG, "&lt;");

/**
 * Turns each picture from a website into a link, and shows HTML as text, so an
 * exported chat contacts nobody when it is made or opened. It does not
 * look for addresses in HTML: they can be written in too many ways. Built-in
 * pictures and code stay as they are.
 * @param {string} markdown
 * @returns {string}
 */
function withoutWebPictures(markdown) {
  const { marked } = require("marked");
  const change = (block) => {
    let result = block.raw;
    if (block.type === "code") return result;
    const replace = (raw, next) => (result = result.split(raw).join(next));
    marked.walkTokens([block], ({ type, raw, href, text }) => {
      if (type === "image" && !BUILT_IN.test(href)) {
        const name = text
          ? `Picture: ${text.replace(/[[\]]/g, "")}`
          : "Picture";
        replace(raw, `[${name}](${href})`);
      }
      if (type === "html") replace(raw, asText(raw));
    });
    return result;
  };
  const clean = marked.lexer(markdown).map(change).join("");

  // In a quote or a list, a part can be written differently than it was read. What is still left goes without mercy for its looks.
  let left = false;
  marked.walkTokens(marked.lexer(clean), ({ type, raw, href }) => {
    if (type === "image" && !BUILT_IN.test(href)) left = true;
    if (type === "html" && asText(raw) !== raw) left = true;
  });
  return left ? asText(clean).replace(/!\[/g, "[") : clean;
}

module.exports = { withoutWebPictures };
