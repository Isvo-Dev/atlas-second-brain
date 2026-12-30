import { firstTurn, nextTurn } from "./turns.mjs";
import { createSentenceReader } from "./sentences.mjs";
import { createSpeaker } from "./speaker.js";

let voiceAnswer = false;
/** True while Atlas thinks about a spoken question or writes its answer, so that nothing else speaks as well. */
export const isVoiceAnswer = () => voiceAnswer;

const words = (error, otherwise) => (error?.plain ? error.message : otherwise);

function microphoneProblem(error) {
  if (error?.name === "NotAllowedError")
    return "Atlas may not use the microphone. Allow it in the browser's address bar, then press Talk.";
  if (error?.name === "NotFoundError")
    return "No microphone was found. Connect one, then press Talk.";
  return "The microphone could not be opened. Check that no other program is using it.";
}

/**
 * One spoken conversation. It does what the turns ask for, with the parts it is given.
 * listener is the browser's online listening, and only given when a person chose it.
 */
export function createConversation({
  openMicrophone,
  transcribe,
  listener = null,
  send,
  makeVoice,
  onLevel,
  onChange,
}) {
  let state = firstTurn();
  let microphone = null;
  let opening = null;
  let browserHears = !listener;
  let away = "";
  let talking = false;
  let heard = "";
  let saying = "";
  let more = false;
  let reader = null;
  let speaker = null;
  let waiting = false;
  let paused = false;
  let question = 0;
  let session = 0;

  function show() {
    // Atlas does not say that it listens before it can.
    const notYet = (!!opening || !browserHears) && state.phase === "listening";
    const thinking = state.phase === "thinking";
    onChange({
      phase: notYet ? "ready" : state.phase,
      opening: notYet,
      waiting: waiting && thinking,
      paused: paused && thinking,
      talking: talking && state.phase === "listening",
      keep: state.keep,
      problem: state.problem,
      heard,
      saying: state.phase === "speaking" ? saying : "",
      more,
    });
  }

  function dispatch(event) {
    const { state: next, todo } = nextTurn(state, event);
    state = next;
    voiceAnswer = state.writing || state.phase === "thinking";
    todo.forEach((task) => run(task, event));
    if (state.phase === "ready") release();
    show();
  }

  const fail = (text, extra) => dispatch({ type: "problem", text, ...extra });

  function run(task, event) {
    if (task.do === "listen") listen();
    else if (task.do === "silence") speaker?.stop();
    else if (task.do === "transcribe") understand(event.wav);
    else if (task.do === "send") ask(task.text);
    else if (task.do === "speak") speaker.say(event.text);
  }

  function release() {
    session += 1;
    question += 1;
    talking = false;
    listener?.cancel();
    opening?.abort();
    closeMicrophone();
  }

  function closeMicrophone() {
    microphone?.close();
    microphone = null;
  }

  async function listen() {
    if (away) return fail(away);
    talking = false;
    question += 1;
    if (listener) {
      browserHears = false;
      const asked = question;
      listener.start(() => {
        if (asked !== question) return;
        browserHears = true;
        show();
      });
    }
    if (microphone || opening) return;
    const mine = session;
    opening = new AbortController();
    const { signal } = opening;
    try {
      const opened = await openMicrophone({
        signal,
        mode,
        onLevel,
        onTalk: () => {
          talking = true;
          show();
        },
        onTalkOver: () => dispatch({ type: "talk" }),
        onRecording: (wav) => dispatch({ type: "recorded", wav }),
        onLost: () => {
          if (mine === session)
            fail(
              "The microphone was disconnected. Connect it, then press Talk."
            );
        },
      });
      opening = null;
      if (mine === session) microphone = opened;
      else opened.close();
      // Stopped and started again while it was opening.
      if (mine !== session && state.phase === "listening") return listen();
      show();
    } catch (error) {
      opening = null;
      if (signal.aborted && error === signal.reason) {
        if (state.phase === "listening") listen();
        return;
      }
      // Also when it was stopped and started again meanwhile: that talk waits for this microphone.
      if (mine === session || state.phase === "listening")
        fail(microphoneProblem(error));
    }
  }

  function mode() {
    if (state.phase === "listening") return "listening";
    const answering = state.phase === "thinking" && state.begun;
    return state.phase === "speaking" || answering ? "speaking" : "off";
  }

  async function understand(wav) {
    const mine = (question += 1);
    heard = "";
    waiting = false;
    try {
      const result = await (listener ? listener.finish() : transcribe(wav));
      if (mine === question) dispatch({ type: "heard", text: result.text });
    } catch (error) {
      if (mine === question)
        fail(words(error, "Atlas could not write down what you said."));
    }
  }

  async function ask(text) {
    const mine = question;
    const wanted = () => mine === question;
    heard = text;
    saying = "";
    more = false;
    if (paused)
      return fail(
        "The agent still waits for your answer in the chat. Answer it, then ask again."
      );
    try {
      if (!speaker) {
        const voice = await makeVoice();
        speaker = createSpeaker({
          voice,
          onPlay(sentence) {
            saying = sentence;
            show();
          },
          onSpoken: () => dispatch({ type: "spoken" }),
          onProblem: (error) =>
            fail(
              words(
                error,
                "The voice stopped working. The written answer is in the chat."
              )
            ),
        });
      }
      if (!wanted()) return;
      await send(text, {
        wanted,
        onWait: () => {
          waiting = true;
          show();
        },
        onSent: () => {
          waiting = false;
          reader = createSentenceReader();
          dispatch({ type: "sent" });
        },
      });
    } catch (error) {
      if (wanted())
        fail(words(error, "Your question could not be sent."), { over: true });
    }
  }

  function speak(sentences) {
    sentences.forEach((text) => dispatch({ type: "sentence", text }));
    more = reader.more;
  }

  /** One part of an answer the chat is writing: {text}, {failed}, or {waits} when it needs the person first. */
  function answer({ text, failed, waits }) {
    paused = !!waits;
    if (!state.writing || state.dropped) return;
    if (failed)
      return fail("Atlas could not answer. The reason is in the chat.", {
        over: true,
      });
    if (text) speak(reader.add(text));
    show();
  }

  /** Whether the chat is writing. When it is quiet, the answer has ended, unless it waits for the person. sure: it will not go on. */
  function chat(busy, { sure = false } = {}) {
    if (busy || sure) paused = false;
    if (busy || paused || !state.writing) return;
    if (!state.dropped) speak(reader.end());
    dispatch({ type: "written" });
  }

  return {
    answer,
    chat,
    /** The person stopped the chat itself. */
    aborted() {
      if (state.writing && !state.dropped) dispatch({ type: "stop" });
    },
    talk() {
      away = "";
      dispatch({ type: "talk" });
    },
    finish: () => microphone?.finish(),
    stop: () => dispatch({ type: "stop" }),
    /** Nobody sees the window: no microphone from now on, but an answer may end. The text says why. "" when it is seen again. */
    hide(text) {
      away = text;
      if (!away) return;
      if (state.phase === "listening") fail(away);
      else closeMicrophone();
    },
    keep: (on) => dispatch({ type: "keep", on }),
    close() {
      onChange = () => {};
      dispatch({ type: "stop", over: true });
    },
  };
}
