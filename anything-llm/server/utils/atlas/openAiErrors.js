/**
 * What OpenAI answers when something is wrong, in plain words. Its own text can
 * hold a part of the key, so that text goes neither to the person nor to the log.
 */
class OpenAiProblem extends Error {
  constructor(message) {
    super(message);
    this.name = "OpenAiProblem";
  }
}

const hideKeys = (text) =>
  String(text ?? "").replace(/sk-[^\s'",.]+/g, "[key hidden]");

/** @returns {Error} the error for the person */
function plainOpenAiError(error, model = "this model") {
  if (error instanceof OpenAiProblem || error?.name === "OnlineAiOffError")
    return error;
  // Stop was pressed. That is not a problem of OpenAI.
  if (error?.name === "AbortError" || error?.name === "APIUserAbortError")
    return error;
  const status = error?.status;
  const code = error?.code ?? error?.error?.code ?? null;
  // Online AI was turned off in the middle, and the sentence says so already.
  if (/^Online AI is off/.test(error?.error?.message ?? ""))
    return new OpenAiProblem(error.error.message);

  console.error(
    `[Atlas] OpenAI: status ${status ?? "none"}, code ${hideKeys(code ?? "none")}`
  );
  if (status === 401)
    return new OpenAiProblem(
      "OpenAI does not accept this key. Check that you copied all of it and that it is still active at OpenAI, then enter it again under the model button."
    );
  if (status === 404 || code === "model_not_found")
    return new OpenAiProblem(
      `Your OpenAI key cannot use the model ${model}. Choose another OpenAI model under the model button.`
    );
  if (
    status === 429 &&
    /insufficient_quota|billing/.test(`${code} ${error?.type}`)
  )
    return new OpenAiProblem(
      "Your OpenAI account has no credit left. Add credit at OpenAI, or choose a local model."
    );
  if (status === 429)
    return new OpenAiProblem(
      "OpenAI gets too many questions from your account at the moment. Wait a minute and ask again."
    );
  if (status >= 500)
    return new OpenAiProblem(
      "OpenAI has a problem at the moment. Ask again later, or choose a local model."
    );
  if (!status && /connect|fetch failed|timed? ?out/i.test(error?.message ?? ""))
    return new OpenAiProblem(
      "Atlas could not reach OpenAI. Check your internet connection, or choose a local model."
    );
  return new OpenAiProblem(
    `OpenAI did not answer this question. It says: ${hideKeys(error?.message)}`
  );
}

module.exports = { OpenAiProblem, plainOpenAiError };
