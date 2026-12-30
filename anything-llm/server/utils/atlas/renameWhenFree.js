const fs = require("fs");

const TRIES = 14;
const PAUSE_MS = 20;

const pause = (ms) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const isHeld = (error) => ["EPERM", "EACCES", "EBUSY"].includes(error.code);

/**
 * Windows refuses this for a moment while another program, such as a virus
 * scanner, holds the file. It tries again soon, then less often, for about two
 * seconds. It waits without giving way to other work: what another request
 * writes meanwhile would be lost. So do not use it for many files in a row.
 */
function renameWhenFree(from, to) {
  for (let attempt = 1; ; attempt++) {
    try {
      return fs.renameSync(from, to);
    } catch (error) {
      if (attempt === TRIES || !isHeld(error)) throw error;
      pause(PAUSE_MS * attempt);
    }
  }
}

module.exports = { renameWhenFree, pause };
