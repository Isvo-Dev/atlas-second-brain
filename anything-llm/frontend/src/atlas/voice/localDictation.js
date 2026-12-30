/**
 * Why this computer cannot listen, and what helps.
 * @param {boolean} [running] - false when the program that listens gave no answer. When it runs, the speech model is missing
 */
export const cannotListen = (running) =>
  running === false
    ? "Listening on this computer is not available, because the part of Atlas that listens is not running. Restart Atlas, then try again."
    : "Listening on this computer is not available, because the speech model is missing. Run Setup Atlas again and say yes to the speech model, then try again.";

/** Shown instead of using the browser's listening, which can send the sound to its maker. */
export const cannotDictate = (running) =>
  `${cannotListen(running)} Online AI is off, so Atlas does not use the browser's listening either. You can also turn on online AI in Settings.`;

export function microphoneProblem(error) {
  if (error?.name === "NotAllowedError")
    return "Atlas may not use the microphone. Allow it for this site in your browser, then try again.";
  if (error?.name === "NotFoundError")
    return "No microphone was found. Connect one, then try again.";
  return "The microphone could not be opened. Check that no other program is using it.";
}

/**
 * One dictation, written down on this computer. Each sentence appears after a short pause, and a longer silence ends the dictation.
 * onEnd(failed) comes once, when the last words are there. state is "ready", "opening", "listening" or "writing".
 */
export function createLocalDictation({
  checkListening,
  openMicrophone,
  transcribe,
  onText,
  onState,
  onProblem,
  onEnd,
  firstSilenceMs = 8000,
  silenceMs = 2200,
}) {
  let state = "ready";
  let microphone = null;
  let opening = null;
  let run = 0;
  let timer = null;
  let written = Promise.resolve();
  let failed = false;

  function become(next) {
    state = next;
    onState(next);
  }

  function endAfter(ms) {
    clearTimeout(timer);
    timer = setTimeout(stop, ms);
  }

  // One after the other, so that the words keep their order.
  function write(wav, mine) {
    written = written.then(async () => {
      if (failed) return;
      try {
        const { text } = await transcribe(wav);
        if (!text) return;
        onText(mine.wrote ? ` ${text}` : text);
        mine.wrote = true;
      } catch (error) {
        failed = true;
        onProblem(
          error?.unavailable
            ? cannotDictate(error.running)
            : error?.plain
              ? error.message
              : "Atlas could not write down what you said."
        );
        stop();
      }
    });
  }

  async function start() {
    if (state !== "ready") return;
    const mine = { number: (run += 1), wrote: false };
    failed = false;
    const gone = () => mine.number !== run;
    become("opening");
    opening = new AbortController();
    const { signal } = opening;
    let problem = "";
    let opened = null;
    try {
      const status = await checkListening().catch(() => null);
      if (!status) problem = "Atlas could not check its listening. Try again.";
      else if (status.listening !== true)
        problem = cannotDictate(status.running);
      else if (!gone())
        opened = await openMicrophone({
          signal,
          mode: () => (gone() ? "off" : "listening"),
          onTalk: () => clearTimeout(timer),
          onRecording: (wav) => {
            write(wav, mine);
            if (!gone()) endAfter(silenceMs);
          },
          onLost: () => !gone() && stop(),
        });
    } catch (error) {
      problem = microphoneProblem(error);
    }
    // Stopped while it was opening.
    if (gone()) return opened?.close();
    if (!opened) {
      run += 1;
      become("ready");
      return onProblem(problem);
    }
    microphone = opened;
    become("listening");
    endAfter(firstSilenceMs);
  }

  async function stop() {
    clearTimeout(timer);
    if (state === "opening") {
      run += 1;
      // The microphone is released at once, also when the browser is still opening it.
      opening.abort();
      return become("ready");
    }
    if (state !== "listening") return;
    const open = microphone;
    microphone = null;
    become("writing");
    // What was said until now is still written down.
    open.finish();
    run += 1;
    open.close();
    await written;
    become("ready");
    onEnd(failed);
  }

  return { start, stop };
}
