const crypto = require("crypto");
const {
  ALLOWED_PROFILES,
  ALLOWED_MODEL_MODES,
  assertLoopbackUrl,
  getOllamaUrl,
  readAtlasConfig,
  sidecarJson,
  writeAtlasConfigAtomic,
} = require("./config");
const { getAtlasHardware } = require("./hardware");
const { assertAiAllowed } = require("./onlineAi");
const {
  findOther,
  isLoaded,
  memoryFor,
  withoutRefusals,
} = require("./otherOllama");

const ALLOWED_LOCAL_MODELS = Object.freeze([
  "qwen3:1.7b",
  "qwen3:4b-instruct",
  "qwen3:8b",
  "huihui_ai/qwen3-abliterated:4b",
  "bge-m3:latest",
  "qwen3-vl:4b",
]);

const ALLOWED_LOCAL_MODELS_SET = new Set(ALLOWED_LOCAL_MODELS);
const DEFAULT_EMBED_MODEL = "bge-m3:latest";
const DEFAULT_VISION_MODEL = "qwen3-vl:4b";
const DEFAULT_OPENAI_MODEL = "gpt-6.2-sol";
const DEFAULT_OAUTH_GATEWAY_URL = "http://127.0.0.1:4000/v1";
const SAFE_CLOUD_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,96}$/;
const SAFE_JOB_ID_RE = /^[A-Za-z0-9_-]{8,80}$/;

const OPENAI_PRIVACY_NOTICE =
  "Prompts sent to OpenAI; keep confidential client workspaces on Local Qwen";
const ABLITERATED_NOTICE =
  "Safety refusal guardrails removed; runs 100% locally via Ollama. Verify outputs independently.";
const LOCAL_PRIVACY_NOTICE =
  "100% private offline inference via local loopback Ollama. Zero prompts leave your device.";

const MAX_TRACKED_JOBS = 100;
const installJobs = new Map();
const installJobPromises = new Map();

// The parts of a computer that do not change while Atlas runs.
const FIXED = [
  "unified_memory",
  "gpu_available",
  "gpu_backend",
  "gpu_name",
  "vram_total_mib",
];
let known = null;

const hasCard = (computer) =>
  Boolean(computer?.unified_memory) || Number(computer?.vram_total_mib) > 0;

/**
 * The computer, with its graphics card. The part of Atlas that reads the card
 * can be too busy to answer in time. Without the card Atlas would suggest
 * another model, and a download that is not needed.
 */
async function readComputer({
  sample = getAtlasHardware,
  ask = () => sidecarJson("/hardware", { timeoutMs: 10_000 }),
} = {}) {
  const now = await sample();
  if (hasCard(now)) {
    known = now;
    return now;
  }
  // It answers without the card too, when reading the card took too long.
  if (!known) {
    const { ok, data } = await ask();
    if (ok && hasCard(data)) known = data;
  }
  if (!known) return now;
  return {
    ...now,
    ...Object.fromEntries(FIXED.map((name) => [name, known[name]])),
  };
}

/** This choice does not work now. The message is for the person, and nothing was changed. */
class ModelChoiceError extends Error {
  constructor(message) {
    super(message);
    this.name = "ModelChoiceError";
  }
}

function validateAllowedLocalModel(rawTag) {
  if (typeof rawTag !== "string" || !rawTag.trim()) {
    throw new Error("Invalid model tag: model must be a non-empty string.");
  }
  const clean = rawTag.trim();
  if (!ALLOWED_LOCAL_MODELS_SET.has(clean)) {
    throw new Error(
      `Invalid or unlisted local model tag "${clean}". Allowed tags: ${ALLOWED_LOCAL_MODELS.join(", ")}.`
    );
  }
  return clean;
}

function validateSafeCloudModel(rawModel) {
  const clean = String(rawModel || DEFAULT_OPENAI_MODEL).trim();
  if (!SAFE_CLOUD_MODEL_RE.test(clean) || clean.includes("..")) {
    throw new Error(`Invalid cloud model identifier "${rawModel}".`);
  }
  return clean;
}

function normalizeModelTagForCompare(tag) {
  const lower = String(tag || "")
    .trim()
    .toLowerCase();
  if (!lower) return "";
  return lower.endsWith(":latest") ? lower.slice(0, -":latest".length) : lower;
}

