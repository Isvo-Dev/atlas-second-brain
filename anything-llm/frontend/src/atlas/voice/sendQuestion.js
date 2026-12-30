/** A problem whose words can be shown as they are. */
const problem = (message) => Object.assign(new Error(message), { plain: true });

/**
 * Sends a spoken question through the message box, so that it is asked exactly like a typed one, and leaves a typed draft alone.
 * read() gives {text, draft, skill, caret} or null without a box; a chosen skill without text goes along with the question.
 * write() and submit() take effect at once; submit() says whether it was sent.
 * onType(note) calls note(draft) at once when the person types in the box that is open now, until the function it gives is called.
 * where() names the open page, isMoving() is true while a question opens a new chat, busy says whether the open chat is writing.
 * retryMs is longer than the 500 ms after which a draft is stored, so that the draft is stored again between two tries.
 * store(draft, place) and clear(place) change the draft of a chat that is not open.
 */
export function createSender({
  read,
  write,
  submit,
  onType,
  store,
  clear,
  isMoving,
  where,
  busy,
  stepMs = 40,
  retryMs = 700,
  limitMs = 8000,
  startMs = 60000,
}) {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /**
   * One step without a pause, so that nobody can type, press Enter or leave while the box holds the question.
   * Gives null when the chat cannot take it now.
   */
  function ask(question, chosen) {
    const box = read();
    if (!box || busy.isBusy() || isMoving()) return null;
    // After a try that failed, the skill is text in the box.
    const skill =
      box.skill || (box.text.trim() === chosen.skill && chosen.skill);
    chosen.skill = skill || "";
    const text = skill ? `${skill} ${question}` : question;
    const asked = { place: where(), starts: busy.starts() };
    write(text);
    const sent = read()?.text === text && submit();
    asked.draft = sent && skill ? "" : box.draft;
    write(asked.draft, box.caret);
    return sent ? asked : null;
  }

  /** Waits for the answer to start. A first question opens a new chat, and the draft goes there with it. */
  async function follow({ place, starts, draft }, skill) {
    const end = Date.now() + startMs;
    let before = place;
    let opened = "";
    // The new chat can open before the next look at the box.
    const stopNoting = onType((typed) => (draft = typed));
    for (;;) {
      const here = where();
      const started = busy.starts() !== starts;
      if (here !== before && (isMoving() || started)) opened ||= here;
      if (started || Date.now() > end) break;
      if (!isMoving() && !opened) {
        before = here;
        // The person may go on typing meanwhile.
        if (here === place) draft = read()?.draft ?? draft;
      }
      await wait(stepMs);
    }
    stopNoting();

    if (opened && draft) {
      clear(place);
      const box = where() === opened && read();
      if (box) write(draft + box.text);
      else store(draft, opened);
    }
    if (busy.starts() !== starts) return;
    if (skill && where() === place && read()?.text === "") write(skill);
    throw problem(
      "The chat did not start to answer. Look in the chat before you ask again."
    );
  }

  /** wanted() turns false when the person stops. onSent comes at the moment of sending: what the chat writes from then on is the answer. */
  async function send(question, { wanted, onWait, onSent }) {
    const chosen = { skill: "" };
    let asked = null;
    let left = limitMs;
    let told = false;
    while (!asked) {
      if (!wanted()) return;
      // An answer can take minutes on a slow computer.
      if (busy.isBusy()) {
        if (!told) onWait();
        told = true;
        await wait(stepMs);
      } else if (!(asked = ask(question, chosen))) {
        if (left <= 0)
          throw problem(
            read()
              ? "Your question was not sent, because Send is off. Check the files and sources in the message box, then ask again."
              : "Your question was not sent. Open a chat first."
          );
        left -= retryMs;
        await wait(retryMs);
      }
    }
    onSent();
    await follow(asked, chosen.skill);
  }

  return { send };
}
