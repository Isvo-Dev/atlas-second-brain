const dns = require("node:dns");
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const { once } = require("node:events");
const { Readable, pipeline } = require("node:stream");
const zlib = require("node:zlib");
const RuntimeSettings = require("../runtimeSettings");
const {
  isPublicAddress,
  publicLookup,
  checkedUrl,
  blocked,
} = require("../publicAddress");

/**
 * The link reader opens the public internet only, never this computer or the
 * local network, wherever a page leads it. Every name is checked while
 * connecting, so a name that changes its address later gains nothing.
 * COLLECTOR_ALLOW_ANY_IP="true" switches this off for a whole installation.
 */
const NOT_PUBLIC =
  "This page leads to this computer or the local network, so Atlas did not open it.";
const MAX_REDIRECTS = 10;
const IDLE_MS = 60_000;
/** The browser asks for a place at once. Anything slower is something else. */
const ASK_MS = 10_000;

const anyAddressAllowed = () => new RuntimeSettings().get("allowAnyIp");
const bare = (host) => host.replace(/^\[|\]$/g, "");

/** One request, without following a redirect. */
function sendOnce(url, { method, headers, signal, lookup }) {
  const web = url.protocol === "https:" ? https : http;
  // An agent for this request only: a shared one could reuse a connection that was never checked. It asks the site to keep
  // the connection open, because some sites otherwise cut it before the end of a large file has arrived.
  const agent = new web.Agent({ keepAlive: true, maxSockets: 1 });
  return new Promise((resolve, reject) => {
    const request = web.request(
      url,
      {
        method,
        headers: { Accept: "*/*", ...headers, "Accept-Encoding": "identity" },
        signal,
        lookup: publicLookup(lookup),
        agent,
      },
      resolve
    );
    request.on("close", () => agent.destroy());
    request.setTimeout(IDLE_MS, () =>
      request.destroy(new Error("The site did not answer."))
    );
    // Like `fetch`, a visit that was stopped fails with the reason for that.
    request.on("error", (error) =>
      reject(signal?.aborted ? signal.reason : error)
    );
    request.end();
  });
}

// Like browsers, these take a packed answer that is empty or ends too early as it is.
const { Z_SYNC_FLUSH, BROTLI_OPERATION_FLUSH } = zlib.constants;
const UNPACK = {
  gzip: () => zlib.createGunzip({ finishFlush: Z_SYNC_FLUSH }),
  deflate: () => zlib.createInflate({ finishFlush: Z_SYNC_FLUSH }),
  br: () =>
    zlib.createBrotliDecompress({ finishFlush: BROTLI_OPERATION_FLUSH }),
};

/** The answer of a site in the form that `fetch` gives. */
function asResponse(url, method, answer, signal) {
  const { statusCode: status, statusMessage: statusText, headers } = answer;
  const kept = Object.entries(headers).flatMap(([name, value]) =>
    [value].flat().map((one) => [name, one])
  );
  const empty = method === "HEAD" || [204, 205, 304].includes(status);
  if (empty) answer.resume();
  // Some sites pack the answer although they were asked not to.
  // An answer without a body can still say that it is packed.
  const unpack = empty ? null : UNPACK[headers["content-encoding"]];
  const body = unpack ? pipeline(answer, unpack(), () => {}) : answer;
  signal?.addEventListener("abort", () => body.destroy(signal.reason), {
    once: true,
  });
  const response = new Response(empty ? null : Readable.toWeb(body), {
    status,
    statusText,
    headers: kept,
  });
  Object.defineProperty(response, "url", { value: url.href });
  return response;
}

/**
 * Like `fetch`, for GET and HEAD on the public internet only.
 * @param {string} address
 * @param {{method?: "GET"|"HEAD", headers?: Object, signal?: AbortSignal, lookup?: typeof dns.lookup}} [options]
 * @returns {Promise<Response>}
 */
