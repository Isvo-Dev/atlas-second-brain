const os = require("os");
const { getOllamaUrl, sidecarJson } = require("./config");

let lastCpuTotals = null;

function clampPercent(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return 0;
  return Math.round(Math.max(0, Math.min(100, num)) * 10) / 10;
}

function readCpuSnapshot() {
  const cpus = os.cpus() || [];
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    const t = cpu.times || {};
    const cpuTotal =
      (t.user || 0) +
      (t.nice || 0) +
      (t.sys || 0) +
      (t.idle || 0) +
      (t.irq || 0);
    idle += t.idle || 0;
    total += cpuTotal;
  }
  return { idle, total };
}

async function sampleCpuPercent() {
  let first = lastCpuTotals;
  if (!first) {
    first = readCpuSnapshot();
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  const second = readCpuSnapshot();
  lastCpuTotals = second;
  const dTotal = second.total - first.total;
  const dIdle = second.idle - first.idle;
  if (dTotal > 0) {
    return clampPercent(((dTotal - dIdle) / dTotal) * 100);
  }
  const load1 = os.loadavg()[0] || 0;
  const count = Math.max(1, (os.cpus() || []).length);
  return clampPercent((load1 / count) * 100);
}

async function probeLoopbackOllama(ollamaUrl) {
  try {
    const res = await fetch(`${ollamaUrl}/api/ps`, {
      method: "GET",
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) {
      return {
        ollama_configured: true,
        ollama_reachable: false,
        ollama_models_loaded: [],
      };
    }
    const parsed = await res.json().catch(() => ({}));
    const models = Array.isArray(parsed?.models)
      ? parsed.models
          .map((m) => (typeof m?.name === "string" ? m.name.trim() : m?.model))
          .filter((name) => typeof name === "string" && name.length > 0)
      : [];
    return {
      ollama_configured: true,
      ollama_reachable: true,
      ollama_models_loaded: models,
    };
  } catch {
    return {
      ollama_configured: true,
      ollama_reachable: false,
      ollama_models_loaded: [],
    };
  }
}

function computeLoadLevel({ cpuPercent, ramPercent }) {
  const peak = Math.max(cpuPercent || 0, ramPercent || 0);
  if (peak >= 85) return "high";
  if (peak >= 65) return "moderate";
  return "low";
}

async function sampleNodeFallbackHardware() {
  const cpuPercent = await sampleCpuPercent();
  const totalBytes = os.totalmem() || 0;
  const freeBytes = os.freemem() || 0;
  const usedBytes = Math.max(0, totalBytes - freeBytes);
  const gb = 1024 ** 3;
  const ramTotalGb = Math.round((totalBytes / gb) * 100) / 100;
  const ramUsedGb = Math.round((usedBytes / gb) * 100) / 100;
  const ramPercent =
    totalBytes > 0 ? clampPercent((usedBytes / totalBytes) * 100) : 0;

  const platform = process.platform;
  const arch = process.arch;
  const cpuModel = (os.cpus()?.[0]?.model || "").trim();
  const isAppleSilicon =
    platform === "darwin" &&
    (arch === "arm64" || cpuModel.toLowerCase().includes("apple"));

  const ollamaUrl = getOllamaUrl();
  const ollamaInfo = await probeLoopbackOllama(ollamaUrl);

  const recommendedProfile =
    isAppleSilicon && ramTotalGb >= 24 ? "desktop-gpu" : "air-compact";
  const profileReason = isAppleSilicon
    ? `Apple Silicon unified memory (${Math.round(ramTotalGb)} GB RAM)`
    : `Node fallback host (${platform}/${arch}, ${Math.round(ramTotalGb)} GB RAM)`;

  const summaryParts = [
    `CPU ${Math.round(cpuPercent)}%`,
    isAppleSilicon
      ? `Unified ${ramUsedGb.toFixed(1)}/${Math.round(ramTotalGb)} GB (${Math.round(ramPercent)}%)`
      : `RAM ${Math.round(ramPercent)}%`,
    recommendedProfile,
  ];

  return {
    platform,
    arch,
    cpu_count: Math.max(1, (os.cpus() || []).length),
    cpu_percent: cpuPercent,
    ram_used_gb: ramUsedGb,
    ram_total_gb: ramTotalGb,
    ram_percent: ramPercent,
    unified_memory: isAppleSilicon,
    gpu_available: isAppleSilicon,
    gpu_backend: isAppleSilicon ? "apple-mps" : null,
    gpu_name: isAppleSilicon
      ? cpuModel || "Apple Silicon Unified GPU"
      : null,
    gpu_util_percent: null,
    vram_used_mib: isAppleSilicon ? Math.round(ramUsedGb * 1024 * 10) / 10 : null,
    vram_total_mib: isAppleSilicon ? Math.round(ramTotalGb * 1024 * 10) / 10 : null,
    vram_percent: isAppleSilicon ? ramPercent : null,
    gpu_temp_c: null,
    ...ollamaInfo,
    recommended_profile: recommendedProfile,
    profile_reason: profileReason,
    recommended_settings: {
      ollama_keep_alive: recommendedProfile === "desktop-gpu" ? "5m" : "2m",
      vision_model: "qwen3-vl:4b",
      chat_model: process.env.OLLAMA_MODEL_PREF || "qwen3:4b-instruct",
      embed_model: process.env.EMBEDDING_MODEL_PREF || "bge-m3:latest",
      ocr_threads: ramTotalGb <= 8.5 ? 2 : 4,
      max_vision_frames: recommendedProfile === "desktop-gpu" ? 12 : 8,
      docling_device: isAppleSilicon ? "mps" : "cpu",
    },
    load_level: computeLoadLevel({ cpuPercent, ramPercent }),
    sampled_at: new Date().toISOString(),
    summary: summaryParts.join(" · "),
  };
}

async function getAtlasHardware() {
  const sidecarRes = await sidecarJson("/hardware", { timeoutMs: 2500 });
  const ollamaUrl = getOllamaUrl();
  const activeChatModel = process.env.OLLAMA_MODEL_PREF || "qwen3:4b-instruct";
  const activeEmbedModel = process.env.EMBEDDING_MODEL_PREF || "bge-m3:latest";

  if (sidecarRes.ok && sidecarRes.data && typeof sidecarRes.data === "object") {
    const sample = { ...sidecarRes.data };
    // If sidecar was started without --ollama-url, enrich with loopback Ollama probe from server.
    if (!sample.ollama_configured) {
      const ollamaInfo = await probeLoopbackOllama(ollamaUrl);
      Object.assign(sample, ollamaInfo);
    }
    return {
      ...sample,
      source: "sidecar",
      sidecar_reachable: true,
      local_only: true,
      active_chat_model: activeChatModel,
      active_embed_model: activeEmbedModel,
      ollama_url: ollamaUrl,
      telemetry_disabled: process.env.DISABLE_TELEMETRY === "true",
    };
  }

  const fallback = await sampleNodeFallbackHardware();
  return {
    ...fallback,
    source: "node-fallback",
    sidecar_reachable: false,
    local_only: true,
    active_chat_model: activeChatModel,
    active_embed_model: activeEmbedModel,
    ollama_url: ollamaUrl,
    telemetry_disabled: process.env.DISABLE_TELEMETRY === "true",
  };
}

module.exports = {
  getAtlasHardware,
  sampleNodeFallbackHardware,
  probeLoopbackOllama,
};
