import { useLayoutEffect, useRef, useState } from "react";
import { CaretUp, Check, GearSix, Waveform } from "@phosphor-icons/react";
import { Link } from "react-router-dom";
import paths from "@/utils/paths";
import AnchoredMenu from "@/components/WorkspaceChat/ChatContainer/AnchoredMenu";
import { useAtlas } from "@/atlas/AtlasContext";
import { whereText } from "./panelText.mjs";
import { useVoicePanel } from "./voicePanel.js";
import { VOICE_BUTTON_ID, focusVoiceButton } from "./VoiceStrip";

const MENU_ID = "atlas-voice-menu";

/** Turns the spoken conversation on and off, beside Send. While it is on, a small menu holds the few choices for it. */
export default function VoiceButton() {
  const { voiceOffered, voiceModeOpen, setVoiceModeOpen } = useAtlas();
  const panel = useVoicePanel();
  if (!voiceOffered) return null;

  return (
    <>
      {panel && <VoiceOptions panel={panel} />}
      <button
        id={VOICE_BUTTON_ID}
        type="button"
        className="atlas-btn atlas-btn-quiet atlas-speak-btn atlas-voice-btn"
        aria-label="Talk with Atlas"
        aria-pressed={voiceModeOpen}
        title={
          voiceModeOpen
            ? "Turn voice off (Ctrl+Shift+V)"
            : "Talk with Atlas and hear its answers (Ctrl+Shift+V)"
        }
        onClick={() => setVoiceModeOpen(!voiceModeOpen)}
        data-testid="atlas-voice-btn"
      >
        <Waveform
          size={18}
          weight={voiceModeOpen ? "bold" : "regular"}
          aria-hidden="true"
        />
        <span className="atlas-composer-label">Talk</span>
      </button>
    </>
  );
}

function VoiceOptions({ panel }) {
  const { status, keep, online, actions } = panel;
  const buttonRef = useRef(null);
  const [open, setOpen] = useState(false);

  // Voice was turned off with the focus here or in the menu.
  useLayoutEffect(() => {
    const button = buttonRef.current;
    return () => {
      const focused = document.activeElement;
      if (focused === button || focused?.closest(`#${MENU_ID}`))
        focusVoiceButton();
    };
  }, []);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="atlas-btn atlas-btn-quiet atlas-icon-btn"
        aria-label="Voice options"
        title="Voice options"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <CaretUp size={16} aria-hidden="true" />
      </button>
      {open && (
        <AnchoredMenu
          anchorRef={buttonRef}
          label="Voice options"
          onClose={() => setOpen(false)}
          id={MENU_ID}
          data-testid="atlas-voice-menu"
        >
          <button
            type="button"
            className="atlas-menu-item"
            aria-pressed={keep}
            onClick={() => actions.keep(!keep)}
          >
            <Check
              size={18}
              aria-hidden="true"
              style={{ visibility: keep ? "visible" : "hidden" }}
            />
            Listen again after each answer
          </button>
          <Link
            to={paths.settings.audioPreference()}
            className="atlas-menu-item"
          >
            <GearSix size={18} aria-hidden="true" />
            Voice settings
          </Link>
          {status && !status.failed && (
            <p className="atlas-menu-note atlas-menu-last">
              {whereText(online, status)}
            </p>
          )}
        </AnchoredMenu>
      )}
    </>
  );
}
