import React from "react";
import { Crosshair } from "@phosphor-icons/react";
import { Tooltip } from "react-tooltip";
import { useAtlas } from "@/atlas/AtlasContext";
import SettingsButton from "../SettingsButton";

// Kept exported for compatibility with any stock Admin Footer customization views.
export const ICON_COMPONENTS = {};

/** The bottom of the sidebar: Feedback and Settings, each with its name. */
export default function Footer() {
  const { feedbackMode, setFeedbackMode } = useAtlas();

  return (
    <div className="atlas-footer" data-testid="atlas-sidebar-footer">
      <button
        type="button"
        onClick={() => setFeedbackMode((prev) => !prev)}
        aria-label="Leave feedback"
        aria-pressed={Boolean(feedbackMode)}
        data-testid="atlas-footer-feedback"
        data-tooltip-id="footer-item"
        data-tooltip-content={
          feedbackMode
            ? "Stop giving feedback (Esc)"
            : "Click anything on the screen to report a problem or idea"
        }
        className="atlas-footer-item"
      >
        <Crosshair size={20} weight={feedbackMode ? "fill" : "bold"} />
        <span>Feedback</span>
      </button>
      <SettingsButton />
      <Tooltip
        id="footer-item"
        place="top"
        delayShow={300}
        className="tooltip !text-xs z-99"
      />
    </div>
  );
}
