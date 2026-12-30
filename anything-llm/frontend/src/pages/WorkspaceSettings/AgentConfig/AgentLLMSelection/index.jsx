import React, { useState } from "react";
import WorkspaceLLMItem from "../../ChatSettings/WorkspaceLLMSelection/WorkspaceLLMItem";
import { ALL_LLM_PROVIDERS } from "@/pages/GeneralSettings/LLMPreference";
import AgentModelSelection from "../AgentModelSelection";
import ProviderSearchMenu from "@/components/lib/ProviderSearchMenu";
import { useAutosaveForm } from "@/components/AutosaveForm";
import { withEmbeddedLemonade } from "@/components/LLMSelection/EmbeddedLemonadeOptions";
import Field from "../../Field";

const ENABLED_PROVIDERS = [
  "openai",
  "anthropic",
  "lmstudio",
  "ollama",
  "localai",
  "groq",
  "azure",
  "koboldcpp",
  "togetherai",
  "openrouter",
  "novita",
  "mistral",
  "perplexity",
  "textgenwebui",
  "generic-openai",
  "bedrock",
  "vertex",
  "fireworksai",
  "deepseek",
  "ppio",
  "litellm",
  "apipie",
  "xai",
  "nvidia-nim",
  "gemini",
  "moonshotai",
  "cometapi",
  "foundry",
  "zai",
  "giteeai",
  "cohere",
  "llmman",
  "privatemode",
  "sambanova",
  "lemonade",
  "omlx",
  "minimax",
  "cerebras",
];
const WARN_PERFORMANCE = [
  "lmstudio",
  "koboldcpp",
  "ollama",
  "localai",
  "textgenwebui",
  "llmman",
];

const LLM_DEFAULT = {
  name: "Same as this workspace",
  value: "none",
  logo: "/atlas-app-192.png",
  options: () => <React.Fragment />,
  description: "The usual choice. Skills use the model that also answers.",
  requiredConfig: [],
};

const LLMS = [
  LLM_DEFAULT,
  ...ALL_LLM_PROVIDERS.filter((llm) => ENABLED_PROVIDERS.includes(llm.value)),
];

export default function AgentLLMSelection({ settings, workspace }) {
  const [selectedLLM, setSelectedLLM] = useState(
    workspace?.agentProvider ?? "none"
  );
  const { markDirty, save } = useAutosaveForm();
  function updateLLMChoice(selection) {
    setSelectedLLM(selection);
    markDirty("agentProvider");
    markDirty("agentModel");
    // Other providers save once AgentModelSelection has loaded its models.
    if (selection === "none") save();
  }

  const llms = withEmbeddedLemonade(LLMS, settings, { after: "none" });
  const selectedLLMObject =
    llms.find((llm) => llm.value === selectedLLM) ?? LLM_DEFAULT;
  return (
    <>
      <Field
        group
        id="atlas-ws-agent-provider"
        name="agentProvider"
        label="Model for skills"
        help="With a skill, Atlas can do more than answer, such as search the web or make a file."
      >
        <div className="relative">
          <input type="hidden" name="agentProvider" value={selectedLLM} />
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
        {WARN_PERFORMANCE.includes(selectedLLM) && (
          <p className="atlas-notice">
            A small model on your own computer can be slow with skills, or skip
            a step.
          </p>
        )}
      </Field>
      {selectedLLM !== "none" && (
        <AgentModelSelection provider={selectedLLM} workspace={workspace} />
      )}
    </>
  );
}
