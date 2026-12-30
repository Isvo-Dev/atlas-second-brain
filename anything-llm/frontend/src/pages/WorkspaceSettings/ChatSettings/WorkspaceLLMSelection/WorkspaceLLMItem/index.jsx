// This component differs from the main LLMItem in that it shows if a provider is
// "ready for use" and if not - will then highjack the click handler to show a dialog
// of the provider options that must be saved to continue.
import { useState } from "react";
import ProviderSetup from "../../../ProviderSetup";

const NO_SETTINGS_NEEDED = ["default", "none"];

export default function WorkspaceLLMItem({ llm, settings, checked, onSelect }) {
  const [settingUp, setSettingUp] = useState(false);
  const { name, value, logo, description } = llm;

  function handleProviderSelection() {
    // Determine if provider needs additional setup because its minimum required keys are
    // not yet set in settings.
    const requiresAdditionalSetup =
      !checked && (llm.requiredConfig || []).some((key) => !settings[key]);
    if (requiresAdditionalSetup) setSettingUp(true);
    else onSelect();
  }

  // ProviderSearchMenu presses the first element when Enter is used in its search.
  return (
    <>
      <button
        type="button"
        className="atlas-ws-provider"
        aria-pressed={checked}
        onClick={handleProviderSelection}
      >
        <img src={logo} alt="" className="w-10 h-10 rounded-md" />
        <span>
          <span className="atlas-ws-label">{name}</span>
          <span className="atlas-help">{description}</span>
        </span>
      </button>
      {checked && !NO_SETTINGS_NEEDED.includes(value) && (
        <button
          type="button"
          className="atlas-btn atlas-ws-provider-details"
          onClick={() => setSettingUp(true)}
        >
          Change its details
        </button>
      )}
      {settingUp && (
        <ProviderSetup
          llm={llm}
          onClose={() => setSettingUp(false)}
          onSaved={onSelect}
        />
      )}
    </>
  );
}