function isModelInstalled(modelTag, installedModels = []) {
  const targetExact = String(modelTag || "")
    .trim()
    .toLowerCase();
  const targetBase = normalizeModelTagForCompare(targetExact);
  if (!targetExact) return false;
  for (const candidate of installedModels) {
    const cExact = String(candidate || "")
      .trim()
      .toLowerCase();
    if (!cExact) continue;
    if (cExact === targetExact) return true;
    // Match bare tag against `:latest` (e.g. bge-m3 vs bge-m3:latest)
    if (
      (targetExact === targetBase || targetExact.endsWith(":latest")) &&
      (cExact === targetBase || cExact === `${targetBase}:latest`)
    ) {
      return true;
    }
  }
  return false;
}

// What was installed when Ollama last answered. While it loads a model it can be silent for seconds.
const lastList = new Map();

async function fetchInstalledOllamaModels({
  ollamaUrl = null,
  fetchImpl = global.fetch,
  timeoutMs = 8000,
} = {}) {
  const baseUrl = assertLoopbackUrl(
    ollamaUrl || getOllamaUrl(),
    getOllamaUrl()
  );
  try {
    const res = await fetchImpl(`${baseUrl}/api/tags`, {
      method: "GET",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      return {
        ollamaUrl: baseUrl,
        ollamaReachable: false,
        installedModels: [],
        rawModels: [],
      };
    }
    const parsed = await res.json().catch(() => ({}));
    const list = Array.isArray(parsed?.models) ? parsed.models : [];
    const rawModels = [];
    const installedModels = [];
    for (const item of list) {
      const name =
        typeof item?.name === "string" && item.name.trim()
          ? item.name.trim()
          : typeof item?.model === "string" && item.model.trim()
            ? item.model.trim()
            : null;
      if (!name) continue;
      installedModels.push(name);
      rawModels.push({
        name,
        size: typeof item?.size === "number" ? item.size : null,
        modifiedAt: item?.modified_at || null,
      });
    }
    const answered = {
      ollamaUrl: baseUrl,
      ollamaReachable: true,
      installedModels,
      rawModels,
    };
    lastList.set(baseUrl, answered);
    return answered;
  } catch (error) {
    // Only slow. When it is not running, the connection is refused at once.
    if (error?.name === "TimeoutError" && lastList.has(baseUrl))
      return lastList.get(baseUrl);
    return {
      ollamaUrl: baseUrl,
      ollamaReachable: false,
      installedModels: [],
      rawModels: [],
    };
  }
}

function classifyHardwareTier(hardwareSample = {}) {
  const ramGb = Number(hardwareSample.ram_total_gb) || 0;
  const unifiedMemory = Boolean(hardwareSample.unified_memory);
  const gpuAvailable = Boolean(hardwareSample.gpu_available);
  const gpuBackend = hardwareSample.gpu_backend || null;
  const vramTotalMib =
    hardwareSample.vram_total_mib !== null &&
    hardwareSample.vram_total_mib !== undefined
      ? Number(hardwareSample.vram_total_mib)
      : null;
  const vramTotalGb =
    vramTotalMib !== null && Number.isFinite(vramTotalMib) && vramTotalMib > 0
      ? Math.round((vramTotalMib / 1024) * 100) / 100
      : null;

  const hasDiscreteGpu =
    gpuAvailable &&
    !unifiedMemory &&
    vramTotalGb !== null &&
    vramTotalGb > 0 &&
    (gpuBackend === "nvidia-cuda" || gpuBackend !== "apple-mps");

  // 1. Discrete GPU hosts (e.g. Windows/Linux NVIDIA RTX): size models to GPU VRAM so chat + embed stay warm.
  if (hasDiscreteGpu) {
    if (vramTotalGb >= 11.5) {
      return {
        recommendedProfile: "desktop-gpu",
        localChatModel: "qwen3:8b",
        abliteratedChatModel: "huihui_ai/qwen3-abliterated:4b",
        maxLoadedModels: 2,
        eco3d: false,
        warmVram: true,
        keepAlive: "10m",
        keepAliveSeconds: 600,
        reason: `Discrete GPU with ${vramTotalGb.toFixed(1)} GB VRAM (${ramGb.toFixed(0)} GB RAM) — full 8B local models supported`,
      };
    }
    if (vramTotalGb >= 5.5) {
      return {
        recommendedProfile: "desktop-gpu",
        localChatModel: "qwen3:4b-instruct",
        abliteratedChatModel: "huihui_ai/qwen3-abliterated:4b",
        maxLoadedModels: 2,
        eco3d: false,
        warmVram: true,
        keepAlive: "5m",
        keepAliveSeconds: 300,
        reason: `Discrete GPU with ${vramTotalGb.toFixed(1)} GB VRAM (${ramGb.toFixed(0)} GB RAM) — warm 4B chat + bge-m3 VRAM budget`,
      };
    }
  }

  // 2. Unified memory (Apple Silicon M1-M4) or CPU-only laptop/desktop: size by system RAM.
  if (ramGb >= 23.5) {
    return {
      recommendedProfile: "desktop-gpu",
      localChatModel: "qwen3:8b",
      abliteratedChatModel: "huihui_ai/qwen3-abliterated:4b",
      maxLoadedModels: 2,
      eco3d: false,
      warmVram: true,
      keepAlive: "10m",
      keepAliveSeconds: 600,
      reason: unifiedMemory
        ? `Apple Silicon ${Math.round(ramGb)} GB unified memory — full 8B local models supported`
        : `${Math.round(ramGb)} GB system RAM — full 8B local models supported`,
    };
  }

  if (ramGb > 10.5) {
    return {
      recommendedProfile: "balanced-16gb",
      localChatModel: "qwen3:4b-instruct",
      abliteratedChatModel: "huihui_ai/qwen3-abliterated:4b",
      maxLoadedModels: 2,
      eco3d: false,
      warmVram: true,
      keepAlive: "5m",
      keepAliveSeconds: 300,
      reason: unifiedMemory
        ? `Apple Silicon ${Math.round(ramGb)} GB unified memory — balanced 4B local chat + bge-m3`
        : `${Math.round(ramGb)} GB system RAM — balanced 4B local chat + bge-m3`,
    };
  }

  return {
    recommendedProfile: "air-8gb",
    localChatModel: "qwen3:1.7b",
    abliteratedChatModel: "huihui_ai/qwen3-abliterated:4b",
    maxLoadedModels: 1,
    eco3d: true,
    warmVram: false,
    keepAlive: "2m",
    keepAliveSeconds: 120,
    reason: unifiedMemory
      ? `Apple Silicon ${Math.round(ramGb) || 8} GB unified memory — compact 1.7B model & Eco 3D mode`
      : `Compact ${Math.round(ramGb) || 8} GB RAM laptop — lightweight 1.7B model & Eco 3D mode`,
  };
}

/** The local model to use: `wanted`, or one that is installed when that is not. */
function installedLocalModel(wanted, installedModels) {
  return (
    [
      wanted,
      process.env.OLLAMA_MODEL_PREF,
      "qwen3:4b-instruct",
      "qwen3:8b",
      "qwen3:1.7b",
    ].find(
      (tag) =>
        ALLOWED_LOCAL_MODELS_SET.has(tag) &&
        /^qwen3:/.test(tag) &&
        isModelInstalled(tag, installedModels)
    ) ?? wanted
  );
}

function buildSetupRecommendations(
  hardwareSample = {},
  {
    installedModels = [],
    ollamaReachable = false,
    ollamaUrl = getOllamaUrl(),
    currentConfig = null,
    other = null,
  } = {}
) {
  const tier = classifyHardwareTier(hardwareSample);
  const cfg = currentConfig || readAtlasConfig();
  const vramTotalGb =
    hardwareSample.vram_total_mib !== null &&
    hardwareSample.vram_total_mib !== undefined &&
    Number.isFinite(Number(hardwareSample.vram_total_mib))
      ? Math.round((Number(hardwareSample.vram_total_mib) / 1024) * 100) / 100
      : null;

  // A local model that is here goes before the download of a better one.
  const localModel = installedLocalModel(tier.localChatModel, installedModels);
  const localRequired = [localModel, DEFAULT_EMBED_MODEL];
  const localMissing = localRequired.filter(
    (tag) => !isModelInstalled(tag, installedModels)
  );

  // One that is on this computer already goes before a download.
  const elsewhere =
    other &&
    !isModelInstalled(tier.abliteratedChatModel, installedModels) &&
    memoryFor(other, hardwareSample).canFit
      ? other
      : null;
  const abliteratedModel = elsewhere?.name ?? tier.abliteratedChatModel;
  const abliteratedRequired = elsewhere
    ? [DEFAULT_EMBED_MODEL]
    : [abliteratedModel, DEFAULT_EMBED_MODEL];
  const abliteratedMissing = abliteratedRequired.filter(
    (tag) => !isModelInstalled(tag, installedModels)
  );

  const embedInstalled = isModelInstalled(DEFAULT_EMBED_MODEL, installedModels);

  const options = [
    {
      id: "openai-oauth",
      label: "Sign in with ChatGPT (OpenAI OAuth)",
      cloud: true,
      recommended: false,
      privacyNotice: OPENAI_PRIVACY_NOTICE,
      provider: "openai",
      chatModel: DEFAULT_OPENAI_MODEL,
      embedModel: DEFAULT_EMBED_MODEL,
      embedLocal: true,
      authModes: [
        {
          id: "openai-oauth-gateway",
          label: "ChatGPT Subscription (Local OAuth / LiteLLM Gateway)",
          provider: "litellm",
          defaultBasePath: DEFAULT_OAUTH_GATEWAY_URL,
          loopbackOnly: true,
        },
        {
          id: "openai-api-key",
          label: "Bring Your Own OpenAI API Key",
          provider: "openai",
        },
      ],
      requiredModels: [DEFAULT_EMBED_MODEL],
      missingModels: embedInstalled ? [] : [DEFAULT_EMBED_MODEL],
      installed: embedInstalled,
      runtime: {
        max_loaded_models: 1,
        eco_3d: tier.eco3d,
        warm_vram: false,
        keep_alive: tier.keepAlive,
      },
    },
    {
      id: "local-qwen",
      label: "Local Qwen (Private Offline)",
      cloud: false,
      recommended: true,
      privacyNotice: LOCAL_PRIVACY_NOTICE,
      provider: "ollama",
      chatModel: localModel,
      betterModel:
        localModel !== tier.localChatModel && hasCard(hardwareSample)
          ? tier.localChatModel
          : null,
      embedModel: DEFAULT_EMBED_MODEL,
      visionModel: DEFAULT_VISION_MODEL,
      requiredModels: localRequired,
      missingModels: localMissing,
      installed: localMissing.length === 0,
      runtime: {
        max_loaded_models: tier.maxLoadedModels,
        eco_3d: tier.eco3d,
        warm_vram: tier.warmVram,
        keep_alive: tier.keepAlive,
      },
    },
    {
      id: "local-qwen-abliterated",
      label: "Local Qwen Abliterated (Unrestricted Security / Research)",
      cloud: false,
      recommended: false,
      notice: ABLITERATED_NOTICE,
      privacyNotice: LOCAL_PRIVACY_NOTICE,
      provider: "ollama",
      chatModel: abliteratedModel,
      memoryGb: elsewhere ? memoryFor(elsewhere, hardwareSample).needsGb : null,
      tooLarge:
        other && !memoryFor(other, hardwareSample).canFit
          ? {
              name: other.name,
              sizeGb: memoryFor(other).sizeGb,
              cardUnknown: memoryFor(other, hardwareSample).cardUnknown,
            }
          : null,
      embedModel: DEFAULT_EMBED_MODEL,
      visionModel: DEFAULT_VISION_MODEL,
      requiredModels: abliteratedRequired,
      missingModels: abliteratedMissing,
      installed: abliteratedMissing.length === 0,
      runtime: {
        max_loaded_models: tier.maxLoadedModels,
        eco_3d: tier.eco3d,
        warm_vram: tier.warmVram,
        keep_alive: tier.keepAlive,
      },
    },
  ];

  return {
    recommendedProfile: tier.recommendedProfile,
    profileReason: tier.reason,
    hardware: {
      platform: hardwareSample.platform || process.platform,
      arch: hardwareSample.arch || process.arch,
      ramTotalGb: Number(hardwareSample.ram_total_gb) || 0,
      unifiedMemory: Boolean(hardwareSample.unified_memory),
      gpuAvailable: Boolean(hardwareSample.gpu_available),
      gpuBackend: hardwareSample.gpu_backend || null,
      gpuName: hardwareSample.gpu_name || null,
      vramTotalGb,
    },
    ollamaUrl,
    ollamaReachable: Boolean(ollamaReachable),
    installedModels: [...installedModels],
    currentSetup: {
      modelMode: cfg.modelMode || "local-qwen",
      activeModel:
        cfg.activeModel || process.env.OLLAMA_MODEL_PREF || tier.localChatModel,
      hardwareProfile: cfg.hardwareProfile || "auto",
      llmProvider: process.env.LLM_PROVIDER || "ollama",
      openaiKeyConfigured: Boolean(
        process.env.OPEN_AI_KEY &&
          String(process.env.OPEN_AI_KEY).trim().length > 0
      ),
      openaiModel: process.env.OPEN_MODEL_PREF || DEFAULT_OPENAI_MODEL,
    },
    allowlistedModels: [...ALLOWED_LOCAL_MODELS],
    options,
  };
}

async function getSetupRecommendations({
  hardwareSample = null,
  ollamaUrl = null,
  fetchImpl = global.fetch,
} = {}) {
  const [hw, tags, other] = await Promise.all([
    hardwareSample ? Promise.resolve(hardwareSample) : readComputer(),
    fetchInstalledOllamaModels({ ollamaUrl, fetchImpl }),
    findOther({ fetchImpl }),
  ]);
  return buildSetupRecommendations(hw, {
    installedModels: tags.installedModels,
    ollamaReachable: tags.ollamaReachable,
    ollamaUrl: tags.ollamaUrl,
    currentConfig: readAtlasConfig(),
    other,
  });
}

function pruneInstallJobs() {
  if (installJobs.size <= MAX_TRACKED_JOBS) return;
  const entries = Array.from(installJobs.entries());
  for (const [id, job] of entries) {
    if (installJobs.size <= MAX_TRACKED_JOBS) break;
    if (job.status === "completed" || job.status === "failed") {
      installJobs.delete(id);
      installJobPromises.delete(id);
    }
  }
}

function serializeInstallJob(job) {
  if (!job) return null;
  return {
    jobId: job.jobId,
    model: job.model,
    status: job.status,
    statusText: job.statusText,
    percent: job.percent,
    completedBytes: job.completedBytes,
    totalBytes: job.totalBytes,
    digest: job.digest,
    startedAt: job.startedAt,
    updatedAt: job.updatedAt,
    finishedAt: job.finishedAt,
    error: job.error,
  };
}

function applyOllamaPullEvent(job, eventObj) {
  if (!eventObj || typeof eventObj !== "object") return;
  const now = new Date().toISOString();
  job.updatedAt = now;

  if (typeof eventObj.error === "string" && eventObj.error.trim()) {
    job.status = "failed";
    job.error = eventObj.error.trim();
    job.statusText = eventObj.error.trim();
    job.finishedAt = now;
    return;
  }

  if (typeof eventObj.digest === "string" && eventObj.digest) {
    job.digest = eventObj.digest;
  }

  if (typeof eventObj.status === "string" && eventObj.status.trim()) {
    const rawStatus = eventObj.status.trim();
    job.statusText = rawStatus;
    const lower = rawStatus.toLowerCase();
    if (lower === "success") {
      job.status = "completed";
      job.percent = 100;
      job.finishedAt = now;
    } else if (lower.includes("verif") || lower.includes("writing manifest")) {
      job.status = "verifying";
    } else if (job.status !== "completed" && job.status !== "failed") {
      job.status = "pulling";
    }
  }

  const total = Number(eventObj.total);
  const completed = Number(eventObj.completed);
  if (Number.isFinite(total) && total > 0) {
    job.totalBytes = Math.trunc(total);
    if (Number.isFinite(completed) && completed >= 0) {
      job.completedBytes = Math.min(job.totalBytes, Math.trunc(completed));
      const pct = (job.completedBytes / job.totalBytes) * 100;
      job.percent = Math.min(100, Math.round(pct * 10) / 10);
    }
  }
}

async function runOllamaPullJob(job, { baseUrl, fetchImpl }) {
  const now = new Date().toISOString();
  job.status = "pulling";
  job.statusText = `Connecting to Ollama (${job.model})...`;
  job.updatedAt = now;

  try {
    const res = await fetchImpl(`${baseUrl}/api/pull`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: job.model, stream: true }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      let errMsg = `Ollama pull failed with HTTP ${res.status}`;
      try {
        const parsed = errText ? JSON.parse(errText) : null;
        if (parsed?.error) errMsg = String(parsed.error);
      } catch {
        if (errText.trim()) errMsg = errText.trim().slice(0, 300);
      }
      job.status = "failed";
      job.error = errMsg;
      job.statusText = errMsg;
      job.updatedAt = new Date().toISOString();
      job.finishedAt = job.updatedAt;
      return;
    }

    if (res.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nlIdx = buffer.indexOf("\n");
        while (nlIdx !== -1) {
          const line = buffer.slice(0, nlIdx).trim();
          buffer = buffer.slice(nlIdx + 1);
          if (line) {
            try {
              applyOllamaPullEvent(job, JSON.parse(line));
            } catch {
              // Ignore malformed intermediate progress lines
            }
          }
          nlIdx = buffer.indexOf("\n");
        }
      }

      buffer += decoder.decode();
      if (buffer.trim()) {
        try {
          applyOllamaPullEvent(job, JSON.parse(buffer.trim()));
        } catch {
          // Ignore trailing non-JSON text
        }
      }
    } else {
      const text = await res.text().catch(() => "");
      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        try {
          applyOllamaPullEvent(job, JSON.parse(line));
        } catch {
          // Ignore non-JSON lines
        }
      }
    }

    if (job.status !== "failed") {
      job.status = "completed";
      job.percent = 100;
      if (!job.statusText || job.statusText.startsWith("Connecting")) {
        job.statusText = "success";
      }
      job.updatedAt = new Date().toISOString();
      job.finishedAt = job.updatedAt;
    }
  } catch (err) {
    const finish = new Date().toISOString();
    job.status = "failed";
    job.error = err?.message || "Failed to connect to local Ollama service.";
    job.statusText = job.error;
    job.updatedAt = finish;
    job.finishedAt = finish;
  }
}

