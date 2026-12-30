import { useEffect, useLayoutEffect, useRef } from "react";
import { Microphone, PaperPlaneTilt, StopCircle } from "@phosphor-icons/react";
import { Link } from "react-router-dom";
import paths from "@/utils/paths";
import VoiceOrb from "./VoiceOrb";
import { hintText, onlineText, spokenText } from "./panelText.mjs";
import { addBox, orbRef, useVoicePanel } from "./voicePanel.js";

export const VOICE_BUTTON_ID = "atlas-voice-btn";

/** When voice goes off, the place on the page goes back to its button. */
export const focusVoiceButton = () =>
  document.getElementById(VOICE_BUTTON_ID)?.focus();

/** The spoken conversation inside the message box: one line, and only while voice is on. */
export default function VoiceStrip() {
  const panel = useVoicePanel();
  useEffect(addBox, []);
  if (!panel) return null;
  return <OpenStrip panel={panel} />;
}

function OpenStrip({ panel }) {
  const stripRef = useRef(null);

  // On the button, Space would turn voice off again instead of talking.
  useEffect(() => {
    if (document.activeElement?.id === VOICE_BUTTON_ID)
      stripRef.current.focus();
  }, []);

  useLayoutEffect(() => {
    const strip = stripRef.current;
    return () => {
      if (strip.contains(document.activeElement)) focusVoiceButton();
    };
  }, []);

  return (
    <section
      ref={stripRef}
      tabIndex={-1}
      // The pressed button is often gone afterwards. From here, Space and Tab go on.
      onClick={() => stripRef.current?.focus()}
      className="atlas-voice-strip"
      aria-label="Voice conversation"
      data-testid="atlas-voice-strip"
    >
      <Content {...panel} />
    </section>
  );
}

function Content({ status, view, online, actions, setup }) {
  if (!status)
    return (
      <p className="atlas-voice-hint" role="status">
        Getting ready to listen…
      </p>
    );
  if (setup.length > 0)
    return setup.map((step) => <Step key={step.text} {...step} />);

  const { phase, opening, talking, problem } = view;
  const active = phase !== "ready" || opening;
  const leaves = onlineText(online, status);
  const spoken = problem ? null : spokenText(view);
  return (
    <>
      <VoiceOrb phase={phase} opening={opening} orbRef={orbRef} />
      {problem ? (
        <p className="atlas-voice-hint is-problem" role="alert">
          {problem}
        </p>
      ) : (
        <div className="atlas-voice-words">
          {spoken && (
            <p className="atlas-voice-spoken" data-testid="atlas-voice-spoken">
              <strong>{spoken.who}:</strong> {spoken.text}
            </p>
          )}
          <p className="atlas-voice-hint">{hintText(view)}</p>
        </div>
      )}
      <div className="atlas-voice-actions">
        {(phase === "speaking" || !active) && (
          <button type="button" className="atlas-btn" onClick={actions.talk}>
            <Microphone size={16} aria-hidden="true" />
            Talk
          </button>
        )}
        {talking && (
          <button type="button" className="atlas-btn" onClick={actions.finish}>
            <PaperPlaneTilt size={16} aria-hidden="true" />
            Send now
          </button>
        )}
        {active && (
          <button type="button" className="atlas-btn" onClick={actions.stop}>
            <StopCircle size={16} aria-hidden="true" />
            Stop
          </button>
        )}
      </div>
      {leaves && <p className="atlas-voice-leaves">{leaves}</p>}
    </>
  );
}

/** Something to choose or to set up before voice works. */
function Step({ text, label, onChoose, settings }) {
  return (
    <div className="atlas-voice-step">
      <p>{text}</p>
      {onChoose && (
        <button type="button" className="atlas-btn" onClick={onChoose}>
          {label}
        </button>
      )}
      {settings && (
        <Link to={paths.settings.audioPreference()} className="atlas-btn">
          Voice settings
        </Link>
      )}
    </div>
  );
}
