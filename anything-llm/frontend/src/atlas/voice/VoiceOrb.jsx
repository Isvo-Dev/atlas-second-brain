import "./voice.css";

const WORDS = {
  ready: "Ready",
  listening: "Listening",
  thinking: "Thinking",
  speaking: "Speaking",
};

/**
 * Shows what Atlas is doing in a spoken conversation, by shape, colour and words.
 * While listening, the parent sets --voice-level (0 to 1) on orbRef's element, so that a sound does not render the window again.
 */
export default function VoiceOrb({ phase = "ready", opening, orbRef }) {
  return (
    <div className="atlas-orb-row">
      <span ref={orbRef} className="atlas-orb" data-phase={phase} aria-hidden>
        <i />
        <i />
        <i />
      </span>
      <span className="atlas-orb-word" role="status">
        {opening ? "Getting ready" : WORDS[phase]}
      </span>
    </div>
  );
}
