import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router-dom";
import Appearance from "@/models/appearance";
import System from "@/models/system";
import showToast from "@/utils/toast";
import MicButton from "../MicButton";
import useSilenceDetector from "../useSilenceDetector";
import useStopWhenHidden from "@/atlas/voice/useStopWhenHidden";
import {
  STOPPED_HIDDEN,
  mayAutoSubmit,
} from "@/atlas/voice/afterDictation.mjs";

const SILENCE_INTERVAL = 3_200; // ms of silence before auto-stop, matches BrowserNative.
const PIECE_MS = 100; // how often the recorder hands over sound, to notice the first.
const MIME_CANDIDATES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg;codecs=opus",
];

/**
 * Records mic audio with MediaRecorder and uploads it to the configured
 * server-side STT provider. Auto-stops after SILENCE_INTERVAL of mic silence
 * via useSilenceDetector. Honors `autoSubmitSttInput` on completion.
 * @param {Object} props - The component props
 * @param {(textToAppend: string, autoSubmit: boolean) => void} props.sendCommand - The function to send the command
 * @returns {React.ReactElement} The ServerSTT component
 */
export default function ServerSTT({ sendCommand }) {
  const { t } = useTranslation();
  const [listening, setListening] = useState(false);
  const [opening, setOpening] = useState(false);
  // Before the first sound arrives, words would be lost.
  const [hears, setHears] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [stream, setStream] = useState(null);
  const recorderRef = useRef(null);
  const chunksRef = useRef([]);
  const goneRef = useRef(false);
  // The microphone that the browser opens now, or null. A cancelled one is released as soon as it is there.
  const openingRef = useRef(null);
  // The chat was left, or its window hidden: the words are kept, but not sent.
  const leftRef = useRef(false);
  const { pathname } = useLocation();

  const stopListening = useCallback(() => {
    if (openingRef.current) {
      openingRef.current.cancelled = true;
      openingRef.current = null;
      setOpening(false);
    }
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== "inactive") recorder.stop();
  }, []);

  // Voice takes the microphone, or another page opens.
  useEffect(() => {
    goneRef.current = false;
    return () => {
      goneRef.current = true;
      stopListening();
    };
  }, [stopListening]);

  // Another chat is chosen. It can load slowly, with this one still on the page.
  useEffect(
    () => () => {
      leftRef.current = true;
      stopListening();
    },
    [pathname, stopListening]
  );

  useStopWhenHidden(listening, () => {
    leftRef.current = true;
    stopListening();
    showToast(STOPPED_HIDDEN, "info");
  });

  useSilenceDetector(listening ? stream : null, {
    onSilence: stopListening,
    silenceMs: SILENCE_INTERVAL,
  });

  const startListening = useCallback(async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      showToast(t("chat_window.stt_unsupported"), "error");
      return;
    }

    // A second press while the microphone opens stops it.
    if (openingRef.current) return stopListening();
    if (recorderRef.current) return;
    const mine = { cancelled: false };
    setOpening(true);
    setHears(false);
    openingRef.current = mine;
    leftRef.current = false;
    let audioStream = null;
    try {
      audioStream = await navigator.mediaDevices.getUserMedia({
        audio: true,
      });
      if (mine.cancelled)
        return audioStream.getTracks().forEach((track) => track.stop());
      const mimeType = MIME_CANDIDATES.find((m) =>
        MediaRecorder.isTypeSupported(m)
      );
      const recorder = mimeType
        ? new MediaRecorder(audioStream, { mimeType })
        : new MediaRecorder(audioStream);

      const from = window.location.pathname;
      const maySend = () =>
        mayAutoSubmit({
          gone: goneRef.current || leftRef.current,
          from,
          now: window.location.pathname,
          autoSubmit: !!Appearance.get("autoSubmitSttInput"),
        });

      chunksRef.current = [];
      recorder.ondataavailable = (e) => {
        if (!(e.data?.size > 0)) return;
        chunksRef.current.push(e.data);
        setHears(true);
      };
      recorder.onstop = async () => {
        audioStream.getTracks().forEach((t) => t.stop());
        setStream(null);
        setListening(false);
        recorderRef.current = null;

        const chunks = chunksRef.current;
        chunksRef.current = [];
        if (!chunks.length) return;
        const blob = new Blob(chunks, { type: recorder.mimeType });
        if (blob.size === 0) return;

        await uploadAndDispatch(
          blob,
          recorder.mimeType,
          sendCommand,
          setProcessing,
          t,
          maySend
        );
      };

      recorder.start(PIECE_MS);
      recorderRef.current = recorder;
      setStream(audioStream);
      setListening(true);
    } catch (e) {
      audioStream?.getTracks().forEach((track) => track.stop());
      if (mine.cancelled) return;
      console.error("Failed to start microphone:", e);
      showToast(t("chat_window.stt_mic_denied"), "error", { clear: true });
    } finally {
      if (openingRef.current === mine) {
        openingRef.current = null;
        setOpening(false);
      }
    }
  }, [sendCommand, stopListening, t]);

  return (
    <MicButton
      listening={listening}
      gettingReady={opening || (listening && !hears)}
      processing={processing}
      onStart={startListening}
      onStop={stopListening}
    />
  );
}

async function uploadAndDispatch(
  blob,
  mimeType,
  sendCommand,
  setProcessing,
  t,
  maySend
) {
  setProcessing(true);
  const extension = mimeType.includes("ogg") ? "ogg" : "webm";
  const { text, error } = await System.transcribeAudio(
    blob,
    `audio.${extension}`
  );
  setProcessing(false);

  if (error) {
    showToast(t("chat_window.stt_transcription_failed", { error }), "error", {
      clear: true,
    });
    return;
  }
  if (!text) return;

  // At once, or the words are lost when the page is replaced in this moment.
  flushSync(() =>
    sendCommand({
      text,
      // Asked only now, because another chat can be open by this time.
      autoSubmit: maySend(),
      writeMode: "append",
    })
  );
}
