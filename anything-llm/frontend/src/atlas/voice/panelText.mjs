const SERVICES = {
  browser: "on this computer",
  piper: "Piper, on this computer",
};

const spoken = (voice) =>
  SERVICES[voice.voice] ??
  `${voice.name}, ${voice.online ? "online" : "on this computer"}`;

/** Where listening and speaking happen. */
export function whereText(onlineListening, voice) {
  const listening = onlineListening ? "the browser, online" : SERVICES.browser;
  return `Listening: ${listening}. Voice: ${spoken(voice)}.`;
}

/** The part of it that leaves this computer, or "". It always stands beside the orb. */
export function onlineText(onlineListening, voice) {
  return [
    onlineListening && "Listening: the browser, online.",
    voice.online && `Voice: ${spoken(voice)}.`,
  ]
    .filter(Boolean)
    .join(" ");
}

/** The words that were spoken last, by the person or by Atlas. They stand apart from the hint. */
export function spokenText({ phase, waiting, paused, heard, saying }) {
  if (phase === "speaking" && saying) return { who: "Atlas", text: saying };
  if (phase === "thinking" && heard && !waiting && !paused)
    return { who: "You", text: heard };
  return null;
}

/** What happens now, or what the person can do. */
export function hintText({
  phase,
  opening,
  waiting,
  paused,
  talking,
  heard,
  more,
}) {
  if (waiting)
    return "The chat is still writing. Your question is sent after that.";
  if (paused) return "Atlas needs your answer in the chat first.";
  if (opening) return "Opening the microphone…";
  if (phase === "listening")
    return talking
      ? "I hear you. Stop talking and I send it."
      : "Ask your question. Atlas sends it when you stop talking.";
  if (phase === "thinking" && !heard) return "Writing down what you said…";
  if (phase === "speaking" && more)
    return "This is a long answer. The rest is in the chat.";
  if (phase === "speaking") return "Talk, or press Space, to cut in.";
  if (phase === "thinking") return "Atlas is working on the answer…";
  return "Press Talk and ask your question out loud.";
}
