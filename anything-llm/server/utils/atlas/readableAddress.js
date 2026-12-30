// The server and the collector each have a copy of this file. A test keeps them the same.

const VISIT_TAGS = /^(utm_|fbclid$|gclid$)/i;
const PAGE_ENDING = /\.(html?|xhtml|php|aspx?|jsp)$/i;

function decoded(part) {
  try {
    return decodeURIComponent(part);
  } catch {
    // A stray % is not an escape. The parts that are one stay unreadable.
    return part;
  }
}

/**
 * A title for a page that has none, made from its address.
 * @param {string} address
 * @returns {string} eg: "My first loaf (example.com)"
 */
function readableAddress(address) {
  const url = new URL(address);
  const parts = url.pathname
    .split("/")
    .map((part) => decoded(part).replace(PAGE_ENDING, ""))
    .map((part) => part.replace(/[-_+\s]+/g, " ").trim())
    .filter(Boolean);
  if (/^index$/i.test(parts.at(-1))) parts.pop();
  let name = parts.at(-1) || "Home page";
  // A number alone says nothing: "Recipes 12345".
  if (!/\p{L}/u.test(name) && parts.length > 1)
    name = `${parts.at(-2)} ${name}`;
  // Pages that differ only in their query stay distinguishable.
  const query = [...url.searchParams]
    .filter(([key, value]) => !VISIT_TAGS.test(key) && value.length <= 40)
    .map(([key, value]) => `, ${key} ${value}`.trimEnd())
    .join("");
  const host = url.hostname.replace(/^www\./, "");
  return `${name[0].toUpperCase()}${name.slice(1)}${query} (${host})`;
}

module.exports = { readableAddress };
