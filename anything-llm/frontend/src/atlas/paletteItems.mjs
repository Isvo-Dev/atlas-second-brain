// Matching and grouping for the Ctrl+K palette.
// No "@/" imports here, so node can test it directly.
import { isGeneralChat, splitWorkspaces } from "./chatScope.mjs";
import { filterSources, sourceType } from "./visuals/libraryView.mjs";

export const SOURCE_LIMIT = 8;
export const START_LIMIT = 8;
const PLACE_LIMIT = 5;
const PLACES_KEY = "atlas.recent-places.v1";
const VIEW_LABELS = {
  chat: "Chat",
  shelf: "Shelf",
  graph3d: "Map",
  meetings: "Meetings",
};

const isPlace = (place) =>
  Boolean(place?.slug) &&
  typeof place.slug === "string" &&
  Object.hasOwn(VIEW_LABELS, place.view);

const samePlace = (a, b) => a?.slug === b?.slug && a?.view === b?.view;

// `storage` is a function because reading window.localStorage can throw.
export function loadRecentPlaces(storage) {
  try {
    const saved = JSON.parse(storage().getItem(PLACES_KEY));
    return Array.isArray(saved)
      ? saved.filter(isPlace).slice(0, PLACE_LIMIT)
      : [];
  } catch {
    return [];
  }
}

// A place is a workspace and its view. A chat's own name is never kept, so a
// temporary chat cannot come back here.
export function rememberPlace(storage, { slug, view }) {
  const place = { slug, view };
  if (!isPlace(place) || isGeneralChat(place)) return;
  const others = loadRecentPlaces(storage).filter((p) => !samePlace(p, place));
  try {
    storage().setItem(
      PLACES_KEY,
      JSON.stringify([place, ...others].slice(0, PLACE_LIMIT))
    );
  } catch {
    // Storage is off, so the list only shows workspaces.
  }
}

// What the palette lists before anything is typed.
export function startItems({ places, workspaces, here = null }) {
  const shown = splitWorkspaces(workspaces).workspaces;
  const nameOf = new Map(shown.map((ws) => [ws.slug, ws.name]));
  const recent = places.filter(
    (place) => nameOf.has(place.slug) && !samePlace(place, here)
  );
  const listed = new Set(
    recent.filter(({ view }) => view === "chat").map(({ slug }) => slug)
  );
  return [
    ...recent.map(({ slug, view }) => ({
      id: `place-${view}-${slug}`,
      group: "Recent",
      label: `${VIEW_LABELS[view]} in ${nameOf.get(slug)}`,
      slug,
      view,
    })),
    ...shown
      .filter(({ slug }) => !listed.has(slug))
      .map(({ slug, name }) => ({
        id: `ws-${slug}`,
        group: "Workspaces",
        label: name,
        slug,
        view: "chat",
      })),
  ].slice(0, START_LIMIT);
}

// Reads the open workspace only. Every other entry in the map stays untouched.
export function findSources(
  docsMetaBySlug,
  slug,
  query,
  titleOf = (doc) => doc.title
) {
  const documents = slug && query.trim() && docsMetaBySlug?.[slug]?.documents;
  if (!Array.isArray(documents)) return { items: [], total: 0 };
  const matches = filterSources(documents, { query, titleOf });
  return {
    total: matches.length,
    items: matches.slice(0, SOURCE_LIMIT).map((doc) => {
      const filename = doc.filename || doc.originalFilename;
      return {
        id: `source-${filename}`,
        label: titleOf(doc) || filename,
        hint: sourceType(doc.docType).label,
        slug,
        filename,
        ...(doc.docId && { docId: doc.docId }),
      };
    }),
  };
}

export function filterActions(actions, query) {
  const q = query.trim().toLowerCase();
  if (!q) return actions;
  return actions.filter(({ label, group, hint = "" }) =>
    `${label} ${group} ${hint}`.toLowerCase().includes(q)
  );
}

export function groupItems(items) {
  const groups = new Map();
  for (const item of items) {
    if (!groups.has(item.group)) groups.set(item.group, []);
    groups.get(item.group).push(item);
  }
  return [...groups].map(([heading, grouped]) => ({ heading, items: grouped }));
}

// An id that is no longer listed counts as the first line.
export function nextId(items, id, step) {
  if (items.length === 0) return null;
  const at = Math.max(
    items.findIndex((item) => item.id === id),
    0
  );
  return items[(at + step + items.length) % items.length].id;
}
