/**
 * Work in the background uses the same model as the chat, and that model does one thing at a time. So such work stops while
 * somebody waits for an answer, and starts again a moment after it.
 */
const { EventEmitter, once } = require("node:events");
const { setTimeout: pause } = require("node:timers/promises");

/** Changed only by tests. `quietMs`: how long after an answer. `longestMs`: a chat that hangs does not hold the work for ever. */
const CHAT_PACE = { quietMs: 3_000, longestMs: 10 * 60_000 };

const events = new EventEmitter().setMaxListeners(0);
let answering = 0;
let lastEnd = 0;

/** Marks a function that answers a person. */
function chatFirst(answer) {
  return async function (...given) {
    let open = true;
    const end = () => {
      if (!open) return;
      open = false;
      answering -= 1;
      lastEnd = Date.now();
      events.emit("end");
    };
    answering += 1;
    events.emit("start");
    const longest = setTimeout(end, CHAT_PACE.longestMs);
    longest.unref();
    try {
      return await answer.apply(this, given);
    } finally {
      clearTimeout(longest);
      end();
    }
  };
}

/** Waits until nobody waits for an answer. */
async function whenChatIsQuiet() {
  for (;;) {
    const rest = lastEnd + CHAT_PACE.quietMs - Date.now();
    if (answering) await once(events, "end");
    else if (rest > 0) await pause(rest);
    else return;
  }
}

/**
 * Runs `work` with a signal that ends it when a chat begins.
 * @param {(signal: AbortSignal) => Promise<any>} work
 */
async function untilChat(work) {
  const chat = new AbortController();
  const stop = () => chat.abort();
  if (answering) stop();
  events.once("start", stop);
  try {
    return await work(chat.signal);
  } finally {
    events.off("start", stop);
  }
}

/** The server does one thing at a time, so a long calculation stops after this time and lets everything else run. */
const TURN_MS = 12;

/**
 * Turns for a long calculation. It is a generator that says `yield` wherever it may stop for a moment.
 * @param {{afterChat?: boolean}} [options] - afterChat: between two turns it also waits while somebody waits for an answer
 * @returns {{rest: () => Promise<void>, run: (work: Generator) => Promise<any>}}
 */
function inTurns({ afterChat = false } = {}) {
  let began = performance.now();
  const isOver = () => performance.now() - began >= TURN_MS;
  async function rest() {
    if (!isOver()) return;
    await new Promise((done) => setImmediate(done));
    if (afterChat) await whenChatIsQuiet();
    began = performance.now();
  }
  async function run(work) {
    for (;;) {
      const { done, value } = work.next();
      if (done) return value;
      if (isOver()) await rest();
    }
  }
  return { rest, run };
}

/** The same calculation in one piece, for something short. */
function atOnce(work) {
  for (;;) {
    const { done, value } = work.next();
    if (done) return value;
  }
}

module.exports = {
  CHAT_PACE,
  atOnce,
  chatFirst,
  inTurns,
  untilChat,
  whenChatIsQuiet,
};
