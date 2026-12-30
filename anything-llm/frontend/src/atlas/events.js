/** Lets any screen open "Add source"; the top banner does the work. */
export const ADD_SOURCE_EVENT = "atlas:add-source";

/** @param {"menu" | "file" | "video"} kind */
export function requestAddSource(kind = "menu") {
  window.dispatchEvent(new CustomEvent(ADD_SOURCE_EVENT, { detail: { kind } }));
}

/** The answer model or its provider was changed. */
export const ATLAS_MODEL_CHANGED_EVENT = "atlas:model-changed";

/** Asks the model menu of the open chat for OpenAI. It cancels the event when it is there. */
export const CHOOSE_OPENAI_EVENT = "atlas:choose-openai";

/** Attaches a source to the open chat of its own workspace. */
export const ASK_SOURCE_EVENT = "atlas:ask-source";
