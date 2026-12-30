/** The local model, asked in the same way every time: the same meeting then gives the same notes. */
const { askLocalModel } = require("../videoNotes");

const MAX_ANSWER_TOKENS = 2_500;

/** The answer to this text is not usable, but a shorter text can work: it was cut, cannot be read, or took too long. */
class TooMuch extends Error {}

/** @param {{signal?: AbortSignal}} options */
const askExactly = async (prompt, schema, { signal } = {}) => {
  let cut = false;
  try {
    const answer = await askLocalModel(prompt, schema, {
      signal,
      fetchImpl: async (url, options) => {
        const body = JSON.parse(options.body);
        body.options.temperature = 0;
        body.options.num_predict = MAX_ANSWER_TOKENS;
        const response = await fetch(url, {
          ...options,
          body: JSON.stringify(body),
        });
        const data = await response
          .clone()
          .json()
          .catch(() => null);
        cut = data?.done_reason === "length";
        return response;
      },
    });
    if (cut) throw new TooMuch("The answer of the local model was cut.");
    return answer;
  } catch (error) {
    if (
      !signal?.aborted &&
      (cut || /cannot be read|in time/.test(error.message))
    )
      throw new TooMuch(error.message);
    throw error;
  }
};

module.exports = { TooMuch, askExactly };
