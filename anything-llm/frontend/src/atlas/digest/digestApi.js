import { API_BASE } from "@/utils/constants";
import { baseHeaders } from "@/utils/request";

const pathOf = (slug, rest) =>
  `${API_BASE}/atlas/workspaces/${encodeURIComponent(slug)}/${rest}`;

async function send(path, options = {}) {
  const response = await fetch(path, {
    cache: "no-cache",
    ...options,
    headers: {
      ...baseHeaders(),
      ...(options.body ? { "Content-Type": "application/json" } : {}),
    },
  });
  const data = await response.json().catch(() => null);
  if (!response.ok)
    throw Object.assign(
      new Error(data?.error || "Atlas did not answer. Try again."),
      { status: response.status }
    );
  return data;
}

const post = (path, body) =>
  send(path, { method: "POST", body: JSON.stringify(body) });

/** `source` names it by `docId`, `filename` or `docpath`. */
const DigestAPI = {
  get: (slug, source) =>
    send(
      pathOf(
        slug,
        `digest?${new URLSearchParams(
          Object.entries(source).filter(([, value]) => value)
        )}`
      )
    ),
  start: (slug, source, again = false) =>
    post(pathOf(slug, "digest"), { ...source, again }),
  stop: (slug, source) => post(pathOf(slug, "digest/stop"), source),
  list: (slug) => send(pathOf(slug, "digests")),
  addLink: (slug, url) => post(pathOf(slug, "digests/link"), { url }),
  removeLink: (slug, id) =>
    send(pathOf(slug, `digests/${encodeURIComponent(id)}`), {
      method: "DELETE",
    }),
};

export default DigestAPI;
