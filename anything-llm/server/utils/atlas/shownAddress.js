// The server and the collector each have a copy of this file. A test keeps them the same.

const KEY_WORDS =
  /^x(amz|goog)|token|secret|passw|passcode|pwd|signature|credential|(api|access|auth|resource|private)key|rlkey|sessionid|sessid|jwt/;
const KEY_NAMES =
  "key sig auth sid pass pw pin otp session ticket hdnts hdnea".split(" ");

const lettersOf = (name) => name.toLowerCase().replace(/[^a-z]/g, "");

/** A parameter that opens a page for whoever holds it, eg: a signature or a login. */
const opensThePage = (name) =>
  KEY_WORDS.test(lettersOf(name)) || KEY_NAMES.includes(lettersOf(name));

function decoded(text) {
  try {
    return decodeURIComponent(text.replace(/\+/g, " "));
  } catch {
    return text;
  }
}

/** Empties the values of keys, also in an address or a list inside a value. */
function withoutKeys(part) {
  // A code is a login only together with the state of that login.
  const isLogin = /[?&#](session_)?state=/i.test(part);
  return part.replace(
    /([?&;#])([^=&;#]+)=([^&;#]*)/g,
    (all, before, name, value) => {
      const plain = decoded(name);
      if (opensThePage(plain) || (isLogin && lettersOf(plain) === "code"))
        return `${before}${name}=`;
      const inside = decoded(value);
      if (!inside.includes("=")) return all;
      const clean = withoutKeys(`&${inside}`).slice(1);
      return clean === inside
        ? all
        : `${before}${name}=${encodeURIComponent(clean)}`;
    }
  );
}

/**
 * An address that can be kept, shown and searched. Only the value of a key,
 * a signature or a login is taken out. Only the download itself may use the
 * address as it was typed.
 * @param {string} address
 * @returns {{address: string, keyRemoved: boolean}|null} null when it is no web address
 */
function shownAddress(address) {
  let url;
  try {
    url = new URL(String(address));
  } catch {
    return null;
  }
  if (!["http:", "https:"].includes(url.protocol)) return null;
  let keyRemoved = Boolean(url.username || url.password);
  url.username = url.password = "";
  const clean = (part, cleaned) => {
    if (cleaned === url[part]) return;
    url[part] = cleaned;
    keyRemoved = true;
  };
  clean(
    "pathname",
    url.pathname.replace(/;([^=;/]+)=[^;/]*/g, (all, name) =>
      opensThePage(name) ? "" : all
    )
  );
  clean("search", withoutKeys(url.search));
  clean("hash", withoutKeys(url.hash));
  // An empty key is from an address that was cleaned before it was kept.
  const emptied = [
    ...`${url.search}${url.hash}`.matchAll(/[?&;#]([^=&;#]+)=(?=[&;#]|$)/g),
  ];
  keyRemoved ||= emptied.some(
    ([, name]) =>
      opensThePage(decoded(name)) || lettersOf(decoded(name)) === "code"
  );
  return { address: url.href, keyRemoved };
}

/** For a record or a message. A link can be typed without https:// */
const cleanLink = (link) =>
  (shownAddress(link) ?? shownAddress(`https://${link}`))?.address ?? "a link";

module.exports = { shownAddress, cleanLink };
