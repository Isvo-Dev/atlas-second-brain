// The places of Atlas that only give a picture or a file. Everything else below /api can do something, some of it already when it is opened. The server has the same list in utils/middleware/ownContentOnly.js.
const FILES = [
  /^\/api\/atlas\/originals\/[^/]+\/[^/]+$/,
  /^\/api\/agent-skills\/generated-files\/[^/]+$/,
  /^\/api\/image-generation\/generated-images\/[^/]+$/,
  /^\/api\/system\/logo$/,
  /^\/(assets\/|fonts\/)?[\w-][\w.-]*\.(png|jpe?g|gif|webp|svg|ico|webm|woff2?|ttf)$/,
];
// An encoded slash, backslash or dot can lead somewhere else than it seems.
const HIDDEN = /%(2f|5c|2e|00)/i;

function parse(address) {
  try {
    return new URL(String(address ?? "").trim(), window.location.href);
  } catch {
    return null;
  }
}

/** True for a picture or file that Atlas itself gives. Showing it contacts no other computer and changes nothing. */
export function isOwnAddress(address) {
  if (/^\s*(data:image\/|blob:)/i.test(address)) return true;
  // Without its two slashes, it means Atlas here, but another computer in a saved file.
  if (/^\s*https?:(?!\/\/)/i.test(String(address).replace(/[\t\n\r]/g, "")))
    return false;
  const url = parse(address);
  return (
    url?.origin === window.location.origin &&
    !HIDDEN.test(url.pathname) &&
    FILES.some((place) => place.test(url.pathname))
  );
}

/** True for http and https addresses that are not on this Atlas. */
export function isOutside(address) {
  const url = parse(address);
  return (
    /^https?:$/.test(url?.protocol) && url.origin !== window.location.origin
  );
}

/** True for a link that would open a command of Atlas instead of a page. */
export function isOwnCommand(address) {
  const url = parse(address);
  return (
    url?.origin === window.location.origin &&
    /^\/+api(\/|$)/i.test(url.pathname) &&
    !isOwnAddress(address)
  );
}
