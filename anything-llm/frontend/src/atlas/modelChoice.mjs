import { activeModelInfo } from "./answerRule.mjs";

/** The three choices, in the order they are shown, with the same words everywhere. */
export const CHOICES = [
  {
    id: "local-qwen",
    name: "Local model",
    short: "Local",
    good: "Private and free. It works without internet.",
    limit:
      "Smaller than an online model, so check its answers to hard questions.",
  },
  {
    id: "local-qwen-abliterated",
    name: "Without refusals",
    short: "No refusals",
    good: "Answers questions that other models decline. Also private and free.",
    limit: "Its safety limits are removed (abliterated). Check its facts.",
  },
  {
    id: "openai-oauth",
    name: "OpenAI",
    short: "OpenAI",
    good: "Strongest for hard work, such as comparing long reports.",
    limit:
      "Needs your own key and costs money. Your question, the passages found with their file names, the earlier questions, answers and pictures of the chat, the answer instructions of the workspace and memories in use leave this computer.",
  },
];
export const choiceText = (id) => CHOICES.find((choice) => choice.id === id);

/** What an answer by an online model sends out. Every place says it in these words. */
export const sentOnline = (chat = "the chat") =>
  `your questions, the passages that Atlas finds with their file names, the earlier questions and answers of ${chat} with any pictures in it, the answer instructions of the workspace if it has any, and memories in use`;

/** Where the microphone button and Listen go while online AI is on. Every place says it in these words. */
export const VOICE_ONLINE =
  "The microphone button and Listen then use your browser, which can send the sound or the text to its maker.";

/** A key as it was meant: copied text can bring spaces and quotes along. */
export const cleanKey = (typed) =>
  typed.replace(
    /^[\s"'`\u2018-\u201f\u00ab\u00bb\u200b\ufeff]+|[\s"'`\u2018-\u201f\u00ab\u00bb\u200b\ufeff]+$/g,
    ""
  );

/** The name of a model without the address it came from. */
export const modelName = (tag) =>
  /^hf\.co\//.test(tag ?? "")
    ? tag
        .split("/")
        .at(-1)
        .replace(/(-GGUF)?(:[^:]*)?$/i, "")
    : tag;

/** What a local model asks of the computer, or why the one that is here is not used. */
export function memoryNote(option) {
  if (option?.memoryGb)
    return `It needs about ${option.memoryGb} GB of free memory.`;
  if (option?.tooLarge?.cardUnknown)
    return `You have ${modelName(option.tooLarge.name)} (${option.tooLarge.sizeGb} GB). Atlas could not read the graphics card, so it does not load a model that large.`;
  if (option?.tooLarge)
    return `You have ${modelName(option.tooLarge.name)}, but it is too large for this computer (${option.tooLarge.sizeGb} GB).`;
  return null;
}

// The current OpenAI models, strongest first.
const OPENAI_MODELS = [
  ["gpt-6.3-astra", "strongest, costs most"],
  ["gpt-6.2-sol", "good for most work"],
  ["gpt-6.1-terra", "fast, costs less"],
  ["gpt-6-luna", "simple questions, costs least"],
];
export const DEFAULT_OPENAI_MODEL = "gpt-6.2-sol";

/** The models to choose from, with the one that is set now. */
export const openAiModels = (current) =>
  !current || OPENAI_MODELS.some(([id]) => id === current)
    ? OPENAI_MODELS
    : [...OPENAI_MODELS, [current, "set now"]];

// Download sizes in GB, as the model library gives them.
const DOWNLOAD_GB = {
  "qwen3:1.7b": 1.4,
  "qwen3:4b-instruct": 2.5,
  "qwen3:8b": 5.2,
  "huihui_ai/qwen3-abliterated:4b": 2.5,
  "bge-m3:latest": 1.2,
  "qwen3-vl:4b": 3.3,
};

/** What a person agrees to before a model is downloaded. */
export function downloadQuestion(tags) {
  const models = tags.map((tag) =>
    DOWNLOAD_GB[tag]
      ? `${tag} (about ${DOWNLOAD_GB[tag]} GB)`
      : `${tag} (size not known)`
  );
  return `Download ${models.join(" and ")} to this computer?`;
}

/**
 * One choice of the setup call as it really is. While it is in use, `model` is
 * the model that answers, and `suggested` the one Atlas would pick instead.
 * `missing` are the models to install before the choice works.
 */
export function modelChoice(option, recs, system = null) {
  const missing = option?.missingModels ?? [];
  const picked = option?.chatModel;
  const active = activeModelInfo(recs?.currentSetup, system);
  const inUse = Boolean(option) && active.mode === option.id;
  if (!inUse || option.cloud || !active.name || active.name === picked)
    return {
      inUse,
      model: picked,
      missing,
      suggested: (inUse && option?.betterModel) || null,
    };

  const installed = recs.installedModels ?? [];
  const gone =
    recs.ollamaReachable &&
    recs.allowlistedModels?.includes(active.name) &&
    ![active.name, `${active.name}:latest`].some((tag) =>
      installed.includes(tag)
    );
  return {
    inUse,
    model: active.name,
    missing: [
      ...(gone ? [active.name] : []),
      ...missing.filter((tag) => tag !== picked),
    ],
    suggested: option.betterModel ?? picked,
  };
}
