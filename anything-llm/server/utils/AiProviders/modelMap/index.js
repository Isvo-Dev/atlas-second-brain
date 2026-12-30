/**
 * How much text each online model can read at once, by provider. The list comes
 * with Atlas: AnythingLLM itself fetches it from GitHub every three days.
 * To renew it, replace context-windows.json with a newer copy of that list.
 * @type {Record<string, Record<string, number>>}
 */
const SIZES = require("./context-windows.json");

const MODEL_MAP = {
  /**
   * @param {string|null} provider
   * @param {string|null} model
   * @returns {number|Record<string, number>|null} the size of this model, or all
   *   sizes of the provider without a model. Null when it is not in the list.
   */
  get(provider = null, model = null) {
    if (!Object.hasOwn(SIZES, provider)) return null;
    if (!model) return SIZES[provider];
    return Object.hasOwn(SIZES[provider], model)
      ? SIZES[provider][model]
      : null;
  },
};

module.exports = { MODEL_MAP };
