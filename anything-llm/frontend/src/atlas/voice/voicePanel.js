import { useSyncExternalStore } from "react";

/**
 * What the message box shows of the spoken conversation. The conversation itself lives above the pages, because a first question opens a new chat
 * with a new message box. null while voice is off.
 */
let panel = null;
let boxes = 0;
const watchers = new Set();

function change() {
  watchers.forEach((watcher) => watcher());
}

function subscribe(watcher) {
  watchers.add(watcher);
  return () => watchers.delete(watcher);
}

export function showPanel(next) {
  panel = next;
  change();
}

export const useVoicePanel = () => useSyncExternalStore(subscribe, () => panel);

/** A message box is on the page, so that voice never listens where nothing shows it. Gives the way to take it back. */
export function addBox() {
  boxes += 1;
  change();
  return () => {
    boxes -= 1;
    change();
  };
}

export const hasBox = () => boxes > 0;
export const useHasBox = () => useSyncExternalStore(subscribe, hasBox);

/** The orb of the open message box. Its loudness changes too often to draw the page again. */
export const orbRef = { current: null };
