import { useCallback, useEffect } from "react";
import { Microphone, CircleNotch } from "@phosphor-icons/react";
import { Tooltip } from "react-tooltip";
import { PROMPT_INPUT_EVENT } from "../../../PromptInput";

/**
 * Shared microphone button for all speech-to-text providers. Owns the Ctrl+M
 * shortcut and the PROMPT_INPUT_EVENT listener so each provider only has to
 * implement start/stop.
 * @param {Object} props - The component props
 * @param {boolean} props.listening - Whether the provider is actively listening
 * @param {boolean} [props.gettingReady] - Whether it was started, but no sound arrives yet
 * @param {boolean} [props.processing] - Whether a transcription request is in flight
 * @param {() => void} props.onStart - Called to begin listening
 * @param {() => void} props.onStop - Called to end listening
 * @returns {React.ReactElement} The MicButton component
 */
export default function MicButton({
  listening,
  gettingReady = false,
  processing = false,
  onStart,
  onStop,
}) {
  const toggle = useCallback(() => {
    if (processing) return;
    if (listening) onStop();
    else onStart();
  }, [listening, processing, onStart, onStop]);

  useEffect(() => {
    const onKey = (event) => {
      // CTRL + m on Mac and Windows to toggle STT listening
      if (event.ctrlKey && event.keyCode === 77) toggle();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [toggle]);

  useEffect(() => {
    const onPromptUpdate = (e) => {
      if (!e?.detail && listening) onStop();
    };
    window.addEventListener(PROMPT_INPUT_EVENT, onPromptUpdate);
    return () => window.removeEventListener(PROMPT_INPUT_EVENT, onPromptUpdate);
  }, [listening, onStop]);

  const active = listening || processing;
  const now = gettingReady ? "Getting ready…" : listening ? "Listening" : "";
  return (
    <>
      <button
        type="button"
        data-tooltip-id="tooltip-microphone-btn"
        data-tooltip-content={
          now || "Atlas writes down what you say (Ctrl + M)"
        }
        aria-label="Dictate"
        aria-pressed={active}
        data-dictating={active}
        onClick={toggle}
        className="atlas-btn atlas-btn-quiet atlas-speak-btn"
      >
        {processing || gettingReady ? (
          <CircleNotch size={18} weight="bold" className="animate-spin" />
        ) : (
          <Microphone
            size={18}
            weight={listening ? "fill" : "regular"}
            className={listening ? "animate-pulse-glow" : ""}
          />
        )}
        <span className="atlas-composer-label">Dictate</span>
      </button>
      <span role="status" className="sr-only">
        {now}
      </span>
      <Tooltip
        id="tooltip-microphone-btn"
        place="top"
        delayShow={300}
        className="tooltip !text-xs z-99"
      />
    </>
  );
}
