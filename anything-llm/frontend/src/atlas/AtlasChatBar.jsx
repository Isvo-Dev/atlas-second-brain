import React, { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  ShieldCheck,
  ShieldWarning,
  GlobeHemisphereWest,
  CaretDown,
  Check,
  CircleNotch,
  DownloadSimple,
  GearSix,
} from "@phosphor-icons/react";
import { useTranslation } from "react-i18next";
import System from "@/models/system";
import Workspace from "@/models/workspace";
import paths from "@/utils/paths";
import showToast from "@/utils/toast";
import {
  getSessionReasoningEffort,
  setSessionReasoningEffort,
} from "@/utils/chat/reasoningEffort";
import AnchoredMenu from "@/components/WorkspaceChat/ChatContainer/AnchoredMenu";
import { THREAD_FORK_EVENT } from "@/components/Sidebar/ActiveWorkspaces/ThreadContainer";
import { TOGGLE_LLM_SELECTOR_EVENT } from "@/components/WorkspaceChat/ChatContainer/PromptInput/LLMSelector/action";
import AtlasAPI from "./api";
import { useAtlas } from "./AtlasContext";
import { ATLAS_MODEL_CHANGED_EVENT, CHOOSE_OPENAI_EVENT } from "./events";
import { workspaceModelInfo } from "./answerRule.mjs";
import DownloadQuestion from "./DownloadQuestion";
import OnlineAiQuestion from "./OnlineAiQuestion";
import {
  CHOICES,
  DEFAULT_OPENAI_MODEL,
  choiceText,
  cleanKey,
  memoryNote,
  modelChoice,
  modelName,
  openAiModels,
} from "./modelChoice.mjs";
import TemporaryChatButton from "./temporary/TemporaryChatButton";
import "./composer.css";

export { ATLAS_MODEL_CHANGED_EVENT };

// Where the row in the message box is narrow, as on a phone.
const SHORT_NAMES = {
  ...Object.fromEntries(CHOICES.map(({ name, short }) => [name, short])),
  "Model unknown": "Model",
};

/**
 * The left side of the row in the message box. `children` are its first
 * buttons, the paperclip and Skills. Then come the model and a temporary chat.
 * @param {Object} props
 * @param {{slug: string}|null} props.workspace
 * @param {string|null} props.threadSlug - the open thread
 * @param {string|null} props.effortSession - where the thinking effort is kept
 * @param {boolean} props.hasTalk - the open chat has questions and answers
 * @param {boolean} props.isSending - the first question is leaving for its chat
 * @param {import("./temporary/opening.mjs").About} props.about - the source and the passage of the next question
 */
export default function AtlasChatBar({
  workspace,
  threadSlug = null,
  effortSession = null,
  hasTalk = false,
  isSending = false,
  about,
  children,
}) {
  return (
    <div className="atlas-chat-bar" data-testid="atlas-chat-bar">
      {children}
      {workspace?.slug && (
        <>
          <ModelMenu
            workspace={workspace}
            threadSlug={threadSlug}
            effortSession={effortSession}
            hasTalk={hasTalk}
          />
          <TemporaryChatButton
            workspace={workspace}
            threadSlug={threadSlug}
            isSending={isSending}
            about={about}
          />
        </>
      )}
    </div>
  );
}

