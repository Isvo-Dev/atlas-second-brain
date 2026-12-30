// Which workspaces a normal chat may read, chosen above the chat and kept per
// chat on this device. The server checks every question again.
// No "@/" imports here, so node can test it directly.

const SCOPE_MIME = "application/x-atlas-scope";
const STORAGE_KEY = "atlas.general-scope.v1";
const MAX_SAVED = 200;
/** The chat on Home, before its first message. */
export const HOME_CHAT = "home";
/** `online` is the provider that the person said yes to, in this chat only. */
export const ALL = Object.freeze({ workspaces: "all", online: null });

function deviceStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function readAll(storage) {
  try {
    const saved = JSON.parse(storage?.getItem(STORAGE_KEY) || "[]");
    return Array.isArray(saved) ? saved.filter((entry) => entry?.chat) : [];
  } catch {
    return [];
  }
}

export function loadChoice(chat, storage = deviceStorage()) {
  const entry = readAll(storage).find((saved) => saved.chat === chat);
  if (!entry) return ALL;
  const { workspaces, online } = entry;
  // A saved choice that cannot be read must not widen the scope.
  return {
    workspaces:
      workspaces === "all" || Array.isArray(workspaces) ? workspaces : [],
    online: typeof online === "string" ? online : null,
  };
}

export function saveChoice(chat, choice, storage = deviceStorage()) {
  const others = readAll(storage).filter((saved) => saved.chat !== chat);
  const isDefault = choice.workspaces === "all" && !choice.online;
  const entries = isDefault ? others : [...others, { chat, ...choice }];
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify(entries.slice(-MAX_SAVED)));
  } catch {
    // The choice still holds until the page is closed.
  }
}

/** The choice made on Home goes along with the chat that starts there. */
export function moveChoice(from, to, storage = deviceStorage()) {
  saveChoice(to, loadChoice(from, storage), storage);
  saveChoice(from, ALL, storage);
}

/** Adds or removes one workspace. The first one picked replaces "all". */
export function toggled(choice, slug) {
  const now = choice.workspaces === "all" ? [] : choice.workspaces;
  return {
    ...choice,
    workspaces: now.includes(slug)
      ? now.filter((other) => other !== slug)
      : [...now, slug],
  };
}

/**
 * What the next question may read.
 * @param {{workspaces: {slug: string, name: string}[], model: {provider: string|null, model: string|null, local: boolean}}|{error: true}|null} info
 * @returns {{kind: "loading"|"failed"|"empty"|"off"|"ask"|"on", chosen: object[]}}
 */
export function scopeState(info, choice) {
  if (!info) return { kind: "loading", chosen: [] };
  if (info.error) return { kind: "failed", chosen: [] };
  if (!info.workspaces.length) return { kind: "empty", chosen: [] };
  const chosen = info.workspaces.filter(
    ({ slug }) =>
      choice.workspaces === "all" || choice.workspaces.includes(slug)
  );
  if (!chosen.length) return { kind: "off", chosen };
  const { local, provider } = info.model;
  if (!local && (!provider || choice.online !== provider))
    return { kind: "ask", chosen };
  return { kind: "on", chosen };
}

/** The active scope in words. */
export function scopeLabel({ kind, chosen }, choice, total) {
  if (kind === "loading") return "Reading your workspaces";
  if (kind === "failed") return "Workspaces cannot be read";
  if (kind === "empty") return "No workspaces yet";
  if (kind === "off") return "No workspaces";
  if (kind === "ask") return "Workspaces are off";
  if (choice.workspaces === "all") return "All workspaces";
  return chosen.length === 1
    ? chosen[0].name
    : `${chosen.length} of ${total} workspaces`;
}

/** What leaves this computer when the workspaces are used with this model. */
export function onlineWarning({ provider, model }) {
  if (!provider)
    return "No answer model is set, so your workspaces are not used here.";
  const name = model ? `${model} (${provider})` : provider;
  return `This chat answers with ${name}, which Atlas counts as online. If you say yes, your question, the passages found in the chosen workspaces with their file names, your pictures, also those from earlier in this chat, and this chat are sent there. This holds for this chat only.`;
}

/** True while an online model gets no workspaces and no pictures, because nobody said yes in this chat. */
export function needsYes(info, choice) {
  const model = info?.model;
  if (!model || model.local) return false;
  return !model.provider || choice.online !== model.provider;
}

/**
 * The scope as an entry beside the files of a message, or null for none. A yes to an
 * online model also goes along without workspaces, because it holds for pictures too.
 */
export function toAttachment({ kind }, choice) {
  if (kind !== "on" && !(choice.online && ["off", "empty"].includes(kind)))
    return null;
  const { online } = choice;
  const workspaces = kind === "on" ? choice.workspaces : [];
  return { name: "scope", mime: SCOPE_MIME, scope: { workspaces, online } };
}
