import React, { useState } from "react";
import WorkspaceLLMItem from "./WorkspaceLLMItem";
import { ALL_LLM_PROVIDERS } from "@/pages/GeneralSettings/LLMPreference";
import RouterSelection from "./RouterSelection";
import ProviderSearchMenu from "@/components/lib/ProviderSearchMenu";
import { useAutosaveForm } from "@/components/AutosaveForm";
import { withEmbeddedLemonade } from "@/components/LLMSelection/EmbeddedLemonadeOptions";
import Field from "../../Field";
import ModelSelect from "../../ModelSelect";

const MODEL_HELP = "The model that answers in this workspace.";

// Some providers do not support model selection via /models.
// In that case we allow the user to enter the model name manually and hope they
// type it correctly.
const FREE_FORM_LLM_SELECTION = ["azure"];

const LLM_DEFAULT = {
  name: "Same as the rest of Atlas",
  value: "default",
  logo: "/atlas-app-192.png",
  options: () => <React.Fragment />,
  description: "The usual choice. Uses the model from Settings > Models.",
  requiredConfig: [],
};

const LLMS = [LLM_DEFAULT, ...ALL_LLM_PROVIDERS];

export default function WorkspaceLLMSelection({ settings, workspace }) {
  const [selectedLLM, setSelectedLLM] = useState(
    workspace?.chatProvider ?? "default"
  );
  const { markDirty, save } = useAutosaveForm();
  function updateLLMChoice(selection) {
    setSelectedLLM(selection);
    markDirty("chatProvider");
    markDirty("chatModel");
    // Every other provider saves once its model/router picker is ready, see ModelSelector.
    if (selection === "default") save();
  }

  const llms = withEmbeddedLemonade(LLMS, settings, { after: "default" });
  const selectedLLMObject =
    llms.find((llm) => llm.value === selectedLLM) ?? LLM_DEFAULT;

  return (
    <>
      <Field
        group
        id="atlas-ws-provider"
        name="chatProvider"
        label="Model for this workspace"
        help="Change this only if this workspace needs another model than the rest of Atlas."
      >
        <div className="relative">
          <input type="hidden" name="chatProvider" value={selectedLLM} />
          <ProviderSearchMenu
            items={llms}
            selected={selectedLLMObject}
            placeholder="Search"
            renderItem={(llm, close) => (
              <WorkspaceLLMItem
                llm={llm}
                settings={settings}
                checked={selectedLLM === llm.value}
                onSelect={() => {
                  if (selectedLLM !== llm.value) updateLLMChoice(llm.value);
                  close();
                }}
              />
            )}
          />
        </div>
      </Field>
      <ModelSelector selectedLLM={selectedLLM} workspace={workspace} />
    </>
  );
}

function ModelSelector({ selectedLLM, workspace }) {
  if (selectedLLM === "default") return null;
  if (selectedLLM === "anythingllm-router")
    return <RouterSelection workspace={workspace} />;

  // A saved model belongs to the saved provider only.
  const model =
    selectedLLM === workspace?.chatProvider ? workspace.chatModel : undefined;
  if (FREE_FORM_LLM_SELECTION.includes(selectedLLM))
    return <FreeFormLLMInput model={model} />;

  return (
    <ModelSelect
      name="chatModel"
      help={MODEL_HELP}
      provider={selectedLLM}
      value={model}
    />
  );
}

function FreeFormLLMInput({ model }) {
  return (
    <Field
      id="atlas-ws-chatModel"
      name="chatModel"
      label="Model"
      help={`${MODEL_HELP} Type its name exactly as the provider writes it.`}
    >
      <input
        id="atlas-ws-chatModel"
        type="text"
        name="chatModel"
        defaultValue={model ?? ""}
        className="atlas-input atlas-ws-short"
        aria-describedby="atlas-ws-chatModel-help"
      />
    </Field>
  );
}
