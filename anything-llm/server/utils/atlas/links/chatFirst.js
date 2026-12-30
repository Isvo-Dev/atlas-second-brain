/** Comparing sources uses the same local model as a chat. So it waits while somebody waits for an answer. */
const QUIET = 2_000;
/** A chat with tools keeps its line open, also while nobody asks anything. */
const LONGEST_HOLD = 5 * 60_000;
const CHAT = /\/(stream-chat|chat)$/;

const open = new Map();
let lastEnd = 0;

function hold(line) {
  const key = Symbol("chat");
  open.set(key, Date.now());
  line.on("message", () => open.has(key) && open.set(key, Date.now()));
  line.on("close", () => {
    open.delete(key);
    lastEnd = Date.now();
  });
}

/** Express middleware, before the routes. */
function noteChats(request, response, next) {
  if (request.method === "POST" && CHAT.test(request.path)) hold(response);
  next();
}

function isChatting(now = Date.now()) {
  for (const since of open.values())
    if (now - since < LONGEST_HOLD) return true;
  return now - lastEnd < QUIET;
}

async function whenQuiet() {
  while (isChatting()) await new Promise((done) => setTimeout(done, 250));
}

module.exports = { hold, noteChats, isChatting, whenQuiet };
