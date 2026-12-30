/**
 * The page "Keys and logins": every service that can get a key or a sign-in.
 * `no` is the place of a service in the list. `unlocks` and `leaves`
 * are one short line each. `id` of a service with a key is its name on the server.
 */
const MODELS = { to: "/settings/atlas/models", place: "Models" };
const CONNECTORS = { to: "/settings/atlas/connectors", place: "Connectors" };
const ANSWERS = { to: "/settings/llm-preference", place: "Model provider" };
const SEARCH = { to: "/settings/embedding-preference", place: "Search model" };
const SKILLS = { to: "/settings/agents", place: "Agent skills" };
const VOICE = { to: "/settings/audio-preference", place: "Voice" };
const PICTURES = {
  to: "/settings/image-generation-preference",
  place: "Image model",
};
const RECORDINGS = {
  to: "/settings/transcription-preference",
  place: "Speech to text",
};
const PASSWORD = { to: "/settings/security", place: "Password and users" };
const ADD_SOURCE = { place: "Add source, in a workspace" };

export const WITH_KEY = [
  {
    id: "openai",
    name: "OpenAI",
    starts: "sk-",
    unlocks: "Answers, pictures, recordings, dictation and reading aloud.",
    leaves: "Nothing, until you turn on one of the switches.",
    uses: [
      {
        id: "openai-answers",
        no: 2,
        name: "Answers",
        leaves:
          "Your question, the chat, pictures, passages, file names, instructions and memories go to OpenAI.",
      },
      {
        id: "openai-pictures",
        no: 88,
        name: "Pictures",
        leaves: "The description of the picture goes to OpenAI.",
      },
      {
        id: "openai-recordings",
        no: 77,
        name: "Recordings to text",
        leaves: "The sound goes to OpenAI.",
      },
      {
        id: "openai-dictation",
        no: 78,
        name: "Dictation",
        leaves: "The sound of your question goes to OpenAI.",
      },
      {
        id: "openai-reading",
        no: 79,
        name: "Reading aloud",
        leaves: "The text that is read goes to OpenAI.",
      },
      {
        no: 105,
        name: "Finding passages",
        leaves: "The text of all your sources goes to OpenAI.",
        note: "Atlas has to prepare all sources again.",
        ...SEARCH,
      },
    ],
  },
  {
    id: "anthropic",
    name: "Anthropic",
    starts: "sk-ant-",
    unlocks: "Lets the Claude models write your answers.",
    leaves: "Nothing, until you turn on the switch.",
    uses: [
      {
        id: "anthropic-answers",
        no: 3,
        name: "Answers",
        leaves:
          "Your question, the chat, pictures, passages, file names, instructions and memories go to Anthropic.",
      },
    ],
  },
  {
    id: "gemini",
    name: "Gemini",
    unlocks: "Lets the Gemini models from Google write your answers.",
    leaves: "Nothing, until you turn on the switch.",
    // What Google says about the use of what is sent, for its free and its paid keys.
    terms:
      "With a free key, Google may use your texts to improve its products, and people may read them. With a paid key, Google does not use them for that. In the EU, the rest of the EEA, Switzerland and the UK, the rules for a paid key also count for a free one. From Google’s terms of 23 March 2026.",
    uses: [
      {
        id: "gemini-answers",
        no: 5,
        name: "Answers",
        leaves:
          "Your question, the chat, pictures, passages, file names, instructions and memories go to Google.",
      },
    ],
  },
  {
    id: "gemini-videos",
    no: 41,
    name: "Gemini, for online videos",
    unlocks: "Watches a public YouTube video, not only its captions.",
    later: true,
  },
  {
    id: "tavily",
    no: 55,
    name: "Tavily",
    unlocks: "Better web search for research.",
    leaves: "The search words go to Tavily, after you say yes to them.",
    choose: SKILLS,
  },
  {
    id: "openalex",
    no: 56,
    name: "OpenAlex",
    unlocks: "Finds scientific papers.",
    later: true,
  },
];

/** Used already, or set up on a page of its own. */
export const ELSEWHERE = [
  {
    no: 4,
    name: "ChatGPT account",
    unlocks:
      "Answers with your ChatGPT subscription, through a helper program.",
    ...MODELS,
  },
  {
    no: 129,
    name: "ChatGPT reads Atlas",
    unlocks: "Lets ChatGPT search the workspaces that you allow.",
    ...CONNECTORS,
  },
  {
    no: 44,
    name: "Instagram videos from your phone",
    unlocks: "Fetches the videos that you sent to your relay account.",
    ...CONNECTORS,
  },
  {
    no: 104,
    name: "Ollama, finding passages",
    unlocks: "Finds the right passages in your sources.",
    ...SEARCH,
  },
  {
    no: 126,
    name: "Password for Atlas",
    unlocks: "Keeps other people out of Atlas.",
    ...PASSWORD,
  },
];

export const WITHOUT_KEY = [
  [1, "Ollama", "answers on this computer"],
  [40, "YouTube links", "captions of public videos"],
  [42, "YouTube channels", "new videos of a channel, planned"],
  [43, "Websites", "one page, or a page and its links"],
  [46, "Obsidian", "copies the notes of a folder"],
  [53, "DuckDuckGo", "web search"],
  [54, "You.com", "web search"],
  [57, "arXiv, Hacker News and dev.to", "papers, posts and articles"],
  [73, "Recordings to text", "on this computer"],
  [74, "Dictation in the browser", "speak a question"],
  [75, "Reading aloud in the browser", "hear an answer"],
  [103, "Atlas Embedder", "prepares your sources for searching"],
  [117, "LanceDB", "keeps the searchable text on this computer"],
].map(([no, name, text]) => ({ no, name, text }));