function startModelInstallJob(
  rawModel,
  { ollamaUrl = null, fetchImpl = global.fetch } = {}
) {
  const model = validateAllowedLocalModel(rawModel);
  const baseUrl = assertLoopbackUrl(
    ollamaUrl || getOllamaUrl(),
    getOllamaUrl()
  );
  pruneInstallJobs();

  const jobId = `pull_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const now = new Date().toISOString();
  const job = {
    jobId,
    model,
    status: "queued",
    statusText: "Queued for local download",
    percent: 0,
    completedBytes: 0,
    totalBytes: 0,
    digest: null,
    startedAt: now,
    updatedAt: now,
    finishedAt: null,
    error: null,
  };

  installJobs.set(jobId, job);
  const promise = Promise.resolve().then(() =>
    runOllamaPullJob(job, { baseUrl, fetchImpl })
  );
  installJobPromises.set(jobId, promise);

  return serializeInstallJob(job);
}

function getInstallJobStatus(jobId) {
  if (typeof jobId !== "string" || !SAFE_JOB_ID_RE.test(jobId.trim())) {
    throw new Error("Invalid install jobId.");
  }
  const job = installJobs.get(jobId.trim());
  return job ? serializeInstallJob(job) : null;
}

async function waitForInstallJob(jobId) {
  const p = installJobPromises.get(jobId);
  if (p) await p;
  return getInstallJobStatus(jobId);
}

function listInstallJobs() {
  return Array.from(installJobs.values()).map(serializeInstallJob);
}

/** A model of the other Ollama, when it is really there and there is room for it. */
async function modelElsewhere(name, hardware, fetchImpl) {
  const found = await findOther({ fetchImpl });
  if (found?.name !== name) return validateAllowedLocalModel(name);
  const room = memoryFor(found, hardware);
  if (!room.canFit)
    throw new ModelChoiceError(
      room.cardUnknown
        ? `Atlas could not read the graphics card of this computer, so it does not load a model of ${room.sizeGb} GB. Try again when the computer is less busy. Your model stays as it is.`
        : `This model is too large for this computer (${room.sizeGb} GB). Your model stays as it is.`
    );
  const { needsGb, freeGb, fitsNow } = room;
  if (!fitsNow && !(await isLoaded(name, fetchImpl)))
    throw new ModelChoiceError(
      `This model needs about ${needsGb} GB of free memory, and about ${freeGb} GB are free now. Close other programs and choose it again. Until then your model stays as it is.`
    );
  return name;
}

/**
 * After an online service is turned off, Atlas answers with a model on this
 * computer again. The one of before can be gone, or be in the other Ollama.
 */
async function backToLocalModel({ fetchImpl = global.fetch } = {}) {
  const before = process.env.OLLAMA_MODEL_PREF;
  const { installedModels } = await fetchInstalledOllamaModels({ fetchImpl });
  const model = isModelInstalled(before, installedModels)
    ? before
    : installedLocalModel("qwen3:4b-instruct", installedModels);
  process.env.OLLAMA_BASE_PATH = getOllamaUrl();
  process.env.OLLAMA_MODEL_PREF = model;
  writeAtlasConfigAtomic({
    ...readAtlasConfig(),
    modelMode: withoutRefusals(model) ? "local-qwen-abliterated" : "local-qwen",
    activeModel: model,
  });
  return model;
}

/** A key as it was meant: copied text can bring spaces and quotes along. */
function cleanKey(typed) {
  return String(typed ?? "").replace(
    /^[\s"'`\u2018-\u201f\u00ab\u00bb\u200b\ufeff]+|[\s"'`\u2018-\u201f\u00ab\u00bb\u200b\ufeff]+$/g,
    ""
  );
}

