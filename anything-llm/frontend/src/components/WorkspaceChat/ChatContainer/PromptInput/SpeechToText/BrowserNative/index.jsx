import { useEffect, useRef, useState } from "react";
import "regenerator-runtime"; //required polyfill for speech recognition;
import SpeechRecognition, {
  useSpeechRecognition,
} from "react-speech-recognition";
import Appearance from "@/models/appearance";
import showToast from "@/utils/toast";
import useStopWhenHidden from "@/atlas/voice/useStopWhenHidden";
import useStopWhenOnlineOff from "@/atlas/voice/useStopWhenOnlineOff";
import { STOPPED_HIDDEN } from "@/atlas/voice/afterDictation.mjs";
import { getDictationWay } from "@/atlas/voice/voiceServer.js";
import MicButton from "../MicButton";

let timeout;
const SILENCE_INTERVAL = 3_200; // wait in seconds of silence before closing.

/**
 * Browser-native speech-to-text using the Web Speech API.
 * @param {Object} props - The component props
 * @param {(textToAppend: string, autoSubmit: boolean) => void} props.sendCommand - The function to send the command
 * @param {() => void} [props.onRefused] - Called when the browser may not listen any more
 * @returns {React.ReactElement} The SpeechToText component
 */
export default function BrowserNativeSTT({ sendCommand, onRefused }) {
  const previousTranscriptRef = useRef("");
  // The browser has one dictation for all chats. Only the button that started it may use its words.
  const startedRef = useRef(false);
  // The browser says that it listens at once, but takes in sound only later.
  const [hears, setHears] = useState(false);
  // The start that is under way, or null. A second press cancels it.
  const openingRef = useRef(null);
  const [opening, setOpening] = useState(false);
  const {
    transcript,
    listening,
    resetTranscript,
    browserSupportsSpeechRecognition,
    browserSupportsContinuousListening,
    isMicrophoneAvailable,
  } = useSpeechRecognition({
    clearTranscriptOnListen: true,
  });

  const goneRef = useRef(false);

  async function startSTTSession() {
    if (openingRef.current) return cancelStart();
    const mine = { cancelled: false };
    openingRef.current = mine;
    setOpening(true);
    try {
      await openEar(mine);
    } finally {
      if (openingRef.current === mine) {
        openingRef.current = null;
        setOpening(false);
      }
    }
  }

  function cancelStart() {
    openingRef.current.cancelled = true;
    openingRef.current = null;
    setOpening(false);
  }

  async function openEar(mine) {
    // Asked at each start: online AI can be turned off while the chat is open.
    const way = await getDictationWay();
    if (goneRef.current || mine.cancelled) return;
    if (way !== "browser") {
      showToast(
        "Online AI is off now, so the browser does not listen. Press the microphone again to dictate on this computer.",
        "info"
      );
      onRefused?.();
      return;
    }
    if (!isMicrophoneAvailable) {
      alert(
        "Atlas may not use the microphone. Allow it for this site in your browser to talk."
      );
      return;
    }

    resetTranscript();
    previousTranscriptRef.current = "";
    startedRef.current = true;
    setHears(false);
    await SpeechRecognition.startListening({
      continuous: browserSupportsContinuousListening,
      language: window?.navigator?.language ?? "en-US",
    });
    // Cancelled, and not started again since.
    if (mine.cancelled && !openingRef.current && startedRef.current) {
      startedRef.current = false;
      SpeechRecognition.abortListening();
    }
  }

  function endSTTSession() {
    startedRef.current = false;
    SpeechRecognition.stopListening();

    // If auto submit is enabled, send an empty string to the chat window to submit the current transcript
    // since every chunk of text should have been streamed to the chat window by now.
    if (Appearance.get("autoSubmitSttInput")) {
      sendCommand({
        text: "",
        autoSubmit: true,
        writeMode: "append",
      });
    }

    resetTranscript();
    previousTranscriptRef.current = "";
    clearTimeout(timeout);
  }

  useEffect(() => {
    if (transcript?.length > 0 && listening && startedRef.current) {
      const previousTranscript = previousTranscriptRef.current;
      const newContent = transcript.slice(previousTranscript.length);

      // Stream just the diff of the new content since transcript is an accumulating string.
      // and not just the new content transcribed.
      if (newContent.length > 0)
        sendCommand({
          text: newContent,
          writeMode: "append",
          continues: previousTranscript.length > 0,
        });

      previousTranscriptRef.current = transcript;
      clearTimeout(timeout);
      timeout = setTimeout(() => {
        endSTTSession();
      }, SILENCE_INTERVAL);
    }
  }, [transcript, listening]);

  useEffect(() => {
    const recognition = SpeechRecognition.getRecognition();
    const starts = () => setHears(true);
    const ends = () => setHears(false);
    recognition?.addEventListener?.("audiostart", starts);
    recognition?.addEventListener?.("audioend", ends);
    return () => {
      recognition?.removeEventListener?.("audiostart", starts);
      recognition?.removeEventListener?.("audioend", ends);
    };
  }, []);

  useStopWhenHidden(listening, () => {
    startedRef.current = false;
    clearTimeout(timeout);
    SpeechRecognition.stopListening();
    showToast(STOPPED_HIDDEN, "info");
  });

  // What was said until now stays in the message box and is not sent.
  useStopWhenOnlineOff(listening, () => {
    if (!startedRef.current) return;
    startedRef.current = false;
    clearTimeout(timeout);
    SpeechRecognition.abortListening();
    showToast(
      "Online AI was turned off, so the browser stopped listening. Press the microphone to dictate on this computer.",
      "info"
    );
    onRefused?.();
  });

  // Voice takes the microphone, or another chat opens. What was said is already in this one's draft.
  useEffect(() => {
    goneRef.current = false;
    return () => {
      goneRef.current = true;
      if (!startedRef.current) return;
      startedRef.current = false;
      clearTimeout(timeout);
      SpeechRecognition.abortListening();
    };
  }, []);

  if (!browserSupportsSpeechRecognition) return null;
  return (
    <MicButton
      listening={listening}
      gettingReady={opening || (listening && !hears && !transcript)}
      onStart={startSTTSession}
      onStop={endSTTSession}
    />
  );
}
