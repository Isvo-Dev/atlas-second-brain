/**
 * Whether the open chat is writing an answer, as its Send or Stop button shows. This also covers agents, a lost connection and leaving the chat.
 * A chat stops for a moment when it hands over to an agent or opens a new page, so it only counts as quiet after quietMs.
 */
export function createBusy({ quietMs = 300 } = {}) {
  const watchers = new Set();
  let busy = false;
  let starts = 0;
  let timer;

  function change(next) {
    if (busy === next) return;
    busy = next;
    if (busy) starts += 1;
    watchers.forEach((watcher) => watcher(busy));
  }

  return {
    announce(on) {
      clearTimeout(timer);
      if (on) change(true);
      else timer = setTimeout(change, quietMs, false);
    },
    isBusy: () => busy,
    /** How many answers were started, so that a very short one is not missed. */
    starts: () => starts,
    watch(watcher) {
      watchers.add(watcher);
      return () => watchers.delete(watcher);
    },
  };
}

export const chatBusy = createBusy();