const TO_SERVICE = "Your question, the chat and the passages go to";
const LOCAL = "Nothing, when the program runs on this computer.";
const WORDS = "The search words go to";
const list = (place, rows) =>
  rows.map(([no, name, unlocks, leaves]) => ({
    no,
    name,
    unlocks,
    leaves,
    ...place,
  }));

/** Behind "Add another service". Atlas asks for none of these. */
export const MORE = [
  ...list(ANSWERS, [
    [
      6,
      "OpenRouter",
      "Answers from many models with one key.",
      `${TO_SERVICE} OpenRouter and the maker of the model.`,
    ],
    [
      7,
      "Azure OpenAI",
      "Answers through a contract with Microsoft.",
      `${TO_SERVICE} Microsoft.`,
    ],
    [
      8,
      "Mistral",
      "Answers from a European company.",
      `${TO_SERVICE} Mistral.`,
    ],
    [
      9,
      "Any service that speaks OpenAI’s language",
      "Answers from a service that is not in this list.",
      "Question, chat and passages, unless the service runs on this computer.",
    ],
    [10, "LM Studio", "Answers on this computer.", LOCAL],
    [
      11,
      "LiteLLM",
      "Answers through a helper program.",
      `${TO_SERVICE} the services behind it.`,
    ],
  ]),
  ...list(SKILLS, [
    [58, "Brave", "Web search with its own index.", `${WORDS} Brave.`],
    [59, "Exa", "Web search for research.", `${WORDS} Exa.`],
    [
      60,
      "SearXNG",
      "Web search through your own server.",
      `${WORDS} your server and the search engines behind it.`,
    ],
    [
      96,
      "Outlook",
      "Reads, drafts and sends mail.",
      "Search words and drafts go to Microsoft.",
    ],
    [
      99,
      "Databases",
      "Lets the agent ask a company database.",
      "The request goes to that server.",
    ],
    [
      100,
      "MCP tools",
      "Tools of other programs for the agent.",
      "Whatever the tool sends.",
    ],
    [
      101,
      "Agent flows",
      "Your own steps for the agent.",
      "Whatever the flow sends.",
    ],
    [
      102,
      "Imported skills",
      "Skills that you put in a folder.",
      "Whatever the skill sends.",
    ],
  ]),
  ...list(ADD_SOURCE, [
    [
      47,
      "GitHub",
      "Adds the files of a project.",
      "The key and the project address go to GitHub.",
    ],
    [
      50,
      "Confluence",
      "Adds the pages of a company wiki.",
      "The key and the name of the space go to that server.",
    ],
  ]),
  ...list(VOICE, [
    [
      80,
      "ElevenLabs",
      "Reads aloud with natural voices.",
      "The text that is read goes to ElevenLabs.",
    ],
    [81, "Kokoro", "Reads aloud with a program that you run.", LOCAL],
  ]),
  ...list(RECORDINGS, [
    [
      82,
      "Other service, recordings to text",
      "Turns recordings into text.",
      LOCAL,
    ],
  ]),
  ...list(PICTURES, [
    [89, "Ollama, pictures", "Makes pictures on this computer.", LOCAL],
    [
      90,
      "OpenRouter, pictures",
      "Makes pictures.",
      "The description goes to OpenRouter and the maker of the model.",
    ],
  ]),
  ...list(SEARCH, [
    [
      106,
      "LM Studio, finding passages",
      "Finds passages in your sources.",
      LOCAL,
    ],
  ]),
  ...list(PASSWORD, [
    [127, "More users", "A login for each person.", "Nothing."],
  ]),
  ...list({ to: "/settings/api-keys", place: "Access keys" }, [
    [
      128,
      "Access keys",
      "Lets another program use Atlas.",
      "What the program asks for goes to that program.",
    ],
  ]),
  ...list({ place: "the relay’s own hosting, not Atlas" }, [
    [
      45,
      "The relay’s own keys",
      "Let the relay receive your Instagram videos.",
      "Atlas itself sends nothing.",
    ],
  ]),
];

/** The services in which every typed word occurs. */
export function findServices(typed, services = MORE) {
  const words = String(typed ?? "")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  return services.filter(({ name, unlocks, place }) => {
    const text = `${name} ${unlocks} ${place}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** The state of a service in a few words, and its colour. */
export function keyState(service, status) {
  if (service.later) return { text: "Coming later", tone: "" };
  if (!status) return { text: "Unknown", tone: "" };
  const { saved, locked } = status.services?.[service.id] ?? {};
  if (!saved) return { text: "No key", tone: "" };
  if (!locked) return { text: "Saved, readable", tone: "is-amber" };
  return { text: "Saved and locked", tone: "is-emerald" };
}

/** What a saved key is used for now, or what the service unlocks. */
export function keyLine(service, status) {
  if (!service.uses || !status?.services?.[service.id]?.saved)
    return service.unlocks;
  const on = service.uses
    .filter((use) => status.uses?.[use.id])
    .map((use) => use.name.toLowerCase());
  if (!on.length) return "Not used for anything yet.";
  const used = `Turned on for ${on.join(", ")}`;
  return status.onlineAi ? `${used}.` : `${used}, but online AI is off.`;
}

/** What leaves the computer, or null when the switches below say it for each use. */
export function whatLeaves(service, status) {
  if (!service.uses) return service.leaves;
  if (status?.services?.[service.id]?.saved) return null;
  const on = service.uses.filter((use) => status?.uses?.[use.id]);
  return on.length ? on.map((use) => use.leaves).join(" ") : service.leaves;
}

/** Whether the switches of a service cannot be turned on now. */
export function switchesWait(service, status) {
  return Boolean(
    service.uses && status?.services?.[service.id]?.saved && !status.onlineAi
  );
}
