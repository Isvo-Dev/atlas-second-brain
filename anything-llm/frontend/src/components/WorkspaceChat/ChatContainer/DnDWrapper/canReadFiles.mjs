/**
 * Asks whether Atlas can read files until it can, or until the time is over.
 * The program that reads them can start a moment after the page.
 * @param {() => Promise<boolean>} ask
 * @param {{limitMs?: number, pauseMs?: number}} [times]
 * @returns {Promise<boolean>}
 */
export async function canReadFiles(
  ask,
  { limitMs = 15_000, pauseMs = 1_000 } = {}
) {
  let over = false;
  let timer;
  const limit = new Promise((resolve) => {
    timer = setTimeout(() => {
      over = true;
      resolve(false);
    }, limitMs);
  });
  const answered = async () => {
    while (!over) {
      if (await ask()) return true;
      await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
    return false;
  };
  try {
    return await Promise.race([answered(), limit]);
  } finally {
    over = true;
    clearTimeout(timer);
  }
}
