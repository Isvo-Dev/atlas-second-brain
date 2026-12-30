const { BaseImageGenerator } = require("../base");

class OpenAiImageGenerator extends BaseImageGenerator {
  constructor() {
    // The one key of Settings > Keys and logins, unless an older one is set only for pictures.
    const apiKey = process.env.IMAGE_GEN_OPENAI_KEY || process.env.OPEN_AI_KEY;
    if (!apiKey) throw new Error("No OpenAI image generation API key was set.");
    const { OpenAI: OpenAIApi } = require("openai");
    super({
      client: new OpenAIApi({
        apiKey,
      }),
      model: process.env.IMAGE_GEN_MODEL_PREF || "gpt-image-2.5-flare",
      className: "OpenAiImageGenerator",
    });
  }

  imageFieldName(count) {
    return count > 1 ? "image[]" : "image";
  }
}

module.exports = { OpenAiImageGenerator };
