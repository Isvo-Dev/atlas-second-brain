import React from "react";
import { useAtlas } from "./AtlasContext";
import "./settings.css";

function shortGpuLabel(hw) {
  if (!hw) return "CPU";
  if (hw.unified_memory) return "Apple Silicon";
  if (hw.gpu_available && hw.gpu_name) {
    return String(hw.gpu_name)
      .replace(/^NVIDIA\s+GeForce\s+/i, "")
      .replace(/\s+Laptop\s+GPU$/i, "")
      .trim();
  }
  return "CPU";
}

/** "7 of 16 GB used", or what is known instead of it. */
function memoryLabel(hw) {
  if (!hw?.ram_total_gb) return "memory not known yet";
  return `${Math.round(Number(hw.ram_used_gb || 0))} of ${Math.round(hw.ram_total_gb)} GB used`;
}

function barTone(pct) {
  const n = Number(pct || 0);
  if (n >= 85) return "is-rose";
  if (n >= 65) return "is-amber";
  return "is-emerald";
}

function Meter({ name, value, percent }) {
  return (
    <div className="atlas-set-meter">
      <div>
        <span>{name}</span>
        <span className="atlas-set-quiet">{value}</span>
      </div>
      <div className="atlas-hw-bar-track">
        <div
          className={`atlas-hw-bar-fill ${barTone(percent)}`}
          style={{ width: `${Math.min(100, Number(percent || 0))}%` }}
        />
      </div>
    </div>
  );
}

/** How busy this computer is, and which models it holds in memory. */
export function HardwareReadout() {
  const { hardware, hardwareError } = useAtlas();
  if (!hardware)
    return (
      <p className="atlas-help">
        {hardwareError
          ? "Atlas cannot read this computer right now. Try again in a moment."
          : "Reading this computer."}
      </p>
    );

  const loadedModels = Array.isArray(hardware.ollama_models_loaded)
    ? hardware.ollama_models_loaded
    : [];
  const percent = (value) => `${Math.round(Number(value || 0))}%`;

  return (
    <div className="atlas-set-stack">
      <Meter
        name="Memory"
        value={
          hardware.ram_total_gb
            ? memoryLabel(hardware)
            : `${percent(hardware.ram_percent)} used`
        }
        percent={hardware.ram_percent}
      />
      <Meter
        name="Processor"
        value={`${percent(hardware.cpu_percent)} busy`}
        percent={hardware.cpu_percent}
      />
      {hardware.gpu_available && !hardware.unified_memory && (
        <Meter
          name={`Graphics card (${shortGpuLabel(hardware)})`}
          value={
            hardware.vram_total_mib
              ? `${(Number(hardware.vram_used_mib || 0) / 1024).toFixed(1)} of ${(Number(hardware.vram_total_mib) / 1024).toFixed(0)} GB used`
              : `${percent(hardware.gpu_util_percent)} busy`
          }
          percent={hardware.vram_percent}
        />
      )}
      <div className="atlas-row atlas-set-wrap">
        <div className="atlas-set-break">
          <div className="atlas-set-row-title">Models on this computer</div>
          <div className="atlas-meta">
            {loadedModels.length === 0
              ? "No model is in memory right now."
              : `In memory now: ${loadedModels
                  .map((m) => (typeof m === "string" ? m : m?.name || m?.model))
                  .join(", ")}`}
          </div>
        </div>
        <span
          className={`atlas-badge ${
            hardware.ollama_reachable ? "is-emerald" : "is-amber"
          }`}
        >
          {hardware.ollama_reachable ? "Ready" : "Not running"}
        </span>
      </div>
    </div>
  );
}
