const os = require("os");

/**
 * Atlas has its own Ollama. A person can also have the normal one, with a model
 * without refusals in it. Atlas can use that model where it is: it only asks
 * the other Ollama, and never installs, copies or changes anything there.
 */
const NORMAL_OLLAMA = "http://127.0.0.1:11434";
const GB = 1e9;
// The model, and room for the text it works on.
const ROOM = 1.1;
// What stays free for the other programs.
const KEEP_FREE = 2 * GB;
// What may load on a computer without a known graphics card.
const SMALL = 6 * GB;

const withoutRefusals = (name) => /abliterat/i.test(String(name ?? ""));

/** The address of the other Ollama, or null when there is only one. */
function otherOllamaUrl() {
  try {
    const { assertLoopbackUrl, getOllamaUrl } = require("./config");
    const wanted = process.env.ATLAS_OTHER_OLLAMA_URL ?? NORMAL_OLLAMA;
    if (!wanted) return null;
    const port = (url) => new URL(url).port;
    const other = assertLoopbackUrl(wanted, NORMAL_OLLAMA);
    return port(other) === port(getOllamaUrl()) ? null : other;
  } catch {
    return null;
  }
}

async function listOther(fetchImpl) {
  const url = otherOllamaUrl();
  if (!url) return [];
  try {
    const answer = await fetchImpl(`${url}/api/tags`, {
      signal: AbortSignal.timeout(8000),
    });
    if (!answer.ok) return [];
    const { models = [] } = await answer.json();
    return models.filter(
      ({ name, size, remote_host }) =>
        withoutRefusals(name) &&
        size > 0 &&
        !remote_host &&
        !/[-:]cloud$/i.test(name)
    );
  } catch {
    return [];
  }
}

/** The smallest model without refusals in the other Ollama: { name, size }, or null. */
async function findOther({ fetchImpl = global.fetch } = {}) {
  const [smallest] = (await listOther(fetchImpl)).sort(
    (a, b) => a.size - b.size
  );
  return smallest ? { name: smallest.name, size: smallest.size } : null;
}

/** Whether it is in memory already, so it needs no more. */
async function isLoaded(name, fetchImpl) {
  try {
    const answer = await fetchImpl(`${otherOllamaUrl()}/api/ps`, {
      signal: AbortSignal.timeout(2500),
    });
    const { models = [] } = await answer.json();
    return models.some((model) => model.name === name);
  } catch {
    return false;
  }
}

/**
 * How much free memory the model needs, in GB, and if this computer is made for
 * it. A model of 18 GB on a card of 8 GB fills the memory of the whole
 * computer and does not start. So a model has to fit on the
 * graphics card. Memory that is shared with the card gives a third. When Atlas
 * knows no card, only a small model may load: the card may just not have been
 * read. The free memory is counted without the card, because other programs can
 * be using that.
 */
function memoryFor({ size }, hardware = {}, freeBytes = os.freemem()) {
  const card = hardware.unified_memory
    ? 0
    : (Number(hardware.vram_total_mib) || 0) * 1024 ** 2;
  const memory = (Number(hardware.ram_total_gb) || 0) * 1024 ** 3;
  const needs = size * ROOM + KEEP_FREE;
  const cardUnknown = !card && !hardware.unified_memory;
  const limit =
    card || (cardUnknown ? Math.min(memory / 3, SMALL) : memory / 3);
  return {
    sizeGb: Math.round(size / GB),
    needsGb: Math.ceil(needs / GB),
    freeGb: Math.floor(freeBytes / GB),
    fitsNow: freeBytes >= needs,
    canFit: size * ROOM <= limit,
    cardUnknown,
  };
}

/**
 * Stops before a model of the other Ollama is loaded into a memory that is too
 * full for it. Asked at every question: after a pause it is loaded again.
 */
async function assertRoom(
  name,
  {
    fetchImpl = global.fetch,
    computer = () => require("./models").readComputer(),
  } = {}
) {
  if (await isLoaded(name, fetchImpl)) return;
  const { NoAnswerError, NoRoomError } = require("./modelStart");
  const found = (await listOther(fetchImpl)).find(
    (model) => model.name === name
  );
  if (!found) throw new NoAnswerError();
  // The same rule as when it is chosen: it can be a choice from before the rule.
  const room = memoryFor(found, await computer());
  if (!room.canFit || !room.fitsNow) throw new NoRoomError(room);
}

const isOther = (url) => {
  const other = otherOllamaUrl();
  return Boolean(other) && new URL(url).origin === new URL(other).origin;
};

/** Where a chat model of Ollama is. All others are in Atlas's own Ollama. */
function chatAddress(model) {
  const own = process.env.OLLAMA_BASE_PATH;
  if (!withoutRefusals(model)) return own;
  const { ALLOWED_LOCAL_MODELS_SET } = require("./models");
  if (ALLOWED_LOCAL_MODELS_SET.has(model)) return own;
  const { modelMode, activeModel } = require("./config").readAtlasConfig();
  if (modelMode !== "local-qwen-abliterated" || activeModel !== model)
    return own;
  return otherOllamaUrl() ?? own;
}

module.exports = {
  assertRoom,
  chatAddress,
  findOther,
  isLoaded,
  isOther,
  memoryFor,
  otherOllamaUrl,
  withoutRefusals,
};
