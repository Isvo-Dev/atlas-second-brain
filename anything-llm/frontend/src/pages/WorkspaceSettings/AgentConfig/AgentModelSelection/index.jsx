import ModelSelect from "../../ModelSelect";

/**
 * These models do NOT support function calling
 * or do not support system prompts
 * and therefore are not supported for agents.
 * @param {string} provider - The AI provider.
 * @param {string} model - The model name.
 * @returns {boolean} Whether the model is supported for agents.
 */
function supportedModel(provider, model = "") {
  if (provider === "openai") {
    return (
      [
        "gpt-3.5-turbo-0301",
        "gpt-4-turbo-2024-04-09",
        "gpt-4-turbo",
        "o1-preview",
        "o1-preview-2024-09-12",
        "o1-mini",
        "o1-mini-2024-09-12",
        "o3-mini",
        "o3-mini-2025-01-31",
      ].includes(model) === false
    );
  }

  return true;
}

export default function AgentModelSelection({ provider, workspace }) {
  return (
    <ModelSelect
      name="agentModel"
      help="The model that works with the skills in this workspace."
      provider={provider}
      // A saved model belongs to the saved provider only.
      value={
        provider === workspace?.agentProvider ? workspace.agentModel : undefined
      }
      supports={(model) => supportedModel(provider, model)}
      withoutList={
        <p className="atlas-help">
          You cannot choose a model here for this provider. Skills use the model
          of this workspace, or the one from Settings &gt; Models.
        </p>
      }
    />
  );
}
