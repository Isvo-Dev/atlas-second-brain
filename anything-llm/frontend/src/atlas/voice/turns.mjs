/**
 * The turns of a spoken conversation, without sound or screen.
 * phase: ready, listening, thinking or speaking, as the orb shows it.
 * writing: the chat is still writing the answer to a spoken question. begun: some of it was spoken. dropped: it was cut off, so the rest of it is not spoken.
 */
export function firstTurn() {
  return {
    phase: "ready",
    keep: true,
    writing: false,
    begun: false,
    dropped: false,
    toSpeak: 0,
    problem: "",
  };
}

export function nextTurn(state, event) {
  const stay = { state, todo: [] };
  const go = (change, ...todo) => ({ state: { ...state, ...change }, todo });
  const listen = (change = {}) =>
    go({ ...change, phase: "listening" }, { do: "listen" });
  const endOfAnswer = (change) =>
    state.keep ? listen(change) : go({ ...change, phase: "ready" });

  switch (event.type) {
    case "keep":
      return go({ keep: event.on });

    // The person starts to talk: with the button, with Space, or over the answer.
    case "talk": {
      if (state.phase === "listening") return stay;
      const next = listen({ toSpeak: 0, dropped: state.writing, problem: "" });
      if (state.phase === "speaking") next.todo.unshift({ do: "silence" });
      return next;
    }

    case "recorded":
      return state.phase === "listening"
        ? go({ phase: "thinking", begun: false }, { do: "transcribe" })
        : stay;

    case "heard": {
      if (state.phase !== "thinking") return stay;
      const text = String(event.text ?? "").trim();
      return text ? go({}, { do: "send", text }) : endOfAnswer({});
    }

    // The chat has the question now. Before this, it can still be writing an earlier answer.
    case "sent":
      return state.phase === "thinking"
        ? go({ writing: true, dropped: false })
        : stay;

    case "sentence":
      if (
        !state.writing ||
        state.dropped ||
        !["thinking", "speaking"].includes(state.phase)
      )
        return stay;
      return go(
        { phase: "speaking", begun: true, toSpeak: state.toSpeak + 1 },
        { do: "speak" }
      );

    case "spoken": {
      if (state.phase !== "speaking" || !state.toSpeak) return stay;
      const toSpeak = state.toSpeak - 1;
      if (toSpeak) return go({ toSpeak });
      return state.writing
        ? go({ toSpeak, phase: "thinking" })
        : endOfAnswer({ toSpeak });
    }

    case "written": {
      if (!state.writing) return stay;
      const done = { writing: false, dropped: false };
      if (state.phase === "thinking" && !state.dropped)
        return endOfAnswer(done);
      return go(done);
    }

    // over: the answer itself failed, so nothing more is written.
    case "problem":
    case "stop":
      return go(
        {
          toSpeak: 0,
          phase: "ready",
          writing: state.writing && !event.over,
          dropped: state.writing && !event.over,
          problem: event.text ?? "",
        },
        { do: "silence" }
      );

    default:
      return stay;
  }
}
