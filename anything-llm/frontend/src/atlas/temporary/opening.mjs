/**
 * The way of a question into a temporary chat, from the click on "Temporary chat" until that chat is on the page.
 *
 * start() in useTemporaryChat.js owns it, in this order: make the chat, move everything in the message box, open its page, tidy up.
 * Until its page is there, the message box the person clicked in sends nothing and uploads nothing. When the person opens another
 * page meanwhile, they stay there: the question then waits in the temporary chat, and TemporaryNotice.jsx says so.
 * What comes later still goes after the question: dictated words (lateWords.js).
 * Nothing is deleted in the ordinary chat: only its owner knows whether a file is still wanted there. copies.js says that it stays.
 *
 * @typedef {{uid: string, file: File}} BoxFile
 * @typedef {{source: object|null, quote: string|null, remove: () => void}} About - what the question is about
 * @typedef {{files: BoxFile[], about: About}} Parts - what stands in a message box beside its text
 */

/** The last click: its box, the chat of that box, and the temporary chat as soon as there is one. */
let move = null;
/** Temporary chats with a moved question whose page was not on the screen yet: {workspace, thread, files, about, copyIn}. */
let waiting = [];
/** The address that is still loading, because the person or Atlas opened it. */
let loading = null;
const movedFiles = new Set();
/** Files that this window put into an ordinary chat and no question was sent with: uid -> {chat, id}. */
const copies = new Map();
/** Where the words belong that were spoken into a box which is no longer on the page. */
const boxMovedTo = new WeakMap();
const chatMovedTo = new Map();
/** Chats that were only made to hold the files of a message that is not sent. */
const chatsForFiles = new Set();

let version = 0;
const listeners = new Set();
export function tell() {
  version += 1;
  listeners.forEach((listener) => listener());
}
/** For useSyncExternalStore: something about the way changed. */
export const subscribe = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const getVersion = () => version;

/**
 * @param {string} from - the key of the draft in this box: its thread, or its workspace without one
 * @param {() => Parts} getParts - asked for when the chat is there, not at the click
 */
export function startMove(box, from, getParts) {
  let settle;
  const settled = new Promise((resolve) => (settle = resolve));
  const path = window.location.pathname;
  move = {
    boxes: [box],
    box,
    from,
    path,
    parts: [getParts],
    thread: null,
    refused: false,
    done: false,
    settled,
    settle,
  };
  return move;
}

/** The person left the box they clicked in, and is back before the temporary chat is there. Then this box is the one that moves. */
export function comeBack(box, from, getParts) {
  if (!move || move.done || move.box.isConnected) return;
  if (move.from !== from) return;
  // Home shows the chat it made for a file under its own address. Opened from the list, it is still the same chat.
  const path = window.location.pathname;
  if (move.path !== path && !isMadeForFiles(from)) return;
  move.path = path;
  move.boxes.push(box);
  move.box = box;
  move.parts.push(getParts);
  tell();
}

/** Everything beside the text, also from a box that was left meanwhile. The newest box counts. */
export function partsOf({ parts }) {
  const all = parts.map((getParts) => getParts());
  const files = all.flatMap(({ files }) => files);
  return {
    files: [...new Map(files.map((file) => [file.uid, file])).values()],
    about: {
      source: all.findLast(({ about }) => about.source)?.about.source ?? null,
      quote: all.findLast(({ about }) => about.quote)?.about.quote ?? null,
      remove: () => all.forEach(({ about }) => about.remove()),
    },
  };
}

/** The temporary chat has the question now, or there is none. */
export function endMove(own, chat = null) {
  own.done = true;
  if (!chat && move === own) move = null;
  own.settle();
  tell();
}

export const setLoading = (path) => void (loading = path);

/** The person opened another page, or chose one that still loads. */
export const hasLeft = ({ box, path }) => !box.isConnected || !isOn(path);
const isOn = (path) => loading === null && window.location.pathname === path;
/** False as soon as another message box is on the page. */
export const isOpeningTemporary = () => Boolean(move?.box.isConnected);

/** Waits until it is clear where the files of the open message box belong. */
export const untilOpened = async () => {
  if (isOpeningTemporary()) await move.settled;
};

