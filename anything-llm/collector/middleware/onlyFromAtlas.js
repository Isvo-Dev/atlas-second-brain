/**
 * Refuses a request before its body, which can be up to 3 GB, is read.
 * The main server signs what it sends and is no web page, so it never sends an
 * Origin. Every page in a browser that sends a body does. Whether the signature
 * is right can only be checked with the whole body: see verifyIntegrity.js.
 */
function onlyFromAtlas(request, response, next) {
  const { headers } = request;
  const hasBody =
    "transfer-encoding" in headers || Number(headers["content-length"]) > 0;
  // In development the main server does not have to sign.
  const mustSign = hasBody && process.env.NODE_ENV !== "development";
  if (!("origin" in headers) && !(mustSign && !headers["x-integrity"]))
    return next();

  // Without this, Node reads the rest of the request and throws it away.
  response.setHeader("Connection", "close");
  response.status(400).json({ msg: "Failed integrity signature check." });
}

module.exports = { onlyFromAtlas };