async function visitFetch(
  address,
  { method = "GET", headers = {}, signal, lookup = dns.lookup } = {}
) {
  if (anyAddressAllowed()) return fetch(address, { method, headers, signal });
  let url = checkedUrl(address);
  let sent = headers;
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    const answer = await sendOnce(url, {
      method,
      headers: sent,
      signal,
      lookup,
    });
    const { location } = answer.headers;
    if (![301, 302, 303, 307, 308].includes(answer.statusCode) || !location)
      return asResponse(url, method, answer, signal);
    answer.destroy();
    const next = checkedUrl(
      URL.canParse(location, url) ? new URL(location, url) : location
    );
    // A login is for the site it was given for.
    if (next.origin !== url.origin)
      sent = Object.fromEntries(
        Object.entries(sent).filter(
          ([name]) => !/^(authorization|cookie)$/i.test(name)
        )
      );
    url = next;
  }
  throw new Error("Too many redirects.");
}

/**
 * Gives the next `size` bytes, however the browser cuts them up. It waits only
 * for new bytes: asking again for bytes that are not there keeps Node busy.
 */
function bytesOf(socket, signal) {
  let held = Buffer.alloc(0);
  return async (size) => {
    while (held.length < size) {
      const part = socket.read();
      if (part) held = Buffer.concat([held, part]);
      else if (socket.readableEnded || socket.destroyed)
        throw new Error("The browser closed the connection.");
      else await once(socket, "readable", { signal });
    }
    const taken = held.subarray(0, size);
    held = held.subarray(size);
    return taken;
  };
}

/** The place the browser asks for, by the SOCKS5 protocol (RFC 1928). */
async function wantedPlace(socket) {
  const take = bytesOf(socket, AbortSignal.timeout(ASK_MS));
  const [version, methods] = await take(2);
  if (version !== 5) throw new Error("This is not the browser.");
  await take(methods);
  socket.write(Buffer.from([5, 0]));
  const [, command, , kind] = await take(4);
  let host;
  if (kind === 3) host = (await take((await take(1))[0])).toString();
  else if (kind === 1) host = [...(await take(4))].join(".");
  else host = (await take(16)).toString("hex").match(/.{4}/g).join(":");
  const port = (await take(2)).readUInt16BE();
  if (command !== 1) throw new Error("Only connections are supported.");
  return { host: bare(host), port };
}

const answerWith = (code) => Buffer.from([5, code, 0, 1, 0, 0, 0, 0, 0, 0]);

/**
 * The only way out for the browser during one visit: a proxy that connects to
 * public addresses. Pages, redirects, scripts, pictures and web sockets all
 * pass here. Returns null when any address is allowed.
 * @param {{lookup?: typeof dns.lookup}} [options]
 * @returns {Promise<{browserArgs: string[], refused: (address: string) => boolean, close: () => void} | null>}
 */
async function guardVisit({ lookup = dns.lookup } = {}) {
  if (anyAddressAllowed()) return null;
  const refusedHosts = new Set();
  const sockets = new Set();

  async function connect(socket) {
    const { host, port } = await wantedPlace(socket);
    let out;
    try {
      // An address without a name is not looked up, so it is judged here.
      if (net.isIP(host) && !isPublicAddress(host)) throw blocked(NOT_PUBLIC);
      out = net.connect({ host, port, lookup: publicLookup(lookup) });
      keep(out);
      await once(out, "connect");
    } catch (error) {
      if (error.code === "ADDRESS_BLOCKED") refusedHosts.add(host);
      return socket.end(answerWith(5));
    }
    socket.write(answerWith(0));
    pipeline(socket, out, socket, () => {});
  }
  function keep(socket) {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
  }

  const server = net.createServer((socket) => {
    keep(socket);
    connect(socket).catch(() => socket.destroy());
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  return {
    browserArgs: [
      `--proxy-server=socks5://127.0.0.1:${server.address().port}`,
      // Without this, the browser opens addresses of this computer directly.
      "--proxy-bypass-list=<-loopback>",
      // Video calls would go around the proxy.
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
      "--webrtc-ip-handling-policy=disable_non_proxied_udp",
    ],
    refused: (address) =>
      URL.canParse(address) &&
      refusedHosts.has(bare(new URL(address).hostname)),
    close() {
      server.close();
      for (const socket of sockets) socket.destroy();
    },
  };
}

module.exports = { visitFetch, guardVisit, NOT_PUBLIC };