async function applyModelProfile(
  payload = {},
  {
    hardwareSample = null,
    skipEnvDump = false,
    fetchImpl = global.fetch,
    checkKey = (key, model) =>
      require("../AiProviders/openAi").OpenAiLLM.checkKey(key, model),
  } = {}
) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Profile payload must be a JSON object.");
  }

  const modelMode = String(payload.modelMode || payload.mode || "").trim();
  if (!ALLOWED_MODEL_MODES.has(modelMode)) {
    throw new Error(
      `Invalid modelMode "${modelMode}". Must be one of: local-qwen, local-qwen-abliterated, openai-oauth.`
    );
  }

  // Before anything changes, so the model that works now stays.
  if (modelMode === "openai-oauth")
    assertAiAllowed("chat", { provider: "openai" });

  const hw = hardwareSample || (await readComputer());
  const tier = classifyHardwareTier(hw);

  const requestedProfile =
    payload.hardwareProfile !== undefined && payload.hardwareProfile !== null
      ? String(payload.hardwareProfile).trim()
      : tier.recommendedProfile;
  if (!ALLOWED_PROFILES.has(requestedProfile)) {
    throw new Error(
      `Invalid hardwareProfile "${requestedProfile}". Must be one of: ${Array.from(ALLOWED_PROFILES).join(", ")}.`
    );
  }

  const embedModel = payload.embedModel
    ? validateAllowedLocalModel(payload.embedModel)
    : DEFAULT_EMBED_MODEL;

  const ollamaUrl = getOllamaUrl();
  let activeModel = null;
  let llmProvider = "ollama";
  let cloud = false;
  let privacyNotice = LOCAL_PRIVACY_NOTICE;
  let notice = null;
  let authModeUsed = null;

  if (modelMode === "local-qwen" || modelMode === "local-qwen-abliterated") {
    const defaultModel =
      modelMode === "local-qwen-abliterated"
        ? tier.abliteratedChatModel
        : tier.localChatModel;
    if (!payload.activeModel) activeModel = defaultModel;
    else if (
      modelMode === "local-qwen-abliterated" &&
      !ALLOWED_LOCAL_MODELS_SET.has(String(payload.activeModel).trim())
    )
      activeModel = await modelElsewhere(
        String(payload.activeModel).trim(),
        hw,
        fetchImpl
      );
    else activeModel = validateAllowedLocalModel(payload.activeModel);
    llmProvider = "ollama";
    cloud = false;
    privacyNotice = LOCAL_PRIVACY_NOTICE;
    notice = modelMode === "local-qwen-abliterated" ? ABLITERATED_NOTICE : null;

    const keepAliveSec =
      requestedProfile === "air-8gb" || requestedProfile === "air-compact"
        ? "120"
        : String(tier.keepAliveSeconds || 300);

    process.env.LLM_PROVIDER = "ollama";
    process.env.OLLAMA_BASE_PATH = ollamaUrl;
    process.env.OLLAMA_MODEL_PREF = activeModel;
    process.env.OLLAMA_KEEP_ALIVE_TIMEOUT = keepAliveSec;
    if (!process.env.EMBEDDING_ENGINE) process.env.EMBEDDING_ENGINE = "ollama";
    if (!process.env.EMBEDDING_BASE_PATH) {
      process.env.EMBEDDING_BASE_PATH = ollamaUrl;
    }
    if (!process.env.EMBEDDING_MODEL_PREF) {
      process.env.EMBEDDING_MODEL_PREF = embedModel;
    }
  } else {
    // openai-oauth: supports local OAuth/LiteLLM loopback gateway OR BYO OpenAI API key.
    cloud = true;
    privacyNotice = OPENAI_PRIVACY_NOTICE;
    activeModel = validateSafeCloudModel(
      payload.activeModel || DEFAULT_OPENAI_MODEL
    );

    const requestedAuthMode = String(
      payload.openaiAuthMode ||
        (payload.openaiApiKey ? "openai-api-key" : "openai-oauth-gateway")
    ).trim();

    if (requestedAuthMode === "openai-api-key") {
      authModeUsed = "openai-api-key";
      llmProvider = "openai";
      let key = String(process.env.OPEN_AI_KEY ?? "").trim();
      if (payload.openaiApiKey !== undefined && payload.openaiApiKey !== null) {
        key = cleanKey(payload.openaiApiKey);
        if (!/^sk-[\w.-]+$/.test(key))
          throw new ModelChoiceError(
            "This does not look like a complete OpenAI key. It starts with sk- and has no spaces or quotes. Copy it again."
          );
      }
      if (!key)
        throw new ModelChoiceError(
          "OpenAI needs your own key. Enter it under the model button."
        );
      // Before anything is saved: with a wrong key the model that works now stays.
      await checkKey(key, activeModel);
      process.env.OPEN_AI_KEY = key;
      process.env.LLM_PROVIDER = "openai";
      process.env.OPEN_MODEL_PREF = activeModel;
    } else if (requestedAuthMode === "openai-oauth-gateway") {
      authModeUsed = "openai-oauth-gateway";
      llmProvider = "litellm";
      const gatewayUrl = assertLoopbackUrl(
        payload.oauthGatewayUrl || DEFAULT_OAUTH_GATEWAY_URL,
        DEFAULT_OAUTH_GATEWAY_URL
      );
      process.env.LLM_PROVIDER = "litellm";
      process.env.LITE_LLM_BASE_PATH = gatewayUrl;
      process.env.LITE_LLM_MODEL_PREF = activeModel;
      if (
        typeof payload.oauthToken === "string" &&
        payload.oauthToken.trim() &&
        !/[\r\n\0]/.test(payload.oauthToken)
      ) {
        process.env.LITE_LLM_API_KEY = payload.oauthToken.trim();
      }
    } else {
      throw new Error(
        `Invalid openaiAuthMode "${requestedAuthMode}". Must be "openai-oauth-gateway" or "openai-api-key".`
      );
    }

    // Keep embeddings 100% local on loopback Ollama even when cloud chat is selected.
    if (!process.env.EMBEDDING_ENGINE) process.env.EMBEDDING_ENGINE = "ollama";
    if (!process.env.EMBEDDING_BASE_PATH) {
      process.env.EMBEDDING_BASE_PATH = ollamaUrl;
    }
    if (!process.env.EMBEDDING_MODEL_PREF) {
      process.env.EMBEDDING_MODEL_PREF = embedModel;
    }
  }

  // Persist ONLY non-secret profile metadata to atlas.config.json!
  const current = readAtlasConfig();
  const savedConfig = writeAtlasConfigAtomic({
    ...current,
    hardwareProfile: requestedProfile,
    modelMode,
    activeModel,
  });

  // In production server runtime, persist updated runtime ENV via AnythingLLM's dumpENV().
  if (
    !skipEnvDump &&
    process.env.NODE_ENV === "production" &&
    process.env.ATLAS_SKIP_ENV_DUMP !== "1"
  ) {
    try {
      const { dumpENV } = require("../helpers/updateENV");
      if (typeof dumpENV === "function") dumpENV();
    } catch {
      // Non-fatal in headless or read-only environments
    }
  }

  return {
    success: true,
    modelMode,
    hardwareProfile: savedConfig.hardwareProfile,
    activeModel: savedConfig.activeModel,
    embedModel,
    llmProvider,
    authMode: authModeUsed,
    cloud,
    privacyNotice,
    ...(notice ? { notice } : {}),
    config: savedConfig,
  };
}

module.exports = {
  ALLOWED_LOCAL_MODELS,
  ALLOWED_LOCAL_MODELS_SET,
  ModelChoiceError,
  readComputer,
  DEFAULT_EMBED_MODEL,
  DEFAULT_VISION_MODEL,
  DEFAULT_OPENAI_MODEL,
  DEFAULT_OAUTH_GATEWAY_URL,
  OPENAI_PRIVACY_NOTICE,
  ABLITERATED_NOTICE,
  LOCAL_PRIVACY_NOTICE,
  validateAllowedLocalModel,
  validateSafeCloudModel,
  isModelInstalled,
  fetchInstalledOllamaModels,
  classifyHardwareTier,
  buildSetupRecommendations,
  getSetupRecommendations,
  startModelInstallJob,
  getInstallJobStatus,
  waitForInstallJob,
  listInstallJobs,
  applyModelProfile,
  backToLocalModel,
  cleanKey,
};
