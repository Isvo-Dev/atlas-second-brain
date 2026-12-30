/** The browser's own listening, which normally sends the recording to its maker. Only for a person who chose it. */
export function createOnlineListener(
  Recognition = window.SpeechRecognition || window.webkitSpeechRecognition,
  language = navigator.language || "en-US"
) {
  if (!Recognition) return null;
  let current = null;

  function cancel() {
    const mine = current;
    current = null;
    mine?.recognition.abort();
  }

  // The browser ends by itself after some silence. Then it is started again, and what it heard before is kept.
  function hear(mine) {
    const recognition = new Recognition();
    const before = mine.text;
    mine.recognition = recognition;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = language;
    recognition.onaudiostart = mine.hears;
    recognition.onresult = ({ results }) => {
      mine.hears();
      const words = [...results].map(([best]) => best.transcript).join("");
      mine.text = `${before} ${words}`.trim();
    };
    recognition.onerror = ({ error }) => {
      if (!["no-speech", "aborted"].includes(error)) mine.failed = true;
    };
    recognition.onend = () => {
      if (current === mine && !mine.failed) hear(mine);
      else mine.end();
    };
    recognition.start();
  }

  /** onHears is called once, when the browser takes in sound. It starts later than it is asked to. */
  function start(onHears) {
    cancel();
    const mine = { text: "", failed: false };
    let told = false;
    mine.hears = () => {
      if (told || current !== mine) return;
      told = true;
      onHears?.();
    };
    mine.ended = new Promise((resolve) => (mine.end = resolve));
    current = mine;
    hear(mine);
  }

  async function finish() {
    const mine = current;
    current = null;
    mine.recognition.stop();
    if (!mine.failed) await mine.ended;
    if (mine.failed)
      throw Object.assign(
        new Error("The browser's online listening did not answer."),
        { plain: true }
      );
    return { text: mine.text, language };
  }

  return { start, finish, cancel };
}