/** Which model answers, where the text goes, and how hard it thinks. */
function ModelMenu({ workspace, threadSlug, effortSession, hasTalk }) {
  const navigate = useNavigate();
  const params = useParams();
  const thread = threadSlug ?? params.threadSlug ?? null;
  const { config, updateConfig } = useAtlas();
  // Unknown is not off: the server decides, and says so.
  const onlineAiOff = Boolean(config?.services) && config.onlineAi !== true;
  const [recs, setRecs] = useState(null);
  const [system, setSystem] = useState(null);
  const [open, setOpen] = useState(false);
  const [switchingMode, setSwitchingMode] = useState(null);
  const [showOpenAiForm, setShowOpenAiForm] = useState(false);
  const [openaiApiKey, setOpenaiApiKey] = useState("");
  const [openaiModel, setOpenaiModel] = useState(DEFAULT_OPENAI_MODEL);
  const [installProgress, setInstallProgress] = useState(null);
  // The choice whose models a person is asked about before a download.
  const [asking, setAsking] = useState(null);
  // The online service in use that waits for a yes in this chat.
  const [waiting, setWaiting] = useState(null);
  const buttonRef = useRef(null);
  const pollRef = useRef(null);

  const loadRecs = useCallback(async () => {
    try {
      const [data, keys] = await Promise.all([
        AtlasAPI.getSetupRecommendations(),
        System.keys().catch(() => null),
      ]);
      setSystem(keys);
      if (data) {
        setRecs(data);
        if (data?.currentSetup?.openaiModel) {
          setOpenaiModel(data.currentSetup.openaiModel);
        }
      }
    } catch {
      /* backend booting */
    }
  }, []);

  useEffect(() => {
    loadRecs();
    const onModelChanged = () => loadRecs();
    window.addEventListener(ATLAS_MODEL_CHANGED_EVENT, onModelChanged);
    return () => {
      window.removeEventListener(ATLAS_MODEL_CHANGED_EVENT, onModelChanged);
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [workspace?.slug, loadRecs]);

  // Atlas may not have been ready when the page opened.
  useEffect(() => {
    if (open && !recs) loadRecs();
  }, [open]);

  const closeMenu = useCallback(() => {
    setOpen(false);
    setShowOpenAiForm(false);
    setAsking(null);
  }, []);

  useEffect(() => {
    const onShortcut = () => setOpen(true);
    window.addEventListener(TOGGLE_LLM_SELECTOR_EVENT, onShortcut);
    return () =>
      window.removeEventListener(TOGGLE_LLM_SELECTOR_EVENT, onShortcut);
  }, []);

  const modelInfo = workspaceModelInfo(recs?.currentSetup, system, workspace);
  const currentMode = recs?.currentSetup?.modelMode || null;
  const openaiKeyConfigured = Boolean(recs?.currentSetup?.openaiKeyConfigured);
  const isCloud = modelInfo.cloud === true;
  const isLocal = modelInfo.cloud === false;
  const isAbliterated =
    !modelInfo.own && modelInfo.mode === "local-qwen-abliterated";

  const localChoice = (id) =>
    modelChoice(
      recs?.options?.find((o) => o.id === id),
      recs,
      system
    );
  const local = localChoice("local-qwen");
  const ablit = localChoice("local-qwen-abliterated");
  const ablitOpt = recs?.options?.find(
    ({ id }) => id === "local-qwen-abliterated"
  );
  const openAiInUse = !modelInfo.own && modelInfo.mode === "openai-oauth";

  /** The server knows. When it does not answer, the question is asked. */
  async function waitsForYes(provider = null) {
    try {
      const [first] = await AtlasAPI.earlierTalk(
        workspace.slug,
        thread,
        provider
      );
      return first ?? null;
    } catch {
      return provider;
    }
  }

  // An online model can be chosen in another chat or in Settings. Then this
  // chat asks when it opens. The server sends nothing before the yes.
  useEffect(() => {
    let left = false;
    setWaiting(null);
    if (hasTalk && recs && !onlineAiOff)
      waitsForYes().then((provider) => {
        if (left || !provider) return;
        setWaiting(provider);
        setOpen(true);
      });
    return () => {
      left = true;
    };
  }, [workspace.slug, thread, hasTalk, recs, onlineAiOff]);

  async function switchToMode(modeId, extra = {}) {
    if (switchingMode) return;
    // The question comes first. The server refuses too.
    if (modeId === "openai-oauth" && onlineAiOff && !extra.saidYes) {
      setShowOpenAiForm(false);
      setAsking(modeId);
      return;
    }
    if (
      modeId === "openai-oauth" &&
      hasTalk &&
      !extra.saidYes &&
      (await waitsForYes("openai"))
    ) {
      setShowOpenAiForm(false);
      setAsking(modeId);
      return;
    }
    const opt = (recs?.options || []).find((o) => o.id === modeId);

    // If OpenAI API selected and no key configured yet (and none typed), reveal inline key input
    if (
      modeId === "openai-oauth" &&
      !openaiKeyConfigured &&
      !extra.openaiApiKey
    ) {
      setShowOpenAiForm(true);
      return;
    }

    setSwitchingMode(modeId);
    try {
      const payload = {
        modelMode: modeId,
        hardwareProfile: recs?.recommendedProfile || "auto",
      };
      if (modeId === "openai-oauth") {
        payload.openaiAuthMode = "openai-api-key";
        payload.activeModel = (
          extra.activeModel ||
          openaiModel ||
          DEFAULT_OPENAI_MODEL
        ).trim();
        if (extra.openaiApiKey) {
          payload.openaiApiKey = extra.openaiApiKey;
        }
      } else if (opt?.chatModel) {
        payload.activeModel = opt.chatModel;
      }

      const res = await AtlasAPI.applyModelProfile(payload);
      setOpenaiApiKey("");
      closeMenu();
      await loadRecs();
      window.dispatchEvent(new CustomEvent(ATLAS_MODEL_CHANGED_EVENT));

      const used = modelName(res?.activeModel || payload.activeModel);
      showToast(
        `${choiceText(modeId).name} (${used}) answers from now on.`,
        "success"
      );
      return true;
    } catch (err) {
      showToast(err?.message || "Could not switch the model.", "error");
    } finally {
      setSwitchingMode(null);
    }
  }

  /** Installs every missing model of a choice, one after the other. */
  async function installAndSwitch([tag, ...others], modeId) {
    function stop(message) {
      clearInterval(pollRef.current);
      pollRef.current = null;
      setInstallProgress(null);
      if (message) showToast(message, "error");
    }

    setInstallProgress({ modeId, percent: 0 });
    try {
      const job = await AtlasAPI.installLocalModel(tag);
      if (!job?.jobId) return stop(`Could not install ${tag}.`);
      showToast(`Downloading ${tag} to this computer.`, "info");
      if (pollRef.current) clearInterval(pollRef.current);
      const timer = setInterval(async () => {
        try {
          const st = await AtlasAPI.getInstallStatus(job.jobId);
          // A late answer, after this download was already dealt with.
          if (pollRef.current !== timer) return;
          if (st?.status === "completed") {
            stop();
            if (others.length) return installAndSwitch(others, modeId);
            await loadRecs();
            // The models of the choice in use were only put back.
            if (!localChoice(modeId).inUse) await switchToMode(modeId);
          } else if (st?.status === "failed") {
            stop(st?.error || `Could not install ${tag}.`);
          } else {
            setInstallProgress({ modeId, percent: st?.percent ?? 0 });
          }
        } catch {
          if (pollRef.current !== timer) return;
          stop(`Lost track of the download of ${tag}. Try Install again.`);
        }
      }, 1500);
      pollRef.current = timer;
    } catch (err) {
      stop(err?.message || `Could not install ${tag}.`);
    }
  }

  async function turnOnOnlineAi() {
    const saved = await updateConfig({ onlineAi: true });
    if (!saved?.ok) {
      showToast(saved?.error || "Could not turn on online AI.", "error");
      return;
    }
    setAsking(null);
    window.dispatchEvent(new CustomEvent(ATLAS_MODEL_CHANGED_EVENT));
    if (!openAiInUse) await sayYes();
    else if (!hasTalk || (await keepYes("openai"))) closeMenu();
  }

  async function keepYes(provider = null) {
    try {
      await AtlasAPI.sayYesToEarlierTalk(workspace.slug, thread, provider);
      return true;
    } catch {
      showToast("Atlas could not keep your answer. Try again.", "error");
      return false;
    }
  }

  /** The model in use may get this chat too. */
  async function continueHere() {
    if (!(await keepYes())) return;
    setWaiting(null);
    closeMenu();
  }

  /** The person read what goes to OpenAI. A key that was typed before is still there. */
  async function sayYes() {
    if (hasTalk && !(await keepYes("openai"))) return;
    setAsking(null);
    return switchToMode("openai-oauth", {
      saidYes: true,
      openaiApiKey: cleanKey(openaiApiKey) || undefined,
      activeModel: openaiModel,
    });
  }

  /** OpenAI answers in a new chat, so nothing of this one goes there. */
  async function startNewChat() {
    const { thread: fresh } = await Workspace.threads.new(workspace.slug);
    if (!fresh)
      return showToast("Could not start a new chat. Try again.", "error");
    window.dispatchEvent(new CustomEvent(THREAD_FORK_EVENT));
    navigate(paths.workspace.thread(workspace.slug, fresh.slug));
    if (waiting) return closeMenu();
    if (openaiKeyConfigured || openaiApiKey)
      await switchToMode("openai-oauth", {
        saidYes: true,
        openaiApiKey: cleanKey(openaiApiKey) || undefined,
      });
    else showToast("Add your OpenAI key under the model button.", "info");
  }

  function chooseOpenAi() {
    if (openAiInUse && !onlineAiOff) closeMenu();
    else switchToMode("openai-oauth");
  }

  // From the command palette. The newest state counts, so the listener stays the same.
  const fromPalette = useRef(null);
  fromPalette.current = () => {
    setOpen(true);
    if (recs && !(openAiInUse && !onlineAiOff)) chooseOpenAi();
  };
  useEffect(() => {
    const choose = (event) => {
      event.preventDefault();
      fromPalette.current();
    };
    window.addEventListener(CHOOSE_OPENAI_EVENT, choose);
    return () => window.removeEventListener(CHOOSE_OPENAI_EVENT, choose);
  }, []);

  // Then Atlas cannot tell what is installed, so it offers no download.
  const silent = ({ missing }) =>
    recs?.ollamaReachable === false && missing.length > 0;

  function chooseLocalModel({ missing, inUse }, modeId) {
    if (silent({ missing })) {
      showToast(
        "The program that runs your models (Ollama) does not answer. Start it, or wait a moment, and try again.",
        "error"
      );
      loadRecs();
    } else if (missing.length) setAsking(modeId);
    else if (inUse) closeMenu();
    else switchToMode(modeId);
  }

  /** Stands right under the choice it is about. */
  const askFor = ({ missing }, modeId) =>
    asking === modeId && (
      <DownloadQuestion
        tags={missing}
        onCancel={() => setAsking(null)}
        onDownload={() => {
          setAsking(null);
          installAndSwitch(missing, modeId);
        }}
      />
    );

  /** The label of a local choice: what a click on it does, or "Active". */
  function localAction({ missing, inUse }, modeId) {
    if (installProgress?.modeId === modeId)
      return `Installing ${installProgress.percent}%`;
    if (!recs) return "Checking...";
    if (silent({ missing })) return "Not answering";
    if (missing.length) return "Install";
    return inUse ? "Active" : "Switch";
  }

  const pillLabel = !modelInfo.known
    ? recs
      ? "Model unknown"
      : "Model"
    : ["openai", "litellm"].includes(modelInfo.provider) && isCloud
      ? "OpenAI"
      : isAbliterated
        ? "Without refusals"
        : isLocal
          ? "Local model"
          : modelInfo.provider;
  const modelsBusy = Boolean(switchingMode) || Boolean(installProgress);
  const PrivacyIcon = isCloud
    ? GlobeHemisphereWest
    : isLocal && !isAbliterated
      ? ShieldCheck
      : ShieldWarning;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        data-testid="atlas-privacy-model-pill"
        data-model-mode={currentMode}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Model: ${pillLabel}`}
        className="atlas-btn atlas-btn-quiet atlas-model-btn"
        onClick={() => (open ? closeMenu() : setOpen(true))}
        title={[modelName(modelInfo.name), modelInfo.where]
          .filter(Boolean)
          .join(". ")}
      >
        {modelsBusy ? (
          <CircleNotch size={16} className="animate-spin" />
        ) : (
          <PrivacyIcon
            size={16}
            className={
              isCloud ? "is-cloud" : isLocal && !isAbliterated ? "is-local" : ""
            }
          />
        )}
        <span className="atlas-model-name atlas-composer-label">
          {pillLabel}
        </span>
        <span className="atlas-model-name atlas-model-short">
          {SHORT_NAMES[pillLabel] ?? pillLabel}
        </span>
        <CaretDown
          size={12}
          className="atlas-composer-label"
          aria-hidden="true"
        />
      </button>

      {open && (
        <AnchoredMenu
          anchorRef={buttonRef}
          label="Choose a model"
          onClose={closeMenu}
          className="atlas-menu atlas-anchored-menu atlas-model-menu"
          data-testid="atlas-model-switcher-popover"
        >
          <p className="atlas-menu-note" data-testid="atlas-model-where">
            {modelInfo.own
              ? `This workspace has its own model. ${modelInfo.where} A choice here changes the model for the other workspaces only.`
              : modelInfo.where}
          </p>

          <div className="atlas-model-cards">
            <ModelChoice
              testId="atlas-switch-local-qwen"
              icon={ShieldCheck}
              text={choiceText("local-qwen")}
              model={local.model || (recs ? "Model unknown" : "")}
              selected={local.inUse}
              action={localAction(local, "local-qwen")}
              tone="is-emerald"
              disabled={modelsBusy || !recs}
              onClick={() => chooseLocalModel(local, "local-qwen")}
            />
            <ModelChoice
              testId="atlas-switch-local-abliterated"
              icon={ShieldWarning}
              text={choiceText("local-qwen-abliterated")}
              note={memoryNote(ablitOpt)}
              model={ablit.model || (recs ? "Model unknown" : "")}
              selected={ablit.inUse}
              action={localAction(ablit, "local-qwen-abliterated")}
              tone="is-emerald"
              disabled={modelsBusy || !recs}
              onClick={() => chooseLocalModel(ablit, "local-qwen-abliterated")}
            />
            <ModelChoice
              testId="atlas-switch-openai-api"
              icon={GlobeHemisphereWest}
              text={choiceText("openai-oauth")}
              model={openaiModel}
              selected={openAiInUse}
              action={
                switchingMode === "openai-oauth"
                  ? "Checking..."
                  : openAiInUse
                    ? onlineAiOff
                      ? "Online AI is off"
                      : "Active"
                    : openaiKeyConfigured
                      ? "Switch"
                      : "Add key"
              }
              tone="is-amber"
              disabled={modelsBusy || !recs}
              onClick={chooseOpenAi}
            />
          </div>
          {askFor(local, "local-qwen")}
          {askFor(ablit, "local-qwen-abliterated")}
          {waiting && !asking && (
            <OnlineAiQuestion
              off={false}
              inChat
              service={waiting}
              onYes={continueHere}
              onNewChat={startNewChat}
              onCancel={closeMenu}
            />
          )}
          {asking === "openai-oauth" && (
            <OnlineAiQuestion
              off={onlineAiOff}
              inChat
              onYes={onlineAiOff ? turnOnOnlineAi : sayYes}
              onNewChat={onlineAiOff ? null : startNewChat}
              onCancel={() => setAsking(null)}
            />
          )}

          {openaiKeyConfigured && !showOpenAiForm && !asking && !waiting && (
            <button
              type="button"
              data-testid="atlas-openai-inline-edit"
              className="atlas-btn atlas-btn-quiet"
              onClick={() => setShowOpenAiForm(true)}
            >
              Change the OpenAI model or key
            </button>
          )}

          {showOpenAiForm && (
            <OpenAiForm
              model={openaiModel}
              setModel={setOpenaiModel}
              apiKey={openaiApiKey}
              setApiKey={setOpenaiApiKey}
              keySaved={openaiKeyConfigured}
              switching={switchingMode === "openai-oauth"}
              disabled={modelsBusy}
              onCancel={() => {
                setOpenaiApiKey("");
                setShowOpenAiForm(false);
              }}
              onUse={() =>
                switchToMode("openai-oauth", {
                  openaiApiKey: cleanKey(openaiApiKey) || undefined,
                  activeModel: openaiModel,
                })
              }
            />
          )}

          <EffortChoice
            workspaceSlug={workspace.slug}
            session={effortSession}
          />

          <button
            type="button"
            className="atlas-menu-item atlas-menu-last"
            data-testid="atlas-model-settings-btn"
            onClick={() => {
              closeMenu();
              navigate(paths.settings.atlas("models"));
            }}
          >
            <GearSix size={18} aria-hidden="true" />
            Model settings
          </button>
        </AnchoredMenu>
      )}
    </>
  );
}

/** How hard the model thinks in this chat. Only for models that can choose. */
function EffortChoice({ workspaceSlug, session }) {
  const { t } = useTranslation();
  const params = useParams();
  const thread = session ?? params.threadSlug ?? null;
  const [options, setOptions] = useState([]);
  const [effort, setEffort] = useState(() =>
    getSessionReasoningEffort(workspaceSlug, thread)
  );

  useEffect(() => {
    let cancelled = false;
    Workspace.llmCapabilities(workspaceSlug).then((capabilities) => {
      if (cancelled || capabilities?.reasoning !== true) return;
      setOptions(capabilities.reasoningOptions ?? []);
    });
    return () => {
      cancelled = true;
    };
  }, [workspaceSlug]);

  if (!options.length) return null;
  return (
    <label className="atlas-menu-row atlas-menu-last">
      {t("chat.reasoning_effort.title")}
      <select
        className="atlas-input"
        data-testid="atlas-reasoning-effort"
        value={options.includes(effort) ? effort : ""}
        onChange={(e) => {
          const value = e.target.value || null;
          setEffort(value);
          setSessionReasoningEffort(workspaceSlug, thread, value);
        }}
      >
        <option value="">{t("chat.reasoning_effort.default")}</option>
        {options.map((option) => (
          <option key={option} value={option}>
            {t(`chat.reasoning_effort.levels.${option}`, {
              defaultValue: option,
            })}
          </option>
        ))}
      </select>
    </label>
  );
}

function ModelChoice({
  testId,
  icon: Icon,
  text,
  note = null,
  model,
  selected,
  action,
  tone = "",
  disabled,
  onClick,
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      data-testid={testId}
      disabled={disabled}
      className="atlas-menu-item atlas-model-choice"
      onClick={onClick}
    >
      <strong>
        <Icon size={18} aria-hidden="true" />
        {text.name}
      </strong>
      <span>{text.good}</span>
      <small>{text.limit}</small>
      {note && <small>{note}</small>}
      <small className="atlas-model-tag">{modelName(model)}</small>
      <span className={`atlas-badge ${tone}`}>
        {action === "Active" && <Check size={12} weight="bold" />}
        {action === "Install" && <DownloadSimple size={12} />}
        {action}
      </span>
    </button>
  );
}

function OpenAiForm({
  model,
  setModel,
  apiKey,
  setApiKey,
  keySaved,
  switching,
  disabled,
  onCancel,
  onUse,
}) {
  const canUse = !disabled && (keySaved || cleanKey(apiKey).startsWith("sk-"));
  return (
    <form
      className="atlas-model-inline-form"
      data-testid="atlas-openai-inline-form"
      onSubmit={(e) => {
        e.preventDefault();
        onUse();
      }}
    >
      <select
        aria-label="OpenAI model"
        className="atlas-input"
        value={model}
        onChange={(e) => setModel(e.target.value)}
      >
        {openAiModels(model).map(([id, note]) => (
          <option key={id} value={id}>
            {id}: {note}
          </option>
        ))}
      </select>
      <input
        type="password"
        aria-label="OpenAI API key"
        className="atlas-input"
        placeholder={
          keySaved
            ? "Your key is saved. Leave empty to keep it"
            : "Your OpenAI key, it starts with sk-"
        }
        value={apiKey}
        onChange={(e) => setApiKey(e.target.value)}
        autoComplete="off"
      />
      <p className="atlas-menu-note">
        {keySaved
          ? "Atlas never shows your key again."
          : "You get a key from your OpenAI account. Atlas checks it with OpenAI, keeps it on this computer and never shows it again."}
      </p>
      <div className="atlas-composer-actions">
        <button
          type="submit"
          className="atlas-btn atlas-btn-primary"
          data-testid="atlas-openai-inline-use"
          disabled={!canUse}
        >
          {switching ? "Checking the key..." : "Use OpenAI"}
        </button>
        <button
          type="button"
          className="atlas-btn"
          data-testid="atlas-openai-inline-cancel"
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
