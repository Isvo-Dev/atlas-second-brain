import { useEffect, useState, useRef } from "react";
import { SpeakerHigh, PauseCircle, CircleNotch } from "@phosphor-icons/react";
import Workspace from "@/models/workspace";
import showToast from "@/utils/toast";
import { getVoiceRules } from "@/atlas/voice/voiceServer.js";
import playPcmStream from "./pcmStream";

export default function AsyncTTSMessage({ slug, chatId }) {
  const playerRef = useRef(null);
  const streamRef = useRef(null);
  const [speaking, setSpeaking] = useState(false);
  const [loading, setLoading] = useState(false);
  const [audioSrc, setAudioSrc] = useState(null);
  const [autoPlay, setAutoPlay] = useState(true);

  function stopStream() {
    if (!streamRef.current) return;
    streamRef.current.controller.abort();
    streamRef.current.context.close();
    streamRef.current = null;
    setSpeaking(false);
    setLoading(false);
  }

  function speakMessage() {
    if (speaking || loading) {
      stopStream();
      playerRef?.current?.pause();
      return;
    }
    if (audioSrc) {
      playerRef.current.play();
      return;
    }

    // Made inside the click so the browser lets it play audio later on.
    const session = {
      controller: new AbortController(),
      context: new AudioContext(),
    };
    streamRef.current = session;
    setLoading(true);
    Workspace.ttsMessage(slug, chatId, session.controller.signal)
      .then(async (audio) => {
        if (streamRef.current !== session) return;
        if (!audio)
          throw new Error("Failed to load or play TTS message response.");
        if (audio.url) {
          stopStream();
          setAudioSrc(audio.url);
          return;
        }

        setAutoPlay(false);
        const wav = await playPcmStream({
          context: session.context,
          stream: audio.stream,
          sampleRate: audio.sampleRate,
          signal: session.controller.signal,
          onStart: () => {
            setLoading(false);
            setSpeaking(true);
          },
        });
        if (streamRef.current !== session) return;
        stopStream();
        setAudioSrc(URL.createObjectURL(wav));
      })
      .catch(async (e) => {
        if (streamRef.current !== session) return;
        stopStream();
        // The server sends nothing to an online voice while online AI is off, and says why.
        const { refused } = await getVoiceRules();
        showToast(refused || e.message, "error", { clear: true });
      });
  }

  useEffect(() => {
    function setupPlayer() {
      if (!playerRef?.current) return;
      playerRef.current.addEventListener("play", () => {
        setSpeaking(true);
      });

      playerRef.current.addEventListener("pause", () => {
        playerRef.current.currentTime = 0;
        setSpeaking(false);
      });
    }
    setupPlayer();
    return () => stopStream();
  }, []);

  if (!chatId) return null;
  return (
    <button
      type="button"
      onClick={speakMessage}
      data-auto-play-chat-id={chatId}
      className="atlas-menu-item"
    >
      {speaking ? (
        <PauseCircle size={18} aria-hidden="true" />
      ) : loading ? (
        <CircleNotch size={18} className="animate-spin" aria-hidden="true" />
      ) : (
        <SpeakerHigh size={18} aria-hidden="true" />
      )}
      {speaking ? "Pause" : "Listen"}
      <audio
        ref={playerRef}
        hidden={true}
        src={audioSrc}
        autoPlay={autoPlay}
        controls={false}
      />
    </button>
  );
}
