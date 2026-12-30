const { buildAllowed } = require("../atlas/onlineAi");

function getSTTProvider() {
  const provider = process.env.STT_PROVIDER || "native";
  // The browser listens itself, so there is nothing to build here.
  if (provider === "native") return buildSTTProvider(provider);
  return buildAllowed("dictation", { provider }, () =>
    buildSTTProvider(provider)
  );
}

function buildSTTProvider(provider) {
  switch (provider) {
    case "openai":
      const { OpenAiSTT } = require("./openAi");
      return new OpenAiSTT();
    case "lemonade":
      const { LemonadeSTT } = require("./lemonade");
      return new LemonadeSTT();
    case "deepgram":
      const { DeepgramSTT } = require("./deepgram");
      return new DeepgramSTT();
    case "generic-openai":
      const { GenericOpenAiSTT } = require("./openAiGeneric");
      return new GenericOpenAiSTT();
    case "groq":
      const { GroqSTT } = require("./groq");
      return new GroqSTT();
    default:
      throw new Error(
        `STT_PROVIDER "${provider}" is not a server-side provider.`
      );
  }
}

module.exports = { getSTTProvider };
