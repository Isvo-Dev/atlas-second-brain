import { isGeneralChat, splitWorkspaces } from "./chatScope.mjs";

// What the sidebar lists, and in which order. Pure functions: no React and no
// browser, so they can be tested on their own.

export const CHAT_LIMIT = 8;

// The server gives a new chat this name until the first message renames it.
const UNNAMED_CHAT = "Thread";

export function chatName(name) {
  return !name || name === UNNAMED_CHAT ? "New chat" : name;
}

const madeAt = ({ createdAt }) => (createdAt ? Date.parse(createdAt) : 0);

function newestFirst(threads) {
  return [...threads].sort((a, b) => madeAt(b) - madeAt(a) || b.id - a.id);
}

/**
 * The chats of one list, newest first. The server leaves out temporary chats.
 * A workspace can also hold messages outside any thread. Pass a name for that
 * chat to list it: `mainChat` puts it first, `earlierChat` puts it last. Its
 * slug is null.
 */
export function chatRows(
  threads,
  { mainChat = null, earlierChat = null } = {}
) {
  const rows = newestFirst(threads);
  if (mainChat) rows.unshift({ slug: null, name: mainChat });
  if (earlierChat) rows.push({ slug: null, name: earlierChat });
  return rows;
}

/**
 * The rows to show before "Show all". The open chat always stays in view.
 * `openSlug` is null for the chat without a thread and undefined when no chat
 * of this list is open.
 */
export function limitChats(rows, openSlug) {
  if (rows.length <= CHAT_LIMIT) return { shown: rows, limited: false };
  const shown = rows.slice(0, CHAT_LIMIT);
  const open = rows.findIndex(({ slug }) => slug === openSlug);
  if (open >= CHAT_LIMIT) shown[CHAT_LIMIT - 1] = rows[open];
  return { shown, limited: true };
}

const daysBefore = (date, days) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate() - days);

/**
 * The rows under the day they were made, on the person's own clock. A week
 * starts on Monday. The main chat has no day and stands above them, in a group
 * without a title. Only groups that hold a chat are given.
 * @returns {{title: string|null, rows: object[]}[]}
 */
export function groupByDay(rows, now = new Date()) {
  const sinceMonday = (now.getDay() + 6) % 7;
  const starts = [
    ["Today", daysBefore(now, 0)],
    ["Yesterday", daysBefore(now, 1)],
    ["This week", daysBefore(now, sinceMonday)],
  ];
  const titleOf = (row, index) => {
    if (row.slug === null && index === 0) return null;
    const made = madeAt(row);
    return starts.find(([, start]) => made >= start)?.[0] ?? "Earlier";
  };

  const groups = new Map();
  rows.forEach((row, index) => {
    const title = titleOf(row, index);
    groups.set(title, [...(groups.get(title) ?? []), row]);
  });
  return [...groups].map(([title, rows]) => ({ title, rows }));
}

/**
 * The workspaces in the saved order of their ids. One that is not in it, for
 * example a new one, comes last.
 */
export function orderWorkspaces(workspaces, savedIds) {
  const order = Array.isArray(savedIds) ? savedIds : [];
  const place = ({ id }) => (order.includes(id) ? order.indexOf(id) : Infinity);
  return [...workspaces].sort((a, b) =>
    place(a) === place(b) ? 0 : place(a) - place(b)
  );
}

/** The list with one workspace moved by `step` places (-1 up, 1 down). */
export function moveWorkspace(workspaces, id, step) {
  const from = workspaces.findIndex((workspace) => workspace.id === id);
  const to = from + step;
  if (from < 0 || to < 0 || to >= workspaces.length) return workspaces;
  const moved = [...workspaces];
  moved.splice(to, 0, ...moved.splice(from, 1));
  return moved;
}

/** Search results without the holder of normal chats. */
export function searchLists({ workspaces = [], threads = [] }) {
  return {
    workspaces: splitWorkspaces(workspaces).workspaces,
    chats: threads.map(({ slug, name, workspace }) => ({
      slug,
      name: chatName(name),
      workspaceSlug: workspace.slug,
      hint: isGeneralChat(workspace) ? null : workspace.name,
    })),
  };
}
