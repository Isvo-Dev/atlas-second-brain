const { isIP } = require("node:net");

// Atlas often runs without a password, because it only listens on this
// computer. But every website that is open in a browser here can send requests
// to it as well. So a request from a page counts only when the page is Atlas.

/** Routes of the chat widget. It stands on other websites and has its own list of them. */
const WIDGET_ID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const WIDGET_ROUTES = {
  GET: new RegExp(`^/(embed/|api/embed/${WIDGET_ID}/[^/]+$)`),
  POST: new RegExp(
    `^/api/embed/${WIDGET_ID}/(stream-chat|[^/]+/chat-feedback/[^/]+)$`
  ),
  DELETE: new RegExp(`^/api/embed/${WIDGET_ID}/[^/]+$`),
};

/** Routes that ask for the key of the browser extension. Its key settings are not among them. */
const EXTENSION_ROUTES =
  /^\/api\/browser-extension\/(check|disconnect|workspaces|embed-content|upload-content|threads|stream-chat|agent-reply|agent-skills|slash-command-presets|generated-files|generated-images)(\/|$)/;
const EXTENSION_ORIGIN = /^(chrome|moz|safari-web)-extension:\/\//;

/** A picture that Atlas made. Its name is random, so another website cannot know it. */
const MADE_PICTURE =
  /^\/api\/image-generation\/generated-images\/img-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.png$/;

/**
 * A link on another website may open the pages of Atlas, but nothing below /api:
 * some of those addresses change something when they are only opened. The one
 * exception is where Microsoft sends the person back after the sign-in.
 */
const isOwnLink = (path) =>
  !/^\/api(\/|$)/i.test(path) ||
  path === "/api/agent-skills/outlook/auth-callback";

function toUrl(text) {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

/** More names for this Atlas, for example of a tunnel: ATLAS_OWN_ADDRESSES="atlas.example,laptop" */
const addedNames = () =>
  (process.env.ATLAS_OWN_ADDRESSES ?? "")
    .split(",")
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);

/**
 * A foreign website can give its own name the address of this computer. The
 * browser then takes it for the same page, but still sends the foreign name.
 * A number cannot be redirected in this way.
 */
function isOwnHost(host) {
  if (!host || /[/\\@?#\s]/.test(host)) return false;
  const name = toUrl(`http://${host}`)?.hostname.replace(/^\[|\]$/g, "");
  // These two mean every address of a computer, never one that somebody opens.
  if (!name || name === "0.0.0.0" || name === "::") return false;
  return name === "localhost" || !!isIP(name) || addedNames().includes(name);
}

function isOwnOrigin(origin, host) {
  const page = toUrl(origin);
  if (!page || !/^https?:$/.test(page.protocol)) return false;
  if (page.host === host.toLowerCase()) return true;
  if (addedNames().includes(page.hostname)) return true;
  // While the page is being developed, Vite serves it on its own port.
  return (
    process.env.NODE_ENV === "development" &&
    page.origin === "http://localhost:3000"
  );
}

function isAllowed({ method, headers, url }) {
  const { host, origin } = headers;
  const path = url.split("?")[0];
  // The browser asks first whether it may send the real request.
  const wanted =
    method === "OPTIONS"
      ? headers["access-control-request-method"] ?? method
      : method;
  if (Object.hasOwn(WIDGET_ROUTES, wanted) && WIDGET_ROUTES[wanted].test(path))
    return true;

  if (origin !== undefined)
    return (
      isOwnOrigin(origin, host) ||
      (EXTENSION_ORIGIN.test(origin) && EXTENSION_ROUTES.test(path))
    );
  // Pictures and links have no Origin, but the browser says where they are.
  // Programs, also those with a developer API key, send neither.
  if (!["cross-site", "same-site"].includes(headers["sec-fetch-site"]))
    return true;
  // The closed preview of a page that Atlas wrote has no address of its own, so
  // it looks like another website. It may show a picture, but its scripts cannot
  // read it: for that the browser has to send an Origin, which is refused above.
  if (
    method === "GET" &&
    headers["sec-fetch-mode"] === "no-cors" &&
    headers["sec-fetch-dest"] === "image" &&
    MADE_PICTURE.test(path)
  )
    return true;
  // A hidden frame also navigates, so only a page that the person sees counts.
  return (
    ["GET", "HEAD"].includes(method) &&
    headers["sec-fetch-mode"] === "navigate" &&
    headers["sec-fetch-dest"] === "document" &&
    isOwnLink(path)
  );
}

/** Refuses what another website sends, before anything of the request is read. */
function ownAddressOnly(request, response, next) {
  const known = isOwnHost(request.headers.host);
  if (known && isAllowed(request)) return next();
  response.statusCode = 403;
  response.setHeader("Content-Type", "application/json");
  response.end(
    JSON.stringify({
      error: known
        ? "Atlas takes no requests from other websites."
        : "Atlas does not know this address. If you opened Atlas under another name, add this name to ATLAS_OWN_ADDRESSES in server/.env, then start Atlas again.",
    })
  );
}

module.exports = { ownAddressOnly };
