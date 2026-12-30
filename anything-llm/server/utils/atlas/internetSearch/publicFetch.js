const fs = require("node:fs");
const { Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { setTimeout: pause } = require("node:timers/promises");
const http = require("node:http");
const https = require("node:https");
const dns = require("node:dns");
const { isIP } = require("node:net");
const {
  isPublicAddress,
  publicLookup,
  checkedUrl,
} = require("./publicAddress");

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const IDLE_MS = 20_000;
// arXiv asks programs for one request every three seconds.
const RETRY_MS = 3_000;

/**
 * Throws unless an address leads to the public internet now. It does not cover a later request by
 * another program, such as the link reader, which has a guard of its own.
 * To read a page yourself, use `publicFetch`.
 * @param {string|URL} address
 * @param {{lookup?: typeof dns.lookup}} [options]
 * @returns {Promise<URL>}
 */
async function assertPublicUrl(address, { lookup = dns.lookup } = {}) {
  const url = checkedUrl(address);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!isIP(host))
    await new Promise((resolve, reject) =>
      publicLookup(lookup)(host, { all: true }, (error) =>
        error ? reject(error) : resolve()
      )
    );
  return url;
}

/** Writes the body to a file, and stops when it gets too large. A connection that breaks off is an error. */
async function saveBody(
  response,
  { path, maxBytes, onProgress = () => {} },
  from
) {
  const rest = Number(response.headers["content-length"]) || null;
  const total = rest && rest + from;
  let size = from;
  const tooLarge = () =>
    Object.assign(new Error("The file is too large."), {
      code: "FILE_TOO_LARGE",
    });
  if (total > maxBytes) {
    response.destroy();
    throw tooLarge();
  }
  const count = new Transform({
    transform(part, _encoding, done) {
      size += part.length;
      if (size > maxBytes) return done(tooLarge());
      onProgress({ size, total });
      return done(null, part);
    },
  });
  const flags = from ? "a" : "w";
  await pipeline(response, count, fs.createWriteStream(path, { flags }));
}

/** What a broken download needs to go on where it stopped: a mark that says the file is still the same one. */
const markOf = ({ etag, "last-modified": changed }) =>
  etag && !etag.startsWith("W/") ? etag : changed;

/** Does the answer give the rest of the file, from exactly the byte that was asked for? */
const goesOn = ({ statusCode, headers }, from) =>
  statusCode === 206 &&
  headers["content-range"]?.startsWith(`bytes ${from}-`) === true;

/**
 * One request without following redirects. The name is checked while connecting, so the checked address is the one used.
 * With `file`, the body of a good answer goes to that file. With `onlyAddress`, no body is read.
 * With `resume`, only the bytes after `resume.from` are asked for. A site that gives the whole file again is fine too.
 */
function sendOnce(url, { signal, lookup, file, onlyAddress, resume }) {
  const { protocol } = url;
  // An agent for this request only: a shared one could reuse a connection that was never checked. It asks the site to keep the
  // connection open. Otherwise some sites cut it right after the last byte, and the end of a large file is lost on the way.
  const agent = new (protocol === "https:" ? https : http).Agent({
    keepAlive: true,
    maxSockets: 1,
  });
  return new Promise((resolve, reject) => {
    const request = (protocol === "https:" ? https : http).get(
      url,
      {
        signal,
        lookup: publicLookup(lookup),
        agent,
        headers: {
          "User-Agent": "Atlas",
          Accept: "*/*",
          ...(resume && {
            Range: `bytes=${resume.from}-`,
            "If-Range": resume.mark,
          }),
        },
      },
      (response) => {
        const { statusCode: status, headers } = response;
        if (onlyAddress) {
          resolve({ status, headers, body: Buffer.alloc(0) });
          return response.destroy();
        }
        if (file && status >= 200 && status < 300) {
          const from = goesOn(response, resume?.from) ? resume.from : 0;
          if (status === 206 && !from) {
            response.destroy();
            return reject(new Error("The site gave another part of the file."));
          }
          return saveBody(response, file, from).then(
            () => resolve({ status, headers, body: Buffer.alloc(0) }),
            (error) => reject(Object.assign(error, { mark: markOf(headers) }))
          );
        }
        const parts = [];
        let size = 0;
        response.on("data", (part) => {
          size += part.length;
          if (size > MAX_BYTES)
            return request.destroy(new Error("The answer is too large."));
          parts.push(part);
        });
        response.on("error", reject);
        response.on("end", () =>
          resolve({ status, headers, body: Buffer.concat(parts) })
        );
      }
    );
    request.setTimeout(IDLE_MS, () =>
      request.destroy(new Error("The service did not answer."))
    );
    request.on("error", reject);
  }).finally(() => agent.destroy());
}

const BROKE_OFF = ["ECONNRESET", "ERR_STREAM_PREMATURE_CLOSE", "EPIPE"];

/** Like `send`. A file whose connection breaks is asked for once more, from where it stopped when the site says it is the same file. */
async function sendTwice(send, url, options) {
  try {
    return await send(url, options);
  } catch (error) {
    const { file, signal } = options;
    if (!file || signal?.aborted || !BROKE_OFF.includes(error.code))
      throw error;
    const from = fs.statSync(file.path, { throwIfNoEntry: false })?.size;
    const resume = from && error.mark ? { from, mark: error.mark } : undefined;
    await pause(RETRY_MS, undefined, { signal });
    return await send(url, { ...options, resume });
  }
}

/**
 * Reads a public web address. Never connects to this computer or the local network, also not after a redirect.
 * @param {string|URL} address
 * @param {{signal?: AbortSignal, lookup?: typeof dns.lookup, send?: typeof sendOnce, maxRedirects?: number, onlyAddress?: boolean, file?: {path: string, maxBytes: number,
 *   onProgress?: (at: {size: number, total: number|null}) => void}}} [options] - file: where to write the body, for something large
 * @returns {Promise<{ok: boolean, status: number, url: string, text: () => Promise<string>}>}
 */
async function publicFetch(
  address,
  {
    signal,
    lookup = dns.lookup,
    send = sendOnce,
    maxRedirects = MAX_REDIRECTS,
    file,
    onlyAddress = false,
  } = {}
) {
  let url = checkedUrl(address);
  for (let i = 0; i <= maxRedirects; i++) {
    const { status, headers, body } = await sendTwice(send, url, {
      signal,
      lookup,
      file,
      onlyAddress,
    });
    if ([301, 302, 303, 307, 308].includes(status) && headers.location) {
      const next = URL.canParse(headers.location, url)
        ? new URL(headers.location, url)
        : headers.location;
      url = checkedUrl(next);
      continue;
    }
    return {
      ok: status >= 200 && status < 300,
      status,
      url: url.href,
      text: async () => body.toString("utf8"),
    };
  }
  throw new Error("Too many redirects.");
}

module.exports = { publicFetch, assertPublicUrl, isPublicAddress };