/** @param {string|null} moved.copyIn - the ordinary chat where a file of it stays */
export function moveTo(own, chat, { files, about, copyIn }) {
  own.thread = chat.thread;
  waiting = [...waiting, { ...chat, files: [], about, copyIn }];
  addFiles(own, files);
  own.boxes.forEach((box) => boxMovedTo.set(box, chat.thread));
  if (chatsForFiles.has(own.from)) chatMovedTo.set(own.from, chat.thread);
}

/** False when the temporary chat is already on the page, or there is none. */
function addFiles(own, files) {
  const chat = own?.thread && waitingIn(own.thread);
  if (!chat) return false;
  files.forEach(({ uid }) => movedFiles.add(uid));
  chat.files.push(...files.map(({ file }) => file));
  return true;
}

const waitingIn = (thread) => waiting.find((chat) => chat.thread === thread);
export const getWaiting = () => waiting;

/** What the question that waits for this page is about, with what was chosen while the page loaded. */
export function aboutIn(thread) {
  const chat = waitingIn(thread);
  if (!chat) return null;
  const late = move?.thread === thread && !move.left && partsOf(move).about;
  late?.remove?.();
  return {
    source: late?.source ?? chat.about.source,
    quote: late?.quote ?? chat.about.quote,
  };
}

/** The page of this chat is there. Gives the files that waited for it. */
export function arrive(thread) {
  const chat = waitingIn(thread);
  if (!chat) return [];
  waiting = waiting.filter((one) => one !== chat);
  tell();
  return chat.files;
}

/** Files that come from the page of the last click, just after it was replaced. */
export const moveLateFiles = (files) => addFiles(move, files);

export const isMoved = (uid) => movedFiles.has(uid);

/** The server gets this file, for the chat with this draft key. Counted from the start, so that no copy goes unsaid. */
export const addCopy = (uid, chat) => void copies.set(uid, { chat, id: null });
export function nameCopy(uid, id) {
  if (copies.has(uid)) copies.get(uid).id = id;
}
/** It is not in the chat any more, or never got there. */
export const forgetCopy = (uid) => void copies.delete(uid);
export const forgetCopyWithId = (id) => forgetCopies((copy) => copy.id === id);
/** @param {string} chat - the key of its draft */
export const hasCopy = (chat) =>
  [...copies.values()].some((copy) => copy.chat === chat);
function forgetCopies(isIt) {
  copies.forEach((copy, uid) => isIt(copy) && copies.delete(uid));
}

/** The message box is replaced by the one of a new chat, which was made for its files. */
export function openForFiles(box, thread) {
  chatsForFiles.add(thread);
  if (box) boxMovedTo.set(box, thread);
}
export const isMadeForFiles = (chat) => chatsForFiles.has(chat);
/** A question was sent in it, so it is a chat like any other, and its files belong to that question. */
export function markUsed(chat) {
  chatsForFiles.delete(chat);
  forgetCopies((copy) => copy.chat === chat);
}

/** The chat that everything in this box moved to, or null. */
export function movedFrom(box) {
  let thread = boxMovedTo.get(box) ?? null;
  while (chatMovedTo.has(thread)) thread = chatMovedTo.get(thread);
  return thread;
}

/** Someone still talks into the box, or their words are written down. Also for a box that has left the page. */
export const isDictating = ({ boxes }) =>
  boxes.some((box) =>
    box.closest("form")?.querySelector('[data-dictating="true"]')
  );

/**
 * Those of the files that do not go to a temporary chat. Waits when one is just being made for the page they are on.
 * @param {{from: string, isShown: () => boolean}} page - the key of its draft, and whether it is still on the screen
 */
export async function notMoved(files, { from, isShown }) {
  const own = move;
  const isTheirs = () =>
    own?.from === from && (own.box.isConnected || !isShown());
  if (isTheirs()) await own.settled;
  const left = files.filter(({ uid }) => !movedFiles.has(uid));
  return isTheirs() && addFiles(own, left) ? [] : left;
}

/** Something was to be sent too early. The message box says what to do. */
export function refuseEnter() {
  move.refused = true;
  tell();
}
export function forgetRefusal() {
  if (move) move.refused = false;
}
/** @param {string} chat - the key of the draft in the box that asks */
export function enterHint(chat) {
  if (!move?.refused) return null;
  if (chat === move.thread)
    return "This is the temporary chat. Press Enter to send.";
  if (chat === move.from && isOpeningTemporary())
    return "Opening the temporary chat. Then press Enter to send.";
  return null;
}
