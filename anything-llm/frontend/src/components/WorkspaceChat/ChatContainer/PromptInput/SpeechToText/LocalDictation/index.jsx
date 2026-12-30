import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useLocation } from "react-router-dom";
import Appearance from "@/models/appearance";
import showToast from "@/utils/toast";
import { createLocalDictation } from "@/atlas/voice/localDictation.js";
import { openMicrophone } from "@/atlas/voice/microphone.js";
import { getVoiceStatus, transcribe } from "@/atlas/voice/voiceServer.js";
import useStopWhenHidden from "@/atlas/voice/useStopWhenHidden";
import {
  STOPPED_HIDDEN,
  mayAutoSubmit,
} from "@/atlas/voice/afterDictation.mjs";
import MicButton from "../MicButton";

/**
 * Dictation that is written down on this computer. The sound goes nowhere else.
 * @param {Object} props - The component props
 * @param {(command: {text: string, autoSubmit?: boolean, writeMode: string}) => void} props.sendCommand - The function to send the command
 * @returns {React.ReactElement} The LocalDictation component
 */
export default function LocalDictation({ sendCommand }) {
  const [state, setState] = useState("ready");
  const dictationRef = useRef(null);
  const sendRef = useRef(sendCommand);
  // Hidden or gone: the words are kept, but not sent.
  const keepOnlyRef = useRef(false);
  useEffect(() => {
    sendRef.current = sendCommand;
  });

  // Voice takes the microphone, or another chat is chosen. That chat can load slowly, with this one still on the page.
  const { pathname } = useLocation();
  useEffect(
    () => () => {
      keepOnlyRef.current = true;
      dictationRef.current?.stop();
    },
    [pathname]
  );

  useStopWhenHidden(state === "opening" || state === "listening", () => {
    keepOnlyRef.current = true;
    dictationRef.current?.stop();
    showToast(STOPPED_HIDDEN, "info");
  });

  function start() {
    if (dictationRef.current) return;
    keepOnlyRef.current = false;
    const from = window.location.pathname;
    // The words belong to the chat they were spoken in, also when they come late.
    const send = sendRef.current;
    let wrote = false;
    dictationRef.current = createLocalDictation({
      checkListening: getVoiceStatus,
      openMicrophone,
      transcribe,
      onState(next) {
        setState(next);
        if (next === "ready") dictationRef.current = null;
      },
      onProblem: (text) => showToast(text, "error", { clear: true }),
      onText(text) {
        wrote = true;
        // The message box has the words before the next line runs.
        flushSync(() => send({ text, writeMode: "append" }));
      },
      onEnd(failed) {
        const autoSubmit = mayAutoSubmit({
          gone: keepOnlyRef.current,
          from,
          now: window.location.pathname,
          autoSubmit: !!Appearance.get("autoSubmitSttInput"),
        });
        if (wrote && !failed && autoSubmit)
          send({ text: "", autoSubmit: true, writeMode: "append" });
      },
    });
    dictationRef.current.start();
  }

  return (
    <MicButton
      listening={state === "listening" || state === "opening"}
      gettingReady={state === "opening"}
      processing={state === "writing"}
      onStart={start}
      onStop={() => dictationRef.current?.stop()}
    />
  );
}
