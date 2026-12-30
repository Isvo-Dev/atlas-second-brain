import React, { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { isMobile } from "react-device-detect";
import {
  DownloadSimple,
  Copy,
  Check,
  ArrowSquareOut,
  Warning,
  CircleNotch,
  HardDrives,
  LockSimple,
  CheckCircle,
  Sun,
  Moon,
  Desktop,
} from "@phosphor-icons/react";
import SettingsSidebar from "@/components/SettingsSidebar";
import useTextSize from "@/hooks/useTextSize";
import useUser from "@/hooks/useUser";
import Workspace from "@/models/workspace";
import { splitWorkspaces } from "./chatScope.mjs";
import System from "@/models/system";
import paths from "@/utils/paths";
import showToast from "@/utils/toast";
import { useThemeContext } from "@/ThemeContext";
import AtlasAPI from "./api";
import { AppearancePicker, useAtlas } from "./AtlasContext";
import { answerRule } from "./answerRule.mjs";
import { ADVANCED_HREF, ATLAS_SETTINGS_PANELS } from "./settingsPanels";
import { HardwareReadout } from "./HardwarePill";
import AtlasModelWizardCard from "./AtlasModelWizardCard";
import AtlasInboxCard from "./AtlasInboxCard";
import RestoreCard from "./RestoreCard";
import OnlineAiCard from "./OnlineAiCard";
import WebAccessCard from "@/pages/WorkspaceSettings/AgentConfig/WebAccessCard";
import ForEverybody from "./ForEverybody";
import {
  closedByUpdateText,
  closingText,
  otherAppsState,
} from "./otherApps.mjs";
import { ATLAS_MODEL_CHANGED_EVENT } from "./events";
import SearchAgainCard from "./SearchAgainCard";
import AtlasKeysPanel from "./keys/AtlasKeysPanel";
import "./settings.css";

export { ATLAS_SETTINGS_PANELS };

const TEXT_SIZE_NAMES = { small: "Small", normal: "Normal", large: "Large" };

function Switch({
  checked,
  onChange,
  disabled = false,
  amber = false,
  label,
  testId,
}) {
  const onClass = checked ? (amber ? "is-on-amber" : "is-on") : "";
  return (
    <button
      type="button"
      role="switch"
      aria-checked={Boolean(checked)}
      aria-label={label}
      data-testid={testId}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`atlas-switch ${onClass}`}
    >
      <span className="atlas-switch-knob" />
    </button>
  );
}

/** "Ready", or `missing` when the local service says no, or "Unknown" without it. */
function ToolBadge({ name, available, online, missing }) {
  return (
    <span
      className={`atlas-badge ${available ? "is-emerald" : online ? "is-amber" : ""}`}
    >
      {name}: {available ? "Ready" : online ? missing : "Unknown"}
    </span>
  );
}

