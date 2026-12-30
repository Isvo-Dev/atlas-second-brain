// A first question waits here while its new chat opens. Only the chat it was asked for may take it: a person can open another
// chat, in another workspace, before that. `storage` is a function because reading it can throw when blocked.

import { onlySource } from "./askedSource.mjs";

const PENDING_MESSAGES = "anythingllm_pending_home_message";

/** After this a person no longer expects it to be sent by itself. */
const MAX_AGE_MS = 5 * 60_000;

// An entry without a destination, as older versions saved it, is left out and so never sent.
function readAll(storage) {
  try {
    const all = JSON.parse(storage().getItem(PENDING_MESSAGES));
    return Array.isArray(all) ? all.filter((one) => one?.workspace) : [];
  } catch {
    return [];
  }
}

function writeAll(storage, all) {
  if (all.length) storage().setItem(PENDING_MESSAGES, JSON.stringify(all));
  else storage().removeItem(PENDING_MESSAGES);
}

const belongsTo =
  ({ workspace, thread }) =>
  (one) =>
    one.workspace === workspace && one.thread === (thread ?? null);

// The pictures of waiting questions. Not in the storage: it takes about 5 MB, which one photo can fill, and it would keep them.
const picturesOf = new Map();
const isPicture = ({ contentString }) => Boolean(contentString);
const keyOf = ({ workspace, thread }) => `${workspace}/${thread ?? ""}`;

const isFresh = ({ at }, now) => now - at >= 0 && now - at < MAX_AGE_MS;

/**
 * @param {{workspace: string, thread?: string|null}} chat - the slugs of the chat that has to send it
 * @param {{message: string, attachments?: object[]}} question
 */
export function savePendingMessage(storage, chat, question, now = Date.now()) {
  // What is no longer sent by itself comes back as text with its attached source, so its pictures need no room.
  const others = readAll(storage)
    .filter((one) => !belongsTo(chat)(one))
    .map((one) =>
      isFresh(one, now)
        ? one
        : { ...one, attachments: onlySource(one.attachments) }
    );
  const { message, attachments = [] } = question;
  const one = {
    workspace: chat.workspace,
    thread: chat.thread ?? null,
    message,
    attachments: attachments.filter((item) => !isPicture(item)),
    pictures: attachments.filter(isPicture).length,
    at: now,
  };
  writeAll(storage, [...others, one]);
  for (const other of others)
    if (!isFresh(other, now)) picturesOf.delete(keyOf(other));
  picturesOf.set(keyOf(one), attachments.filter(isPicture));
}

/** Whether this chat is about to send a question. */
export function hasPendingMessage(storage, chat, now = Date.now()) {
  const one = readAll(storage).find(belongsTo(chat));
  return !!one && isFresh(one, now);
}

/**
 * The question for this chat, or null. It is removed, and those of other chats stay.
 * @returns {{message: string, attachments: object[], expired: boolean, lostPictures?: number}|null} expired: show it as a draft,
 *   do not send it. lostPictures: how many pictures that draft had, which have to be added again
 */
export function takePendingMessage(storage, chat, now = Date.now()) {
  const all = readAll(storage);
  const one = all.find(belongsTo(chat));
  if (!one) return null;
  writeAll(
    storage,
    all.filter((other) => other !== one)
  );
  const { message, attachments } = one;
  const pictures = picturesOf.get(keyOf(one)) ?? [];
  picturesOf.delete(keyOf(one));
  // After a reload the pictures are gone, and the question must not go out alone.
  const complete = pictures.length === (one.pictures ?? 0);
  const expired = !complete || !isFresh(one, now);
  return {
    message,
    attachments: complete ? [...attachments, ...pictures] : attachments,
    expired,
    ...(expired && one.pictures ? { lostPictures: one.pictures } : {}),
  };
}
