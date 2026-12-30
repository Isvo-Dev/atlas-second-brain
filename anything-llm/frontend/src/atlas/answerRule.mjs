/**
 * Plain-word facts for the settings pages: which rule a workspace answers by,
 * which model answers, and where the text goes. Nothing here guesses.
 */

import { sentOnline } from "./modelChoice.mjs";

const RULES = {
  query: {
    label: "Only my sources",
    text: "Atlas answers only from the sources in this workspace. If it finds nothing there, it says so. It does not search the internet.",
  },
  chat: {
    label: "Sources + general knowledge",
    text: "Atlas looks in the sources first and may add what the AI model already knows. It does not search the internet.",
  },
  automatic: {
    label: "Automatic",
    text: "Atlas may add what the model already knows, and use its tools if the model can.",
  },
};

/** The first two labels are the same words as in the bar above the chat. */
export function answerRule(chatMode) {
  const id = String(chatMode || "")
    .trim()
    .toLowerCase();
  if (Object.hasOwn(RULES, id)) {
    return { id, onlySources: id === "query", ...RULES[id] };
  }
  return {
    id,
    onlySources: false,
    label: id ? `Other: ${chatMode}` : "Not set",
    text: "Answers are not limited to this workspace's sources. Open Answer settings to choose a rule.",
  };
}

/** The rules the bar offers, in order. A new rule for the bar is added here. */
export const BAR_RULES = ["query", "chat"].map(answerRule);

const PROVIDERS_BY_MODE = {
  "local-qwen": ["ollama"],
  "local-qwen-abliterated": ["ollama"],
  "openai-oauth": ["openai", "litellm"],
};

const OWN_HOSTS = ["localhost", "127.0.0.1", "[::1]", "host.docker.internal"];

function remoteHost(address) {
  if (!address) return null;
  try {
    const { hostname } = new URL(address);
    return OWN_HOSTS.includes(hostname) ? null : hostname;
  } catch {
    return String(address);
  }
}

/**
 * `setup` is `currentSetup` from the setup call, `system` the server's own keys.
 * The provider decides where text goes: the saved mode has a default and can be
 * out of date after a change on the provider page.
 * `mode` is the saved mode when it fits the provider, else null.
 * `cloud` is true, false, or null when it cannot be told.
 */
export function activeModelInfo(setup, system = null) {
  const provider = setup?.llmProvider;
  if (!provider) {
    return {
      known: false,
      name: null,
      mode: null,
      cloud: null,
      where:
        "Atlas could not read which model is active or where chat text goes.",
    };
  }

  const modeFits = Boolean(
    PROVIDERS_BY_MODE[setup.modelMode]?.includes(provider)
  );
  const name =
    (system?.LLMProvider === provider && system?.LLMModel) ||
    (modeFits && setup.activeModel) ||
    null;
  const info = { known: true, name, mode: modeFits ? setup.modelMode : null };

  if (provider === "ollama") {
    const host = remoteHost(system?.OllamaLLMBasePath);
    if (/[:-]cloud$/.test(name || "")) {
      return {
        ...info,
        cloud: true,
        where: "This is an online model. Chat text is sent to its provider.",
      };
    }
    if (host) {
      return {
        ...info,
        cloud: null,
        where: `Chat text is sent to the model server at ${host}.`,
      };
    }
    return {
      ...info,
      cloud: false,
      where: "Chat text stays on this computer.",
    };
  }
  if (provider === "openai") {
    return {
      ...info,
      cloud: true,
      where: `What is sent to OpenAI: ${sentOnline()}.`,
    };
  }
  if (provider === "litellm" && modeFits) {
    return {
      ...info,
      cloud: true,
      where: `What is sent to OpenAI: ${sentOnline()}. It passes through a gateway on this computer first.`,
    };
  }
  return {
    ...info,
    cloud: null,
    where: `Chat text goes to the provider "${provider}". Atlas cannot tell from here if that is on this computer.`,
  };
}

/**
 * The model that answers in one workspace. A workspace can have its own
 * provider and model, which then replace the ones for all of Atlas.
 */
export function workspaceModelInfo(setup, system, workspace) {
  const provider = workspace?.chatProvider || setup?.llmProvider;
  const ownModel = workspace?.chatModel || null;
  const own = Boolean(workspace?.chatProvider || ownModel);
  const info = own
    ? activeModelInfo(
        { ...setup, llmProvider: provider },
        ownModel
          ? { ...system, LLMProvider: provider, LLMModel: ownModel }
          : system
      )
    : activeModelInfo(setup, system);
  return { ...info, own, provider: provider || null };
}

/** True when applying `choice` ({ mode, provider, model }) would change nothing. */
export function isActiveChoice(setup, system, choice) {
  const { name, mode } = activeModelInfo(setup, system);
  return Boolean(
    name &&
      mode === choice.mode &&
      setup.llmProvider === choice.provider &&
      name === choice.model
  );
}
