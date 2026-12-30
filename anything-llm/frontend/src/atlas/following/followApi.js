import { atlasFetch } from "../api";

const path = (slug, rest = "") =>
  `/atlas/workspaces/${encodeURIComponent(slug)}/following${rest}`;
const send = (address, method, body = {}) =>
  atlasFetch(address, { method, body: JSON.stringify(body) });

/** Following channels, podcasts and newsletters. */
const FollowApi = {
  list: () => atlasFetch("/atlas/following"),
  countNew: () => atlasFetch("/atlas/following/new"),
  /** Shows what is behind an address. Nothing is saved. */
  preview: (address) => send("/atlas/following/preview", "POST", { address }),
  start: (slug, choice) => send(path(slug), "POST", choice),
  change: (slug, id, changes) => send(path(slug, `/${id}`), "PUT", changes),
  stop: (slug, id) => send(path(slug, `/${id}`), "DELETE"),
  undoStop: (slug, id) => send(path(slug, `/${id}/undo`), "POST"),
  look: (slug, id) => send(path(slug, `/${id}/look`), "POST"),
  add: (slug, id, key) => send(path(slug, `/${id}/pieces/${key}`), "POST"),
  /** Without a key, all pieces of this follow. */
  seen: (slug, id, key) => send(path(slug, `/${id}/seen`), "POST", { key }),
};

export default FollowApi;

/** The number of new pieces has changed. */
export const FOLLOWING_CHANGED = "atlas:following-changed";