function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export default function AtlasSettingsPanel() {
  const { panel = "models" } = useParams();
  const navigate = useNavigate();
  const { theme: colorScheme, setTheme: setColorScheme } =
    useThemeContext() || {};
  const { config, configLoaded, refreshConfig, updateConfig, refreshHardware } =
    useAtlas();
  const { textSize, textSizeClass } = useTextSize();
  const { user } = useUser();

  const [workspaces, setWorkspaces] = useState([]);
  const [workspacesLoaded, setWorkspacesLoaded] = useState(false);
  const [systemKeys, setSystemKeys] = useState(null);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupResult, setBackupResult] = useState(null);
  const [backupError, setBackupError] = useState(null);
  const [copiedMcp, setCopiedMcp] = useState(false);
  const [savingSlug, setSavingSlug] = useState(null);
  const [normalChats, setNormalChats] = useState(null);
  const [savingOnlineAi, setSavingOnlineAi] = useState(false);

  const activePanel =
    ATLAS_SETTINGS_PANELS.find((p) => p.id === panel) ||
    ATLAS_SETTINGS_PANELS[0];
  const activePanelId = activePanel.id;

  useEffect(() => {
    let cancelled = false;
    async function loadMeta() {
      const [wsList, sys] = await Promise.all([
        Workspace.all().catch(() => []),
        System.keys().catch(() => null),
      ]);
      if (cancelled) return;
      const { general, workspaces: shown } = splitWorkspaces(
        Array.isArray(wsList) ? wsList : []
      );
      setNormalChats(general);
      setWorkspaces(shown);
      setWorkspacesLoaded(true);
      setSystemKeys(sys);
    }
    loadMeta();
    return () => {
      cancelled = true;
    };
  }, []);

  const mcpSnippet = useMemo(
    () =>
      JSON.stringify(
        {
          mcpServers: {
            "atlas-local-stdio": {
              command: "python",
              args: [
                "atlas-layer/05-mcp-bridge/mcp_server.py",
                "--transport",
                "stdio",
                "--mode",
                "local",
              ],
            },
            "atlas-chatgpt-dots-http": {
              url: "http://127.0.0.1:8796/mcp",
              headers: {
                Authorization: "Bearer <YOUR_ATLAS_MCP_TOKEN>",
              },
            },
          },
        },
        null,
        2
      ),
    []
  );

  async function handleSaveConfig(patch) {
    const res = await updateConfig(patch);
    if (!res?.ok) {
      showToast(res?.error || "Could not save this setting.", "error");
      refreshConfig();
    }
    return Boolean(res?.ok);
  }

  async function handleToggleOnlineAi(on) {
    setSavingOnlineAi(true);
    const saved = await handleSaveConfig({ onlineAi: on });
    setSavingOnlineAi(false);
    if (!saved) return;
    // The notice about an online model that is not used checks again.
    window.dispatchEvent(new Event(ATLAS_MODEL_CHANGED_EVENT));
    showToast(
      on ? "Online AI is on." : "Online AI is off.",
      on ? "warning" : "success"
    );
  }

  async function handleToggleCloudMcp(ws, enabled) {
    setSavingSlug(ws.slug);
    // Only this one: a page that was open for long must not bring back the others.
    const saved = await handleSaveConfig({
      workspaceCloudMcp: { [ws.slug]: Boolean(enabled) },
    });
    setSavingSlug(null);
    if (saved) {
      showToast(
        enabled
          ? `Outside apps can now read "${ws.name}".`
          : `Outside apps can no longer read "${ws.name}".`,
        enabled ? "warning" : "success"
      );
    }
  }

  async function handleRunBackup() {
    setBackupBusy(true);
    setBackupError(null);
    try {
      const result = await AtlasAPI.exportBackup({
        include_anythingllm_db: true,
      });
      setBackupResult(result);
      if (result?.missing_sources?.length)
        showToast("The backup is not complete.", "warning");
      else showToast("Backup file created.", "success");
    } catch (err) {
      const msg = err?.message || "Could not create the backup.";
      setBackupError(msg);
      showToast(msg, "error");
    } finally {
      setBackupBusy(false);
    }
  }

  async function handleCopyMcpConfig() {
    try {
      await navigator.clipboard.writeText(mcpSnippet);
      setCopiedMcp(true);
      showToast("Connection text copied.", "success");
      setTimeout(() => setCopiedMcp(false), 2000);
    } catch {
      showToast(
        "Could not copy. Select the text and copy it yourself.",
        "error"
      );
    }
  }

  // Only the server sends `services`, so without it the settings are defaults.
  const configKnown = Boolean(config.services);
  const services = config.services || {};
  const parsers = services.parsers || {};
  const mediaBins = services.mediaBinaries || {};
  const online = Boolean(services.sidecarOnline);
  const otherApps = otherAppsState(
    config.services,
    workspaces,
    config.workspaceCloudMcp
  );
  const closingSlugs = services.closingWorkspaces || [];
  const closing = closingSlugs.map(
    (slug) => workspaces.find((ws) => ws.slug === slug)?.name ?? slug
  );
  const closedByUpdate = workspaces.filter((ws) =>
    services.closedByUpdate?.includes(ws.slug)
  );
  // Atlas tries again every few seconds, so the message goes away by itself.
  useEffect(() => {
    if (!closing.length) return;
    const timer = setInterval(refreshConfig, 5000);
    return () => clearInterval(timer);
  }, [closing.length, refreshConfig]);
  const usageData =
    services.telemetryDisabled === true
      ? "off"
      : services.telemetryDisabled === false
        ? "on"
        : "unknown";

  const backupPath =
    typeof backupResult?.output_zip === "string" ? backupResult.output_zip : "";
  const backupName =
    backupResult?.backupName || backupPath.split(/[\\/]/).pop() || null;
  const backupFolder = backupPath.replace(/[\\/][^\\/]*$/, "");
  const backupDownloadUrl =
    backupResult?.downloadUrl || AtlasAPI.getBackupDownloadUrl(backupName);
  const missingSources = backupResult?.missing_sources || [];
  const backupSize = formatBytes(backupResult?.zip_bytes);

  // Workspace.all() answers [] on a failure too, so the text covers both.
  const noWorkspacesText = workspacesLoaded
    ? "Atlas found no workspaces. If you do have some, reload the page."
    : "Loading your workspaces.";

  return (
    <div className="w-screen h-screen overflow-hidden bg-zinc-950 light:bg-slate-50 flex">
      <SettingsSidebar />
      <div
        style={{ height: isMobile ? "100%" : "calc(100% - 32px)" }}
        className="atlas-settings-surface relative md:ml-[2px] md:mr-[16px] md:my-[16px] md:rounded-[10px] border border-theme-sidebar-border bg-theme-bg-primary w-full h-full overflow-hidden flex flex-col"
      >
        <main className="atlas-settings-shell">
          <div className="atlas-settings-container">
            <div className="atlas-settings-header">
              <h1
                className="atlas-settings-title"
                data-testid="atlas-settings-title"
              >
                {activePanel.label}
              </h1>
            </div>

            {/* Mobile-only quick strip (desktop uses SettingsSidebar) */}
            <div
              className="atlas-settings-tabbar atlas-settings-tabbar-mobile"
              role="tablist"
              aria-label="Atlas settings sections"
            >
              {ATLAS_SETTINGS_PANELS.map((item) => {
                const Icon = item.icon;
                const active = item.id === activePanelId;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => navigate(item.href)}
                    className={`atlas-btn ${active ? "atlas-btn-subtle is-selected" : ""}`}
                  >
                    <Icon size={14} weight={active ? "fill" : "regular"} />
                    {item.shortLabel}
                  </button>
                );
              })}
              <button
                type="button"
                role="tab"
                aria-selected={false}
                onClick={() => navigate(ADVANCED_HREF)}
                className="atlas-btn"
              >
                Advanced
              </button>
            </div>

            <div key={activePanelId} className="atlas-settings-panel-stage">
              {/* PANEL 1: Models */}
              {activePanelId === "models" && (
                <>
                  <ForEverybody user={user}>
                    <AtlasModelWizardCard
                      system={systemKeys}
                      onApplied={() => {
                        refreshHardware();
                        System.keys()
                          .then((sys) => setSystemKeys(sys))
                          .catch(() => setSystemKeys(null));
                      }}
                    >
                      <div className="atlas-row atlas-set-wrap">
                        <div className="atlas-set-break">
                          <div className="atlas-set-row-title">
                            Search model
                          </div>
                          <div className="atlas-card-desc">
                            Finds the right passages in your sources.
                          </div>
                        </div>
                        <span className="atlas-badge">
                          {systemKeys?.EmbeddingModelPref || "Unknown"}
                        </span>
                      </div>
                    </AtlasModelWizardCard>
                  </ForEverybody>

                  <section
                    className="atlas-card"
                    aria-labelledby="atlas-computer-title"
                    data-testid="atlas-computer-card"
                  >
                    <div className="atlas-card-header">
                      <div>
                        <h2
                          id="atlas-computer-title"
                          className="atlas-card-title"
                        >
                          This computer
                        </h2>
                        <p className="atlas-card-desc">
                          A local model needs free memory. If answers are slow,
                          look here first.
                        </p>
                      </div>
                      <button
                        type="button"
                        className="atlas-btn"
                        data-testid="atlas-hardware-refresh"
                        onClick={() => refreshHardware()}
                      >
                        Refresh
                      </button>
                    </div>
                    <HardwareReadout />
                  </section>
                </>
              )}

              {/* PANEL 2: Appearance */}
              {activePanelId === "appearance" && (
                <>
                  <div className="atlas-card">
                    <h2 className="atlas-card-title">Sample</h2>
                    <p className="atlas-card-desc">
                      Text size: {TEXT_SIZE_NAMES[textSize] || "Normal"}.
                      Spacing:{" "}
                      {config.density === "comfortable"
                        ? "Comfortable"
                        : "Compact"}
                      .
                    </p>
                    <div
                      className="atlas-set-sample"
                      data-testid="atlas-appearance-sample"
                    >
                      <div className="atlas-set-sample-bar">Workspace name</div>
                      <p className={`atlas-set-sample-text ${textSizeClass}`}>
                        This is how an answer looks in the chat. The space
                        around it follows the spacing you choose.
                      </p>
                    </div>
                  </div>

                  <div className="atlas-card">
                    <h2 className="atlas-card-title">Only on this device</h2>
                    <p className="atlas-card-desc">
                      These choices are kept in this browser. Other devices keep
                      their own.
                    </p>

                    <div className="atlas-row atlas-set-wrap">
                      <div className="atlas-set-row-title">Light or dark</div>
                      <div
                        className="atlas-segmented"
                        role="group"
                        aria-label="Light or dark"
                      >
                        {[
                          { id: "dark", label: "Dark", icon: Moon },
                          { id: "light", label: "Light", icon: Sun },
                          { id: "system", label: "System", icon: Desktop },
                        ].map((opt) => {
                          const ModeIcon = opt.icon;
                          const active = (colorScheme || "dark") === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              data-testid={`atlas-color-${opt.id}`}
                              aria-pressed={active}
                              className={`atlas-segmented-btn ${active ? "is-active" : ""}`}
                              onClick={() => setColorScheme?.(opt.id)}
                            >
                              <ModeIcon
                                size={14}
                                weight={active ? "fill" : "regular"}
                              />
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="atlas-row atlas-set-wrap">
                      <div className="atlas-set-row-title">Theme</div>
                      <AppearancePicker />
                    </div>

                    <div className="atlas-row">
                      <div>
                        <div className="atlas-set-row-title">
                          Chat text size
                        </div>
                        <div className="atlas-card-desc">
                          Change it from the text size menu in a chat. The
                          sample above shows the current size.
                        </div>
                      </div>
                      <span className="atlas-badge">
                        {TEXT_SIZE_NAMES[textSize] || "Normal"}
                      </span>
                    </div>
                  </div>

                  <div className="atlas-card">
                    <h2 className="atlas-card-title">
                      On every device that uses this Atlas
                    </h2>
                    <p className="atlas-card-desc">
                      These choices are saved in Atlas itself.
                    </p>

                    <ForEverybody user={user}>
                      <div className="atlas-row atlas-set-wrap">
                        <div>
                          <div className="atlas-set-row-title">Spacing</div>
                          <div className="atlas-card-desc">
                            Compact fits more on a small screen.
                          </div>
                        </div>
                        <div
                          className="atlas-segmented"
                          role="group"
                          aria-label="Spacing"
                        >
                          {[
                            { id: "compact", label: "Compact" },
                            { id: "comfortable", label: "Comfortable" },
                          ].map((opt) => {
                            const active =
                              (config.density || "compact") === opt.id;
                            return (
                              <button
                                key={opt.id}
                                type="button"
                                data-testid={`atlas-density-${opt.id}`}
                                aria-pressed={active}
                                className={`atlas-segmented-btn ${active ? "is-active" : ""}`}
                                onClick={() =>
                                  handleSaveConfig({ density: opt.id })
                                }
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="atlas-row">
                        <div>
                          <div className="atlas-set-row-title">
                            Workspace bar above the chat
                          </div>
                          <div className="atlas-card-desc">
                            Shows the workspace name and the buttons for chat,
                            shelf and map.
                          </div>
                        </div>
                        <Switch
                          checked={config.features?.scopeLock !== false}
                          onChange={(val) =>
                            handleSaveConfig({
                              features: {
                                ...(config.features || {}),
                                scopeLock: val,
                              },
                            })
                          }
                          label="Show the workspace bar above the chat"
                          testId="atlas-scope-bar-switch"
                        />
                      </div>
                    </ForEverybody>

                    <div className="atlas-row atlas-set-wrap">
                      <div>
                        <div className="atlas-set-row-title">
                          Logo and more display settings
                        </div>
                      </div>
                      <div className="atlas-set-actions">
                        <Link
                          to={paths.settings.interface()}
                          className="atlas-btn"
                          data-testid="atlas-link-interface"
                        >
                          Display <ArrowSquareOut size={14} />
                        </Link>
                        <Link
                          to={paths.settings.branding()}
                          className="atlas-btn"
                          data-testid="atlas-link-branding"
                        >
                          Logo and name <ArrowSquareOut size={14} />
                        </Link>
                        <Link
                          to={paths.settings.chat()}
                          className="atlas-btn"
                          data-testid="atlas-link-chat-display"
                        >
                          Chat <ArrowSquareOut size={14} />
                        </Link>
                      </div>
                    </div>
                  </div>
                </>
              )}

              {/* PANEL 3: Workspaces */}
              {activePanelId === "workspaces" && (
                <div className="atlas-card">
                  <h2 className="atlas-card-title">
                    How each workspace answers
                  </h2>
                  <p className="atlas-card-desc">
                    Each workspace has its own answer rule. Only the rule &quot;
                    {answerRule("query").label}&quot; keeps answers to your
                    documents.
                  </p>

                  {workspaces.length === 0 ? (
                    <p className="atlas-empty">{noWorkspacesText}</p>
                  ) : (
                    workspaces.map((ws) => {
                      const rule = answerRule(ws.chatMode);
                      const ownModel = [ws.chatProvider, ws.chatModel]
                        .filter(Boolean)
                        .join(" / ");
                      return (
                        <div
                          key={ws.slug}
                          className="atlas-row atlas-set-wrap"
                          data-testid="atlas-workspace-rule"
                        >
                          <div className="atlas-set-break">
                            <div className="atlas-set-row-title">
                              <span>{ws.name}</span>
                              <span
                                className={`atlas-badge ${rule.onlySources ? "is-emerald" : "is-amber"}`}
                              >
                                {rule.label}
                              </span>
                            </div>
                            <div className="atlas-card-desc">{rule.text}</div>
                            {ownModel && (
                              <div className="atlas-card-desc">
                                Uses its own model: {ownModel}
                              </div>
                            )}
                          </div>
                          <Link
                            to={paths.workspace.settings.chatSettings(ws.slug)}
                            className="atlas-btn"
                            data-testid="atlas-workspace-answer-settings"
                            aria-label={`Answer settings for ${ws.name}`}
                          >
                            Answer settings
                          </Link>
                        </div>
                      );
                    })
                  )}

                  {systemKeys?.MultiUserMode && (
                    <div className="atlas-row atlas-set-wrap">
                      <div className="atlas-card-desc">
                        See all workspaces and who can use them.
                      </div>
                      <Link
                        to={paths.settings.workspaces()}
                        className="atlas-btn"
                        data-testid="atlas-link-workspaces"
                      >
                        All workspaces <ArrowSquareOut size={14} />
                      </Link>
                    </div>
                  )}

                  <details
                    className="atlas-details"
                    data-testid="atlas-workspace-storage"
                  >
                    <summary>Search storage</summary>
                    <p className="atlas-help">
                      Where the searchable text of each workspace is kept.
                    </p>
                    <div
                      className="atlas-set-actions"
                      style={{ marginTop: "8px" }}
                    >
                      {workspaces.map((ws) => (
                        <Link
                          key={ws.slug}
                          to={paths.workspace.settings.vectorDatabase(ws.slug)}
                          className="atlas-btn"
                        >
                          {ws.name}
                        </Link>
                      ))}
                      <Link
                        to={paths.settings.vectorDatabase()}
                        className="atlas-btn"
                        data-testid="atlas-link-vector-db"
                      >
                        Storage for all workspaces <ArrowSquareOut size={14} />
                      </Link>
                    </div>
                  </details>
                </div>
              )}

              {/* PANEL 4: Privacy and backup */}
              {activePanelId === "privacy" && (
                <>
                  <ForEverybody user={user}>
                    <OnlineAiCard
                      on={config.onlineAi === true}
                      known={configKnown || !configLoaded}
                    >
                      <Switch
                        checked={config.onlineAi === true}
                        amber={true}
                        disabled={!configKnown || savingOnlineAi}
                        onChange={handleToggleOnlineAi}
                        label="Allow online AI services"
                        testId="atlas-online-ai-switch"
                      />
                    </OnlineAiCard>

                    {normalChats && <WebAccessCard workspace={normalChats} />}
                    <div
                      className="atlas-card"
                      data-testid="atlas-outside-access-card"
                    >
                      <h2 className="atlas-card-title">Outside access</h2>
                      <p className="atlas-card-desc">
                        Outside apps, such as ChatGPT, can read a workspace only
                        when you turn it on here. This is separate from the chat
                        model: an online model gets your chat text whatever you
                        choose here. See{" "}
                        <Link to="/settings/atlas/models" className="underline">
                          Models
                        </Link>
                        .
                      </p>
                      {configLoaded && !configKnown && (
                        <div className="atlas-backup-error" role="alert">
                          Atlas could not read these settings. Reload the page
                          to try again.
                        </div>
                      )}
                      {otherApps.keyDecides && (
                        <p
                          className="atlas-help"
                          data-testid="atlas-key-decides"
                        >
                          An API key was set for the part that other apps use.
                          With it they can also reach workspaces that are off
                          here.
                        </p>
                      )}
                      {closing.length > 0 && (
                        <div
                          className="atlas-backup-error"
                          role="alert"
                          data-testid="atlas-closing"
                        >
                          {closingText(closing, services.mcpAccess)}
                        </div>
                      )}
                      {closedByUpdate.length > 0 && (
                        <div
                          className="my-4"
                          role="status"
                          data-testid="atlas-closed-by-update"
                        >
                          <p className="atlas-help">
                            {closedByUpdateText(
                              closedByUpdate.map(({ name }) => name)
                            )}
                          </p>
                          <button
                            type="button"
                            className="atlas-btn atlas-btn-subtle mt-2"
                            onClick={() =>
                              handleSaveConfig({ closedByUpdateSeen: true })
                            }
                          >
                            OK, do not show this again
                          </button>
                        </div>
                      )}

                      {workspaces.length === 0 ? (
                        <p className="atlas-empty">{noWorkspacesText}</p>
                      ) : (
                        workspaces.map((ws) => {
                          const allowed = Boolean(
                            config.workspaceCloudMcp?.[ws.slug]
                          );
                          return (
                            <div
                              key={ws.slug}
                              className={`atlas-row atlas-mcp-row ${
                                configKnown
                                  ? allowed
                                    ? "is-cloud-allowed"
                                    : "is-local-only"
                                  : ""
                              }`}
                            >
                              <div className="atlas-set-row-title">
                                <span>{ws.name}</span>
                                {!allowed && closedByUpdate.includes(ws) && (
                                  <span className="atlas-badge is-amber">
                                    Turned off by the update
                                  </span>
                                )}
                                {!configKnown ? (
                                  <span className="atlas-badge">Unknown</span>
                                ) : allowed ? (
                                  <span className="atlas-badge is-amber">
                                    <Warning size={12} weight="fill" />
                                    Outside apps can read
                                  </span>
                                ) : closingSlugs.includes(ws.slug) ? (
                                  <span className="atlas-badge is-amber">
                                    Not finished closing
                                  </span>
                                ) : otherApps.keyDecides ? (
                                  <span className="atlas-badge">Off here</span>
                                ) : (
                                  <span className="atlas-badge is-emerald">
                                    <LockSimple size={12} weight="bold" />
                                    No outside access
                                  </span>
                                )}
                              </div>
                              <Switch
                                checked={allowed}
                                amber={true}
                                disabled={
                                  !configKnown || savingSlug === ws.slug
                                }
                                onChange={(val) =>
                                  handleToggleCloudMcp(ws, val)
                                }
                                label={`Let outside apps read ${ws.name}`}
                                testId={`atlas-outside-access-${ws.slug}`}
                              />
                            </div>
                          );
                        })
                      )}
                    </div>
                  </ForEverybody>
                  <div className="atlas-card" data-testid="atlas-backup-card">
                    <h2 className="atlas-card-title">Backup</h2>
                    <div className="atlas-set-stack">
                      <p className="atlas-card-desc">
                        Makes one zip file with a copy of:
                      </p>
                      <ul
                        className="atlas-set-list"
                        data-testid="atlas-backup-contents"
                      >
                        <li>your original files</li>
                        <li>the saved text of all your sources</li>
                        <li>your notes and the rules of each workspace</li>
                        <li>the workspace database, with your chats</li>
                        <li>a list of checksums to detect damaged files</li>
                      </ul>
                      <p
                        className="atlas-card-desc"
                        data-testid="atlas-backup-folder-note"
                      >
                        It is stored in Atlas&apos;s local data folder on this
                        computer, and you can download it afterwards. It holds
                        your sources and chats, so keep the file private. The
                        key for your phone relay is not in it: connect the relay
                        again after a restore.
                      </p>
                      <p
                        className="atlas-card-desc"
                        data-testid="atlas-backup-accounts-note"
                      >
                        It also holds the user accounts with their protected
                        passwords, and what Atlas remembers about you.
                      </p>
                      <p
                        className="atlas-card-desc"
                        data-testid="atlas-backup-left-out-note"
                      >
                        Not in it, so set them again after a restore: the Atlas
                        settings (spacing, outside access for each workspace,
                        online AI), your choice of AI models, your own skills
                        and flows, profile pictures and the logo.
                      </p>
                      <p
                        className="atlas-card-desc"
                        data-testid="atlas-backup-chat-files-note"
                      >
                        Files, pictures and speech that Atlas made are not in
                        it. Download the ones you want to keep.
                      </p>
                      <p
                        className="atlas-card-desc"
                        data-testid="atlas-backup-restore-note"
                      >
                        To see that a backup is not damaged, choose it under
                        Restore a backup. Checking it changes nothing.
                      </p>
                      <button
                        type="button"
                        className="atlas-btn atlas-btn-primary"
                        style={{ justifySelf: "start" }}
                        data-testid="atlas-backup-create"
                        disabled={backupBusy}
                        onClick={handleRunBackup}
                      >
                        {backupBusy ? (
                          <CircleNotch size={14} className="animate-spin" />
                        ) : (
                          <HardDrives size={14} />
                        )}
                        {backupBusy ? "Creating backup..." : "Create backup"}
                      </button>
                    </div>

                    {backupBusy && (
                      <div
                        className="atlas-backup-progress"
                        role="status"
                        aria-label="Creating backup"
                      >
                        <div className="atlas-backup-progress-bar" />
                      </div>
                    )}

                    {backupError && (
                      <div className="atlas-backup-error" role="alert">
                        {backupError}
                      </div>
                    )}

                    {backupResult && (
                      <div
                        className="atlas-backup-result"
                        role="status"
                        data-testid="atlas-backup-result"
                      >
                        <div className="atlas-set-break">
                          <div className="atlas-backup-result-title">
                            {missingSources.length > 0 ? (
                              <Warning size={16} weight="fill" />
                            ) : (
                              <CheckCircle size={16} weight="fill" />
                            )}
                            <span>
                              {missingSources.length > 0
                                ? "This backup is not complete"
                                : "Backup created"}
                              {backupName ? `: ${backupName}` : ""}
                            </span>
                          </div>
                          {missingSources.length > 0 && (
                            <div
                              className="atlas-card-desc"
                              role="alert"
                              data-testid="atlas-backup-missing"
                            >
                              <p>
                                {missingSources.length === 1
                                  ? "This source is missing or damaged:"
                                  : `These ${missingSources.length} sources are missing or damaged:`}
                              </p>
                              <ul className="atlas-set-list">
                                {missingSources.map((name, at) => (
                                  <li key={at}>{name}</li>
                                ))}
                              </ul>
                              <p>
                                Make a new backup. If a source is still named
                                here, delete it and add it again. Everything
                                else is in the file.
                              </p>
                            </div>
                          )}
                          <div className="atlas-card-desc">
                            {[
                              backupResult.files_archived !== undefined &&
                                `${backupResult.files_archived} files`,
                              backupSize,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </div>
                          {backupResult.anythingllm_db_included === false && (
                            <div className="atlas-card-desc">
                              The workspace database is not in this backup.
                            </div>
                          )}
                          {backupResult.warning && (
                            <div className="atlas-card-desc" role="alert">
                              {backupResult.warning}
                            </div>
                          )}
                          {backupFolder && (
                            <div className="atlas-card-desc">
                              Folder: {backupFolder}
                            </div>
                          )}
                          {backupResult.zip_sha256 && (
                            <details className="atlas-details">
                              <summary>Checksum</summary>
                              <div className="atlas-help">
                                SHA-256 {backupResult.zip_sha256}
                              </div>
                            </details>
                          )}
                        </div>
                        {backupDownloadUrl && (
                          <a
                            href={backupDownloadUrl}
                            download={backupName || "atlas-backup.zip"}
                            className="atlas-btn atlas-btn-emerald"
                            data-testid="atlas-backup-download"
                          >
                            <DownloadSimple size={14} />
                            Download
                          </a>
                        )}
                      </div>
                    )}
                  </div>

                  <RestoreCard />

                  <SearchAgainCard />

                  <div
                    className="atlas-card"
                    data-testid="atlas-usage-data-card"
                  >
                    <div className="atlas-card-header">
                      <div>
                        <h2 className="atlas-card-title">Usage data</h2>
                        <p className="atlas-card-desc">
                          {usageData === "off"
                            ? "Anonymous usage data is turned off in the server settings."
                            : usageData === "on"
                              ? "Anonymous usage data is not turned off in the server settings."
                              : "Atlas could not read this server setting."}
                        </p>
                      </div>
                      <span
                        className={`atlas-badge ${
                          usageData === "off"
                            ? "is-emerald"
                            : usageData === "on"
                              ? "is-amber"
                              : ""
                        }`}
                      >
                        {usageData === "off"
                          ? "Off"
                          : usageData === "on"
                            ? "Not off"
                            : "Unknown"}
                      </span>
                    </div>
                  </div>
                </>
              )}

              {activePanelId === "keys" && <AtlasKeysPanel />}

              {/* PANEL 5: Connectors */}
              {activePanelId === "connectors" && (
                <>
                  <AtlasInboxCard workspaces={workspaces}>
                    <div
                      className="atlas-card"
                      data-testid="atlas-local-processing-card"
                    >
                      <div className="atlas-card-header">
                        <div>
                          <h2 className="atlas-card-title">
                            Processing on this computer
                          </h2>
                          <p className="atlas-card-desc">
                            Reads text from documents and scans, and makes notes
                            from videos.
                          </p>
                          {/* Paragraph 7 of the licence of the model asks for this. */}
                          <p
                            className="atlas-help"
                            data-testid="atlas-indra-credit"
                          >
                            Text in PDFs and pictures is read with{" "}
                            <a
                              href="https://huggingface.co/datalab-to/indra-ocr"
                              target="_blank"
                              rel="noreferrer"
                              className="underline"
                            >
                              Indra OCR by Datalab
                            </a>
                            , used unchanged.{" "}
                            <a
                              href="/licenses/indra-ocr-model.txt"
                              target="_blank"
                              rel="noreferrer"
                              className="underline"
                            >
                              Licence of the model
                            </a>
                          </p>
                        </div>
                        <span
                          className={`atlas-badge ${
                            online
                              ? "is-emerald"
                              : configKnown
                                ? "is-amber"
                                : ""
                          }`}
                        >
                          {online
                            ? "Running"
                            : configKnown
                              ? "Not running"
                              : "Unknown"}
                        </span>
                      </div>
                      <details
                        className="atlas-details"
                        data-testid="atlas-local-processing-details"
                      >
                        <summary>Details</summary>
                        <div className="atlas-set-stack">
                          <div className="atlas-set-actions">
                            <ToolBadge
                              name="Indra OCR"
                              available={Boolean(
                                parsers.indra_available ??
                                  parsers.indra?.available
                              )}
                              online={online}
                              missing="Fallback"
                            />
                            <ToolBadge
                              name="Docling"
                              available={Boolean(
                                parsers.docling_available ??
                                  parsers.docling?.available
                              )}
                              online={online}
                              missing="Fallback"
                            />
                            <ToolBadge
                              name="ffmpeg"
                              available={Boolean(mediaBins.ffmpeg_available)}
                              online={online}
                              missing="Missing"
                            />
                            <ToolBadge
                              name="yt-dlp"
                              available={Boolean(mediaBins.ytdlp_available)}
                              online={online}
                              missing="Missing"
                            />
                          </div>
                          {services.sidecarUrl && (
                            <p className="atlas-help atlas-set-break">
                              Service address: {services.sidecarUrl}
                            </p>
                          )}
                        </div>
                      </details>
                    </div>
                  </AtlasInboxCard>

                  <div
                    className="atlas-card"
                    data-testid="atlas-other-apps-card"
                  >
                    <div className="atlas-card-header">
                      <div>
                        <h2 className="atlas-card-title">Other AI apps</h2>
                        <p className="atlas-card-desc">
                          Lets ChatGPT or an assistant on this computer search
                          Atlas. You choose which workspaces outside apps can
                          read under{" "}
                          <Link
                            to="/settings/atlas/privacy"
                            className="underline"
                          >
                            Privacy and backup
                          </Link>
                          . The passages that ChatGPT finds there leave this
                          computer.
                        </p>
                      </div>
                      <span
                        className={`atlas-badge ${otherApps.tone}`}
                        data-testid="atlas-other-apps-state"
                      >
                        {otherApps.badge}
                      </span>
                    </div>
                    {otherApps.problem && (
                      <p className="atlas-help" role="status">
                        {otherApps.problem}
                      </p>
                    )}
                    {workspacesLoaded && otherApps.scope && (
                      <p
                        className="atlas-help"
                        data-testid="atlas-other-apps-open"
                      >
                        {otherApps.scope}
                      </p>
                    )}
                    <details
                      className="atlas-details"
                      data-testid="atlas-other-apps-details"
                    >
                      <summary>Connection details</summary>
                      <div className="atlas-set-stack">
                        <pre className="atlas-code-block">{mcpSnippet}</pre>
                        <button
                          type="button"
                          className="atlas-btn atlas-btn-subtle"
                          style={{ justifySelf: "start" }}
                          data-testid="atlas-mcp-copy"
                          onClick={handleCopyMcpConfig}
                        >
                          {copiedMcp ? <Check size={14} /> : <Copy size={14} />}
                          {copiedMcp ? "Copied" : "Copy"}
                        </button>
                        <p className="atlas-help atlas-set-break">
                          {services.mcpUrl &&
                            `Service address: ${services.mcpUrl}/mcp. `}
                          The steps for the access key are in
                          atlas-layer/05-mcp-bridge/CHATGPT-DOTS-SETUP.md. Never
                          paste a real key into a note or a chat.
                        </p>
                      </div>
                    </details>
                  </div>
                </>
              )}
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
