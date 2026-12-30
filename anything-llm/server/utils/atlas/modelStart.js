const { setTimeout: pause } = require("node:timers/promises");
const { isOnline } = require("./onlineAi");
const { assertRoom, isOther } = require("./otherOllama");

// What Ollama answers when the program that runs a model stops while it loads.
const START_FAILED =
  /(llama-server|llama runner) process has terminated|model failed to load/i;
// What Ollama answers to a picture when the model reads only text.
const NO_PICTURES = /image input is not supported/i;
// What Ollama answers when it cannot open a picture.
const BAD_PICTURE =
  /failed to (load|decode|process) image|unable to (load|decode) image|invalid image/i;
// The memory of this computer is too full for the model. Trying again does not help.
const NO_ROOM = /unable to allocate|failed to allocate/i;
const PAUSE_MS = 2000;

/** The message is for the person. The technical text is in the log. */
class LocalModelError extends Error {}

class ModelStartError extends LocalModelError {
  constructor() {
    super(
      "The model could not start. Ask again in a moment. If it happens again, close other programs that use the graphics card, such as games or video editors."
    );
    this.name = "ModelStartError";
  }
}

class NoRoomError extends LocalModelError {
  constructor(room = null) {
    super(
      room?.canFit === false
        ? `${room.cardUnknown ? "Atlas could not read the graphics card of this computer, so it does not load a model of" : "This model is too large for this computer:"} ${room.sizeGb} GB. Choose another model under the model button.`
        : `There is not enough free memory for this model${room ? `: it needs about ${room.needsGb} GB, and about ${room.freeGb} GB are free` : ""}. Close other programs, or choose another model under the model button.`
    );
    this.name = "NoRoomError";
  }
}

/** Pictures from earlier in the chat are sent again with every question. */
const textOnlyMessage = ({ earlier }) =>
  earlier
    ? "This model reads only text, and there is a picture earlier in this chat. Choose another model, or ask in a new chat."
    : "This model reads only text. Choose another model, or ask without the picture.";

class TextOnlyModelError extends LocalModelError {
  constructor(messages) {
    const asked = messages.findLast(({ role }) => role === "user");
    super(textOnlyMessage({ earlier: !asked?.images?.length }));
    this.name = "TextOnlyModelError";
  }
}

/** The picture of this question, or one from earlier in the chat, cannot be read. */
class PictureUnreadableError extends LocalModelError {
  constructor(messages, why, next) {
    const asked = messages.findLast(({ role }) => role === "user");
    super(
      asked?.images?.length
        ? `Atlas could not read this picture. ${why} ${next}`
        : `Atlas could not read a picture from earlier in this chat. ${why} Ask in a new chat.`
    );
    this.name = "PictureUnreadableError";
  }
}

/** Ollama itself is silent. This is not the same as a model that is missing. */
class NoAnswerError extends LocalModelError {
  constructor() {
    super(
      "The program that runs your models (Ollama) does not answer. Start it, or wait a moment, and try again."
    );
    this.name = "NoAnswerError";
  }
}

const messagesOf = (options) => JSON.parse(options.body).messages;

/** Ollama breaks the connection when a picture is too large for it, and goes on running. */
async function whyNoAnswer(url, options) {
  const messages = messagesOf(options);
  if (messages.some(({ images }) => images?.length)) {
    const runs = await fetch(new URL("/api/version", url), {
      signal: AbortSignal.timeout(5000),
    }).then(
      ({ ok }) => ok,
      () => false
    );
    if (runs)
      return new PictureUnreadableError(
        messages,
        "It is probably too large.",
        "Make it smaller, for example 2000 pixels wide, and attach it again."
      );
  }
  return new NoAnswerError();
}

/** Stops with a plain sentence when the model cannot read a picture. */
async function refusePictures(response, options) {
  if (response.ok) return;
  const text = await response.clone().text();
  if (NO_PICTURES.test(text)) {
    console.error("[Atlas] The model reads only text:", text);
    throw new TextOnlyModelError(messagesOf(options));
  }
  if (BAD_PICTURE.test(text)) {
    console.error("[Atlas] A picture could not be read:", text);
    throw new PictureUnreadableError(
      messagesOf(options),
      "It is damaged, or its type does not fit.",
      "Save it as PNG or JPG and attach it again."
    );
  }
}

/** What went wrong, or null when it is not a model that failed to start. */
async function startFailure(response) {
  // Ollama gives this status only before the first word of an answer.
  if (response.status !== 500) return null;
  const text = await response.clone().text();
  if (NO_ROOM.test(text)) {
    console.error("[Atlas] Not enough memory for the model:", text);
    throw new NoRoomError();
  }
  return START_FAILED.test(text) ? text : null;
}

function runsHere(url, options) {
  const { model } = JSON.parse(options.body);
  return !isOnline("chat", { provider: "ollama", model, address: url });
}

/**
 * Asks a local model once more when it fails to start. The first start after
 * a while can fail on the graphics card and work a moment later.
 * A picture that the model cannot read is not tried again.
 * @param {typeof fetch} request
 * @returns {typeof fetch}
 */
function withModelStart(send) {
  return async (url, options) => {
    if (!String(url).endsWith("/api/chat") || !runsHere(url, options))
      return send(url, options);
    // Its models can be large, so they are not loaded into a full memory.
    const other = isOther(url);
    if (other) await assertRoom(JSON.parse(options.body).model);
    const request = (...args) =>
      send(...args).catch(async (error) => {
        // Stop, or a yes to online AI that was taken back, is not a silent program.
        if (options.signal?.aborted || error?.message !== "fetch failed")
          throw error;
        console.error("[Atlas] Ollama did not answer:", error.cause ?? error);
        throw await whyNoAnswer(url, options);
      });
    const response = await request(url, options);

    await refusePictures(response, options);
    const first = await startFailure(response);
    if (!first) return response;
    if (other) {
      console.error("[Atlas] The model did not start:", first);
      throw new ModelStartError();
    }
    console.error("[Atlas] The model did not start, trying once more:", first);
    await pause(PAUSE_MS, null, { signal: options.signal });

    const again = await request(url, options);
    await refusePictures(again, options);
    const second = await startFailure(again);
    if (!second) return again;
    console.error("[Atlas] The model did not start again:", second);
    throw new ModelStartError();
  };
}

module.exports = {
  LocalModelError,
  NoAnswerError,
  NoRoomError,
  textOnlyMessage,
  withModelStart,
};
