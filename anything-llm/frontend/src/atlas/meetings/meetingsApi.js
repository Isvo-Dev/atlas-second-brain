import { atlasFetch } from "../api";

const path = (slug, rest = "") =>
  `/atlas/workspaces/${encodeURIComponent(slug)}/meetings${rest}`;
const send = (method, body) => ({ method, body: JSON.stringify(body) });

const MeetingsAPI = {
  list: (slug) => atlasFetch(path(slug)),
  open: (slug, id) => atlasFetch(path(slug, `/${id}`)),
  connections: (slug) => atlasFetch(path(slug, "/connections")),
  addText: (slug, given) => atlasFetch(path(slug), send("POST", given)),
  addFile(slug, file) {
    const body = new FormData();
    body.append("file", file);
    return atlasFetch(path(slug), { method: "POST", body });
  },
  correct: (slug, id, changes) =>
    atlasFetch(path(slug, `/${id}`), send("PUT", changes)),
  remove: (slug, id) => atlasFetch(path(slug, `/${id}`), { method: "DELETE" }),
  readAgain: (slug, id) =>
    atlasFetch(path(slug, `/${id}/read`), { method: "POST" }),
  ask: (slug, question, ids) =>
    atlasFetch(path(slug, "/ask"), send("POST", { question, ids })),
};

export default MeetingsAPI;
