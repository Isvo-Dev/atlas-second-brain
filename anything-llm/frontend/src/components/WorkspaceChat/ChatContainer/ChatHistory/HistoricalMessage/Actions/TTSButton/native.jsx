import React, { useEffect, useRef, useState } from "react";
import { SpeakerHigh, PauseCircle } from "@phosphor-icons/react";
import messageToSpeech from "@/utils/chat/messageToSpeech";
import showToast from "@/utils/toast";
import { getVoiceRules } from "@/atlas/voice/voiceServer.js";
import {
  NO_LOCAL_VOICE,
  browserVoicesReady,
  giveVoice,
} from "@/atlas/voice/browserVoices.js";
import { textLanguage } from "@/atlas/voice/textLanguage.mjs";

export default function NativeTTSMessage({ chatId, message }) {
  const [speaking, setSpeaking] = useState(false);
  const [supported, setSupported] = useState(false);
  useEffect(() => {
    setSupported("speechSynthesis" in window);
  }, []);
  // Asked at each press: online AI can be turned off while the chat is open.
  const askingRef = useRef(false);
  const goneRef = useRef(false);
  useEffect(() => {
    goneRef.current = false;
    return () => {
      goneRef.current = true;
    };
  }, []);

  function endSpeechUtterance() {
    window.speechSynthesis?.cancel();
    setSpeaking(false);
    return;
  }

  async function speakMessage() {
    // if the user is pausing this particular message
    // while the synth is speaking we can end it.
    // If they are clicking another message's TTS
    // we need to ignore that until they pause the one that is playing.
    if (window.speechSynthesis.speaking && speaking) {
      endSpeechUtterance();
      return;
    }

    if (window.speechSynthesis.speaking && !speaking) return;
    if (askingRef.current) return;
    askingRef.current = true;
    const [{ onlineAi }] = await Promise.all([
      getVoiceRules(),
      browserVoicesReady(),
    ]);
    askingRef.current = false;
    if (goneRef.current || window.speechSynthesis.speaking) return;
    const text = messageToSpeech(message);
    const utterance = new SpeechSynthesisUtterance(text);
    const voices = window.speechSynthesis.getVoices();
    if (
      !giveVoice(utterance, voices, { onlineAi, language: textLanguage(text) })
    ) {
      showToast(NO_LOCAL_VOICE, "error", { clear: true });
      return;
    }
    utterance.addEventListener("end", endSpeechUtterance);
    window.speechSynthesis.speak(utterance);
    setSpeaking(true);
  }

  if (!supported) return null;
  return (
    <button
      type="button"
      onClick={speakMessage}
      data-auto-play-chat-id={chatId}
      className="atlas-menu-item"
    >
      {speaking ? (
        <PauseCircle size={18} aria-hidden="true" />
      ) : (
        <SpeakerHigh size={18} aria-hidden="true" />
      )}
      {speaking ? "Pause" : "Listen"}
    </button>
  );
}
