import { Link } from "react-router-dom";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { DownloadSimple, CircleNotch } from "@phosphor-icons/react";
import showToast from "@/utils/toast";
import AtlasAPI from "./api";
import { useAtlas } from "./AtlasContext";
import { activeModelInfo, isActiveChoice } from "./answerRule.mjs";
import DownloadQuestion from "./DownloadQuestion";
import OnlineAiQuestion from "./OnlineAiQuestion";
import { ATLAS_MODEL_CHANGED_EVENT } from "./events";
import {
  CHOICES,
  DEFAULT_OPENAI_MODEL,
  choiceText,
  cleanKey,
  memoryNote,
  modelChoice,
  modelName,
  openAiModels,
  sentOnline,
} from "./modelChoice.mjs";
import "./settings.css";

export default function AtlasModelWizardCard({
  system = null,
  onApplied,
  children,
}) {
  const { config, updateConfig } = useAtlas();
  // Unknown is not off: the server decides, and says so.
  const onlineAiOff = Boolean(config.services) && config.onlineAi !== true;
  const [recs, setRecs] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [selectedMode, setSelectedMode] = useState(null);
  const [openaiAuthMode, setOpenaiAuthMode] = useState("openai-api-key");
  const [openaiModel, setOpenaiModel] = useState(DEFAULT_OPENAI_MODEL);
  const [oauthGatewayUrl, setOauthGatewayUrl] = useState(
    "http://127.0.0.1:4000/v1"
  );
  const [gatewayEdited, setGatewayEdited] = useState(false);
  const [openaiApiKey, setOpenaiApiKey] = useState("");
  const [applying, setApplying] = useState(false);

  // { [modelTag]: { jobId, status, percent, statusText, error } }
  const [installJobs, setInstallJobs] = useState({});
  // The models a person is asked about before they are downloaded.
  const [asking, setAsking] = useState(null);
  const pollTimersRef = useRef({});
  const prefilledRef = useRef(false);

  const loadRecommendations = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await AtlasAPI.getSetupRecommendations();
      setRecs(data);
      // Start from what is active, but never undo a choice made since then.
      if (!prefilledRef.current) {
        prefilledRef.current = true;
        const setup = data?.currentSetup;
        const { mode } = activeModelInfo(setup);
        if (mode) setSelectedMode((prev) => prev || mode);
        if (mode === "openai-oauth") {
          if (setup.activeModel) setOpenaiModel(setup.activeModel);
          if (setup.llmProvider === "litellm")
            setOpenaiAuthMode("openai-oauth-gateway");
        }
      }
    } catch (err) {
      setRecs(null);
      setError(err?.message || "Could not load the model settings.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadRecommendations();
    const timers = pollTimersRef.current;
    return () => {
      Object.values(timers).forEach((id) => clearInterval(id));
    };
  }, [loadRecommendations]);

  async function handleInstallModel(modelTag) {
    if (!modelTag) return;
    try {
      const job = await AtlasAPI.installLocalModel(modelTag);
      const jobId = job?.jobId;
      setInstallJobs((prev) => ({
        ...prev,
        [modelTag]: {
          jobId,
          status: job?.status || "queued",
          percent: job?.percent ?? 0,
          statusText: job?.statusText || "Starting download...",
        },
      }));
      showToast(`Started downloading ${modelTag}.`, "info");

      if (!jobId) return;
      if (pollTimersRef.current[modelTag]) {
        clearInterval(pollTimersRef.current[modelTag]);
      }

      pollTimersRef.current[modelTag] = setInterval(async () => {
        try {
          const st = await AtlasAPI.getInstallStatus(jobId);
          setInstallJobs((prev) => ({
            ...prev,
            [modelTag]: {
              jobId,
              status: st?.status || "running",
              percent: st?.percent ?? 0,
              statusText: st?.statusText || "Downloading...",
              error: st?.error || null,
            },
          }));
          if (st?.status === "completed") {
            clearInterval(pollTimersRef.current[modelTag]);
            delete pollTimersRef.current[modelTag];
            showToast(`${modelTag} is installed.`, "success");
            loadRecommendations();
          } else if (st?.status === "failed") {
            clearInterval(pollTimersRef.current[modelTag]);
            delete pollTimersRef.current[modelTag];
            showToast(st?.error || `Failed to install ${modelTag}.`, "error");
          }
        } catch {
          clearInterval(pollTimersRef.current[modelTag]);
          delete pollTimersRef.current[modelTag];
        }
      }, 1500);
    } catch (err) {
      showToast(
        err?.message || `Failed to start download for ${modelTag}.`,
        "error"
      );
    }
  }

  async function handleApplyProfile(localModel) {
    setApplying(true);
    try {
      const payload = {
        modelMode: selectedMode,
        hardwareProfile: recs?.recommendedProfile || "auto",
      };

      if (selectedMode === "openai-oauth") {
        payload.openaiAuthMode = openaiAuthMode;
        payload.activeModel = openaiModel.trim() || DEFAULT_OPENAI_MODEL;
        if (openaiAuthMode === "openai-oauth-gateway") {
          payload.oauthGatewayUrl = oauthGatewayUrl.trim();
        } else if (cleanKey(openaiApiKey)) {
          payload.openaiApiKey = cleanKey(openaiApiKey);
        }
      } else if (localModel) {
        payload.activeModel = localModel;
      }

      const res = await AtlasAPI.applyModelProfile(payload);
      setOpenaiApiKey("");
      setGatewayEdited(false);
      const appliedName = res?.activeModel || payload.activeModel;
      showToast(
        appliedName
          ? `Atlas now uses ${modelName(appliedName)}.`
          : "Model changed.",
        "success"
      );
      window.dispatchEvent(new Event(ATLAS_MODEL_CHANGED_EVENT));
      await loadRecommendations();
      if (typeof onApplied === "function") onApplied(res);
    } catch (err) {
      showToast(err?.message || "Could not change the model.", "error");
    } finally {
      setApplying(false);
    }
  }

  async function turnOnOnlineAi() {
    const saved = await updateConfig({ onlineAi: true });
    if (saved?.ok) {
      showToast("Online AI is on.", "warning");
      window.dispatchEvent(new Event(ATLAS_MODEL_CHANGED_EVENT));
    } else showToast(saved?.error || "Could not turn on online AI.", "error");
  }

  const options = CHOICES.flatMap(
    ({ id }) => recs?.options?.find((option) => option.id === id) ?? []
  );
  const chosenOption = options.find((o) => o.id === selectedMode) || null;
  const shown = new Map(
    options.map((o) => [o.id, modelChoice(o, recs, system)])
  );
  const suggestion = options.find((o) => shown.get(o.id).suggested) || null;
  const suggested = suggestion && shown.get(suggestion.id).suggested;
  const suggestedMissing =
    Boolean(suggestion?.betterModel) ||
    suggestion?.missingModels?.includes(suggested);
  const suggestedJob = installJobs[suggested];
  const suggestedBusy =
    suggestedJob && !["completed", "failed"].includes(suggestedJob.status);
  const hw = recs?.hardware || null;
  const setup = recs?.currentSetup || null;
  const active = activeModelInfo(setup, system);
  const searchEngine = system?.EmbeddingEngine;
  const searchIsOnline =
    searchEngine && !["native", "ollama"].includes(searchEngine);

  const isOpenAi = selectedMode === "openai-oauth";
  const usesGateway = openaiAuthMode === "openai-oauth-gateway";
  const needsKey =
    isOpenAi &&
    !usesGateway &&
    !setup?.openaiKeyConfigured &&
    !openaiApiKey.trim();
  const chosenModel = isOpenAi
    ? openaiModel.trim() || DEFAULT_OPENAI_MODEL
    : shown.get(selectedMode)?.model;
  const unchanged =
    isActiveChoice(setup, system, {
      mode: selectedMode,
      provider: isOpenAi ? (usesGateway ? "litellm" : "openai") : "ollama",
      model: chosenModel,
    }) &&
    !(isOpenAi && usesGateway && gatewayEdited) &&
    !(isOpenAi && !usesGateway && openaiApiKey.trim());

  return (
    <>
      <section
        className="atlas-card"
        data-testid="atlas-active-model-card"
        aria-labelledby="atlas-active-model-title"
        aria-live="polite"
      >
        <div className="atlas-card-header">
          <h2 id="atlas-active-model-title" className="atlas-card-title">
            Active model
          </h2>
          {active.cloud !== null && (
            <span
              className={`atlas-badge ${active.cloud ? "is-amber" : "is-emerald"}`}
            >
              {active.cloud ? "Online" : "On this computer"}
            </span>
          )}
        </div>
        {loading && !recs ? (
          <p className="atlas-help">Checking which model is active.</p>
        ) : (
          <div className="atlas-set-stack">
            <p
              className="atlas-set-active-name"
              data-testid="atlas-active-model-name"
            >
              {modelName(active.name) || "Name unknown"}
            </p>
            <p
              className="atlas-card-desc"
              data-testid="atlas-active-model-where"
            >
              {active.where}
            </p>
            {active.cloud && onlineAiOff && (
              <p
                className="atlas-card-desc"
                data-testid="atlas-active-model-blocked"
              >
                Online AI is off, so Atlas does not use this model now.{" "}
                <Link to="/settings/atlas/privacy" className="underline">
                  Change this
                </Link>
              </p>
            )}
            {searchIsOnline && !onlineAiOff && (
              <p className="atlas-card-desc">
                Text from your sources and questions also goes to the search
                provider &quot;{searchEngine}&quot;.
              </p>
            )}
            <p className="atlas-help">
              A workspace can use its own model. You can see and change that in
              its answer settings.
            </p>
          </div>
        )}
        {error && (
          <div className="atlas-backup-error" role="alert">
            {error}
          </div>
        )}
        {!loading && !recs && (
          <button
            type="button"
            className="atlas-btn"
            style={{ marginTop: "10px" }}
            data-testid="atlas-active-model-retry"
            onClick={loadRecommendations}
          >
            Try again
          </button>
        )}
      </section>

      <div className="atlas-card" data-testid="atlas-model-wizard-card">
        <h2 className="atlas-card-title">Choose a model</h2>
        <p className="atlas-card-desc">
          The model writes the answers. Your sources are searched in the same
          way with each choice.
        </p>

        <div
          className="atlas-model-grid"
          role="radiogroup"
          aria-label="Model choice"
        >
          {options.map((opt) => {
            const isSelected = selectedMode === opt.id;
            const { inUse, model, missing } = shown.get(opt.id);
            const text = choiceText(opt.id);
            const note = memoryNote(opt);

            return (
              <div
                key={opt.id}
                className={`atlas-model-option atlas-set-option ${isSelected ? "is-selected" : ""}`}
              >
                <label>
                  <input
                    type="radio"
                    name="atlas-model-mode"
                    data-testid={`atlas-model-choice-${opt.id}`}
                    checked={isSelected}
                    onChange={() => setSelectedMode(opt.id)}
                  />
                  <span className="atlas-set-break">
                    <span className="atlas-set-row-title">
                      {text.name}
                      {inUse && (
                        <span className="atlas-badge is-indigo">In use</span>
                      )}
                      {opt.recommended && !inUse && (
                        <span className="atlas-badge">Recommended</span>
                      )}
                    </span>
                    <span
                      className="atlas-card-desc"
                      style={{ display: "block", color: "var(--atlas-ink)" }}
                    >
                      {text.good}
                    </span>
                    <span
                      className="atlas-card-desc"
                      style={{ display: "block" }}
                    >
                      {text.limit} {note}
                    </span>
                    {!opt.cloud && (
                      <span className="atlas-field-label">
                        {modelName(model)}
                      </span>
                    )}
                  </span>
                </label>

                {missing.length > 0 ? (
                  <div className="atlas-set-actions">
                    {missing.map((tag) => {
                      const job = installJobs[tag];
                      const busy =
                        job &&
                        job.status !== "completed" &&
                        job.status !== "failed";
                      return (
                        <button
                          key={tag}
                          type="button"
                          className="atlas-btn atlas-btn-subtle"
                          data-testid={`atlas-model-install-${opt.id}`}
                          disabled={busy || !recs?.ollamaReachable}
                          onClick={() => setAsking(tag)}
                        >
                          {busy ? (
                            <CircleNotch size={14} className="animate-spin" />
                          ) : (
                            <DownloadSimple size={14} />
                          )}
                          <span className="atlas-set-break">
                            {busy
                              ? `${tag} (${job.percent ?? 0}%)`
                              : `Install ${tag}`}
                          </span>
                        </button>
                      );
                    })}
                    <span className="atlas-field-label">
                      {recs?.ollamaReachable
                        ? opt.cloud
                          ? "Needed on this computer to search your sources."
                          : "Needed on this computer before you use this choice."
                        : "The local model program is not running, so Atlas cannot check or install its models."}
                    </span>
                  </div>
                ) : (
                  !opt.cloud && (
                    <span className="atlas-badge">On this computer</span>
                  )
                )}
              </div>
            );
          })}
        </div>

        {asking && (
          <DownloadQuestion
            tags={[asking]}
            onCancel={() => setAsking(null)}
            onDownload={() => {
              setAsking(null);
              handleInstallModel(asking);
            }}
          />
        )}

        {/* Extra fields when OpenAI is chosen */}
        {isOpenAi && onlineAiOff && (
          <OnlineAiQuestion
            onYes={turnOnOnlineAi}
            onCancel={() => setSelectedMode(active.mode)}
          />
        )}
        {isOpenAi && !onlineAiOff && (
          <div className="atlas-set-panel">
            <div
              className="atlas-segmented"
              role="group"
              aria-label="How Atlas connects to OpenAI"
              style={{ flexWrap: "wrap", justifySelf: "start" }}
            >
              <button
                type="button"
                data-testid="atlas-openai-key"
                aria-pressed={!usesGateway}
                className={`atlas-segmented-btn ${usesGateway ? "" : "is-active"}`}
                onClick={() => setOpenaiAuthMode("openai-api-key")}
              >
                OpenAI key
              </button>
              <button
                type="button"
                data-testid="atlas-openai-gateway"
                aria-pressed={usesGateway}
                className={`atlas-segmented-btn ${usesGateway ? "is-active" : ""}`}
                onClick={() => setOpenaiAuthMode("openai-oauth-gateway")}
              >
                ChatGPT account
              </button>
            </div>
            <p className="atlas-help">
              {usesGateway
                ? "Uses a gateway that you run on this computer. The address is local, but the chat text still goes to OpenAI: " +
                  `${sentOnline()}.`
                : `These go straight to OpenAI: ${sentOnline()}. OpenAI bills your key for each use.`}
            </p>

            <div className="atlas-set-fields">
              <label className="atlas-field-label">
                OpenAI model
                <select
                  className="atlas-input"
                  data-testid="atlas-openai-model"
                  value={openaiModel}
                  onChange={(e) => setOpenaiModel(e.target.value)}
                >
                  {openAiModels(openaiModel).map(([id, about]) => (
                    <option key={id} value={id}>
                      {id}: {about}
                    </option>
                  ))}
                </select>
              </label>
              {usesGateway ? (
                <label className="atlas-field-label">
                  Gateway address on this computer
                  <input
                    type="url"
                    className="atlas-input"
                    data-testid="atlas-openai-gateway-url"
                    value={oauthGatewayUrl}
                    onChange={(e) => {
                      setOauthGatewayUrl(e.target.value);
                      setGatewayEdited(true);
                    }}
                    placeholder="http://127.0.0.1:4000/v1"
                  />
                </label>
              ) : (
                <label className="atlas-field-label">
                  {setup?.openaiKeyConfigured
                    ? "OpenAI key (one is saved, leave empty to keep it)"
                    : "OpenAI key (saved on this computer)"}
                  <input
                    type="password"
                    className="atlas-input"
                    data-testid="atlas-openai-key-input"
                    value={openaiApiKey}
                    onChange={(e) => setOpenaiApiKey(e.target.value)}
                    placeholder="sk-..."
                    autoComplete="off"
                  />
                </label>
              )}
            </div>
          </div>
        )}

        <div
          className="atlas-set-actions atlas-set-between"
          style={{ marginTop: "12px" }}
        >
          <p className="atlas-help">
            {isOpenAi && onlineAiOff
              ? "Online AI is off, so nothing is sent."
              : !chosenOption
                ? "Choose a model to apply."
                : unchanged
                  ? "This is the active model."
                  : needsKey
                    ? "Enter your OpenAI key first."
                    : `Apply changes the model to ${modelName(chosenModel)}.`}
          </p>
          <button
            type="button"
            className="atlas-btn atlas-btn-primary"
            data-testid="atlas-model-apply"
            disabled={
              applying ||
              !chosenOption ||
              unchanged ||
              needsKey ||
              (isOpenAi && onlineAiOff)
            }
            onClick={() => handleApplyProfile(chosenModel)}
          >
            {applying && <CircleNotch size={14} className="animate-spin" />}
            <span>{applying ? "Applying..." : "Apply"}</span>
          </button>
        </div>

        <details
          className="atlas-details"
          data-testid="atlas-model-details"
          style={{ marginTop: "8px" }}
        >
          <summary>Details</summary>
          <div className="atlas-row atlas-set-wrap">
            <div className="atlas-set-break">
              <div className="atlas-set-row-title">
                What Atlas found on this computer
              </div>
              <div className="atlas-card-desc">
                {hw
                  ? `${hw.platform}/${hw.arch} · ${hw.ramTotalGb} GB memory${
                      hw.gpuAvailable
                        ? ` · ${hw.gpuName || hw.gpuBackend || "GPU"}${
                            hw.vramTotalGb ? ` (${hw.vramTotalGb} GB)` : ""
                          }`
                        : " · no separate graphics card found"
                    }`
                  : "Not read yet."}
              </div>
              {recs?.profileReason && (
                <div className="atlas-card-desc">{recs.profileReason}</div>
              )}
            </div>
            <div className="atlas-set-actions">
              {recs?.recommendedProfile && (
                <span className="atlas-badge">{recs.recommendedProfile}</span>
              )}
              <button
                type="button"
                className="atlas-btn"
                data-testid="atlas-model-detect"
                disabled={loading}
                onClick={loadRecommendations}
              >
                {loading ? "Checking..." : "Check again"}
              </button>
            </div>
          </div>
          {suggested && selectedMode === suggestion.id && (
            <div className="atlas-row atlas-set-wrap">
              <div className="atlas-set-break">
                <div className="atlas-set-row-title">Another model</div>
                <div className="atlas-card-desc">
                  Atlas suggests {suggested} for this computer. The model in use
                  works too.
                </div>
              </div>
              <button
                type="button"
                className="atlas-btn"
                data-testid="atlas-model-suggested"
                disabled={
                  applying ||
                  suggestedBusy ||
                  (suggestedMissing && !recs?.ollamaReachable)
                }
                onClick={() =>
                  suggestedMissing
                    ? setAsking(suggested)
                    : handleApplyProfile(suggested)
                }
              >
                {suggestedBusy
                  ? `${suggested} (${suggestedJob.percent ?? 0}%)`
                  : suggestedMissing
                    ? `Download ${suggested}`
                    : `Use ${suggested}`}
              </button>
            </div>
          )}
          {children}
        </details>
      </div>
    </>
  );
}
