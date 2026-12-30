/**
 * The second lock against content that contacts another computer. The first
 * one is frontend/src/utils/chat/purify.js. The browser itself refuses whatever
 * gets past that.
 *
 * Inline scripts stay allowed: a web page that Atlas wrote and the person starts
 * beside the chat takes over this policy, and would not run without them. blob:
 * is for the part of the microphone that runs beside the page.
 */
const RULES = {
  "default-src": "'self'",
  "script-src": "'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:",
  "style-src": "'self' 'unsafe-inline'",
  "img-src": "'self' data: blob:",
  "media-src": "'self' data: blob:",
  "font-src": "'self' data:",
  "connect-src": "'self' data: blob:",
  "worker-src": "'self' blob:",
  "frame-src": "'none'", // a page beside the chat is written into its frame, not loaded
  "object-src": "'self'",
  "base-uri": "'self'",
  "form-action": "'self'",
};
const write = (rules) =>
  Object.entries(rules)
    .map(([name, value]) => `${name} ${value}`)
    .join("; ");
const PAGE = write(RULES);

// The voice that runs in the browser (Piper) downloads its model and its parts
// from here. It never sends text there. This program has no page, so no answer
// can use its rule.
const VOICE_PLACES = [
  "https://huggingface.co",
  "https://*.huggingface.co",
  "https://*.hf.co",
  "https://cdnjs.cloudflare.com/ajax/libs/onnxruntime-web/",
  "https://cdn.jsdelivr.net/npm/@diffusionstudio/",
].join(" ");
const VOICE_PROGRAM = /^\/assets\/worker-[\w-]+\.js$/;
const VOICE = write({
  ...RULES,
  "connect-src": `${RULES["connect-src"]} ${VOICE_PLACES}`,
});

function ownContentOnly(request, response, next) {
  const policy = VOICE_PROGRAM.test(request.path) ? VOICE : PAGE;
  response.setHeader("Content-Security-Policy", policy);
  // Otherwise browsers look up the names in links before anybody clicks.
  response.setHeader("X-DNS-Prefetch-Control", "off");
  next();
}

/**
 * What a page may load from below /api: only pictures and files. Other
 * addresses there are commands, and some act as soon as they are opened. The
 * page has the same list in frontend/src/utils/ownAddress.mjs.
 */
const FILES = [
  /^\/api\/atlas\/originals\/[^/]+\/[^/]+$/,
  /^\/api\/agent-skills\/generated-files\/[^/]+$/,
  /^\/api\/image-generation\/generated-images\/[^/]+$/,
  /^\/api\/system\/logo$/,
  /^\/api\/docs(\/[\w.-]*)?$/, // the description of the access-key interface
];
const LINKS = [...FILES, /^\/api\/atlas\/backup\/download\/[^/]+$/];
const HIDDEN = /%(2f|5c|2e|00)/i;
const LOADED =
  /^(audio|embed|font|frame|iframe|image|manifest|object|script|style|track|video|xslt)$/;

/**
 * Refuses commands that come from a picture, a style, a link and the like. The
 * page's own requests ("empty") and programs, which send no such header, pass.
 */
function fileRoutesOnly(request, response, next) {
  const path = request.url.split("?")[0];
  if (!/^\/+api(\/|$)/i.test(path)) return next();
  const kind = request.headers["sec-fetch-dest"];
  const link =
    kind === "document" && request.headers["sec-fetch-site"] === "same-origin";
  if (!link && !LOADED.test(kind ?? "")) return next();
  const places = link ? LINKS : FILES;
  if (!HIDDEN.test(path) && places.some((place) => place.test(path)))
    return next();
  response.statusCode = 403;
  response.setHeader("Content-Type", "application/json");
  response.end(
    JSON.stringify({ error: "This address of Atlas is not a file." })
  );
}

/** For a stored web page or drawing that is opened by itself: nothing in it runs. */
function lockStoredPage(response, type) {
  if (!/html|xml|svg/i.test(type ?? "")) return;
  response.setHeader("Content-Security-Policy", `${PAGE}; sandbox`);
}

module.exports = { fileRoutesOnly, lockStoredPage, ownContentOnly };
