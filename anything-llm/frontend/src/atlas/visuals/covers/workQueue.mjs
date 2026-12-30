// Runs at most `limit` jobs at a time, in the order they came in.
export function createQueue(limit) {
  const waiting = [];
  let running = 0;

  const startNext = () => {
    if (running >= limit || waiting.length === 0) return;
    running += 1;
    const { job, resolve, reject } = waiting.shift();
    Promise.resolve()
      .then(job)
      .then(resolve, reject)
      .finally(() => {
        running -= 1;
        startNext();
      });
  };

  return (job) =>
    new Promise((resolve, reject) => {
      waiting.push({ job, resolve, reject });
      startNext();
    });
}
