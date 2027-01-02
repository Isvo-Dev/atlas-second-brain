import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  CloudArrowDown,
  FolderOpen,
  CircleNotch,
  CheckCircle,
  ArrowsClockwise,
} from "@phosphor-icons/react";
import showToast from "@/utils/toast";
import AtlasAPI from "./api";
import { describeScan, withoutWorkspace } from "./uploadBatch.mjs";
import "./settings.css";

const DEFAULT_RELAY_URL = "";

function countOf(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

function describeSync(res) {
  const items = Array.isArray(res?.items) ? res.items : [];
  const synced = res?.synced ?? 0;
  const failed = res?.failed ?? 0;
  const deleted = items.filter((item) => item?.deleted_storage).length;
  const repos = res?.repoCardsEmbeddedCount ?? 0;
  if (!synced && !failed) return "No new videos.";
  return [
    `${countOf(synced, "video")} saved on this computer.`,
    `${countOf(deleted, "cloud copy", "cloud copies")} deleted.`,
    repos ? `${countOf(repos, "project card")} added.` : null,
    failed ? `${countOf(failed, "video")} could not be synced.` : null,
    withoutWorkspace(res),
  ]
    .filter(Boolean)
    .join(" ");
}

/** Local folders first, then `children`, then the phone relay (cloud). */
export default function AtlasInboxCard({ workspaces = [], children }) {
  const [cloudCfg, setCloudCfg] = useState(null);
  const [relayUrl, setRelayUrl] = useState(DEFAULT_RELAY_URL);
  const [bearerToken, setBearerToken] = useState("");
  const [targetWorkspace, setTargetWorkspace] = useState("saved-reels");
  const [savingCloud, setSavingCloud] = useState(false);
  const [syncingCloud, setSyncingCloud] = useState(false);
  const [lastSyncResult, setLastSyncResult] = useState(null);
  const [relayFormOpen, setRelayFormOpen] = useState(false);
  const relayToggleRef = useRef(null);
  const relayUrlRef = useRef(null);

  const [loaded, setLoaded] = useState(false);
  const [inboxStatus, setInboxStatus] = useState(null);
  const [newFolderPath, setNewFolderPath] = useState("");
  const [folderWorkspace, setFolderWorkspace] = useState("saved-reels");
  const [scanningInbox, setScanningInbox] = useState(false);
  const [savingFolder, setSavingFolder] = useState(false);

  const loadAll = useCallback(async () => {
    const [cloud, inbox] = await Promise.all([
      AtlasAPI.getCloudRelayConfig().catch(() => null),
      AtlasAPI.getInboxStatus().catch(() => null),
    ]);
    if (cloud) {
      setCloudCfg(cloud);
      if (cloud.relay_url) setRelayUrl(cloud.relay_url);
      if (cloud.target_workspace) setTargetWorkspace(cloud.target_workspace);
    }
    if (inbox) {
      setInboxStatus(inbox);
    }
    setLoaded(true);
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (relayFormOpen) relayUrlRef.current?.focus();
  }, [relayFormOpen]);

  // Unsaved edits are dropped, so Sync never uses a workspace nobody saved.
  function closeRelayForm(saved = cloudCfg) {
    setRelayUrl(saved?.relay_url || DEFAULT_RELAY_URL);
    setTargetWorkspace(saved?.target_workspace || "saved-reels");
    setRelayFormOpen(false);
    setBearerToken("");
    relayToggleRef.current?.focus();
  }

  async function handleSaveCloudConfig(e) {
    e.preventDefault();
    setSavingCloud(true);
    try {
      const payload = {
        relay_url: relayUrl.trim(),
        target_workspace: targetWorkspace,
        enabled: true,
        auto_purge: true,
      };
      if (bearerToken.trim()) {
        payload.bearer_token = bearerToken.trim();
      }
      const res = await AtlasAPI.saveCloudRelayConfig(payload);
      setCloudCfg(res);
      closeRelayForm({ ...payload, ...res });
      showToast("Phone relay settings saved on this computer.", "success");
    } catch (err) {
      showToast(err?.message || "Could not save the relay settings.", "error");
    } finally {
      setSavingCloud(false);
    }
  }

  async function handleSyncCloud() {
    setSyncingCloud(true);
    try {
      const res = await AtlasAPI.syncCloudInbox({
        target_workspace: targetWorkspace,
      });
      setLastSyncResult(res);
      showToast(describeSync(res), res?.failed ? "warning" : "success");
    } catch (err) {
      showToast(err?.message || "Could not sync.", "error");
    } finally {
      setSyncingCloud(false);
    }
  }

  async function handleAddFolder(e) {
    e.preventDefault();
    if (!newFolderPath.trim()) return;
    setSavingFolder(true);
    try {
      await AtlasAPI.configureInbox({
        add_folder: {
          path: newFolderPath.trim(),
          workspace: folderWorkspace,
          default_workspace: folderWorkspace,
        },
        enabled: true,
      });
      setNewFolderPath("");
      showToast("Folder added.", "success");
      await loadAll();
    } catch (err) {
      showToast(err?.message || "Could not add the folder.", "error");
    } finally {
      setSavingFolder(false);
    }
  }

  async function handleScanInbox() {
    setScanningInbox(true);
    try {
      const res = await AtlasAPI.scanInbox({});
      const { text, ok } = describeScan(res);
      showToast(text, ok ? "success" : "warning", { autoClose: ok && 5000 });
      await loadAll();
    } catch (err) {
      showToast(err?.message || "Could not check the folders.", "error");
    } finally {
      setScanningInbox(false);
    }
  }

  // A saved workspace that is not in the list stays visible as it is.
  function optionsWith(slug) {
    const list = workspaces.map((w) => ({ slug: w.slug, name: w.name }));
    if (slug && !list.some((w) => w.slug === slug))
      list.push({ slug, name: slug });
    return list;
  }

  const folders = Array.isArray(inboxStatus?.folders)
    ? inboxStatus.folders
    : [];
  const paired = Boolean(cloudCfg?.configured);

  return (
    <>
      <div className="atlas-card" data-testid="atlas-watched-inbox-card">
        <div className="atlas-card-header">
          <div>
            <h2 className="atlas-card-title">Folders on this computer</h2>
            <p className="atlas-card-desc">
              Put videos, audio, PDFs or images in one of these folders and
              Atlas adds them to a workspace. A folder that OneDrive or iCloud
              syncs works too.
            </p>
          </div>
          <button
            type="button"
            className="atlas-btn atlas-btn-subtle"
            data-testid="atlas-inbox-scan"
            disabled={scanningInbox}
            onClick={handleScanInbox}
          >
            {scanningInbox ? (
              <CircleNotch size={14} className="animate-spin" />
            ) : (
              <ArrowsClockwise size={14} />
            )}
            <span>{scanningInbox ? "Checking..." : "Check now"}</span>
          </button>
        </div>

        {folders.map((f, idx) => (
          <div key={f.path || idx} className="atlas-row atlas-set-wrap">
            <div className="atlas-set-break">
              <div className="atlas-set-row-title">
                <FolderOpen size={14} />
                <span className="atlas-set-break">{f.path}</span>
              </div>
              <div className="atlas-card-desc">
                Goes to {f.default_workspace || "a workspace Atlas chooses"}
                {f.pending_count > 0 ? ` · ${f.pending_count} waiting` : ""}
                {f.failed_count > 0 ? ` · ${f.failed_count} failed` : ""}
              </div>
            </div>
            {f.exists === false && (
              <span className="atlas-badge is-amber">Folder not found</span>
            )}
            {f.enabled === false && <span className="atlas-badge">Off</span>}
          </div>
        ))}
        {loaded && folders.length === 0 && (
          <p className="atlas-help" style={{ marginBottom: "10px" }}>
            {inboxStatus
              ? "No folders yet."
              : "Atlas could not read your folders. The local processing service may be off."}
          </p>
        )}

        <form
          onSubmit={handleAddFolder}
          className="atlas-set-fields"
          style={{ marginTop: "10px" }}
        >
          <label className="atlas-field-label">
            Folder path
            <input
              type="text"
              className="atlas-input"
              data-testid="atlas-inbox-folder-path"
              placeholder="C:\Users\...\OneDrive\Atlas-Inbox"
              value={newFolderPath}
              onChange={(e) => setNewFolderPath(e.target.value)}
            />
          </label>
          <label className="atlas-field-label">
            Workspace
            <select
              className="atlas-input"
              data-testid="atlas-inbox-folder-workspace"
              value={folderWorkspace}
              onChange={(e) => setFolderWorkspace(e.target.value)}
            >
              {optionsWith(folderWorkspace).map((ws) => (
                <option key={ws.slug} value={ws.slug}>
                  {ws.name}
                </option>
              ))}
            </select>
          </label>
          <button
            type="submit"
            className="atlas-btn"
            style={{ justifySelf: "start" }}
            data-testid="atlas-inbox-add-folder"
            disabled={savingFolder || !newFolderPath.trim()}
          >
            Add folder
          </button>
        </form>
      </div>

      {children}

      <div className="atlas-card" data-testid="atlas-cloud-relay-card">
        <div className="atlas-card-header">
          <div>
            <h2 className="atlas-card-title">
              Instagram videos from your phone
            </h2>
            <p className="atlas-card-desc">
              Send a video to your relay account on Instagram. It waits online
              until you sync. Syncing saves it on this computer and then deletes
              the cloud copy. A video that fails to sync stays in the cloud.
            </p>
          </div>
          <span
            className={`atlas-badge ${paired ? "is-emerald" : ""}`}
            data-testid="atlas-relay-status"
          >
            {cloudCfg
              ? paired
                ? "Set up"
                : "Not set up"
              : loaded
                ? "Status unknown"
                : "Checking"}
          </span>
        </div>

        <div className="atlas-set-actions">
          {paired && (
            <button
              type="button"
              className="atlas-btn atlas-btn-primary"
              data-testid="atlas-relay-sync"
              disabled={syncingCloud}
              onClick={handleSyncCloud}
            >
              {syncingCloud ? (
                <CircleNotch size={14} className="animate-spin" />
              ) : (
                <CloudArrowDown size={14} weight="bold" />
              )}
              <span>
                {syncingCloud ? "Syncing..." : "Sync and delete cloud copies"}
              </span>
            </button>
          )}
          <button
            type="button"
            ref={relayToggleRef}
            className="atlas-btn"
            data-testid="atlas-relay-setup"
            aria-expanded={relayFormOpen}
            aria-controls="atlas-relay-form"
            onClick={() =>
              relayFormOpen ? closeRelayForm() : setRelayFormOpen(true)
            }
          >
            {relayFormOpen ? "Close" : paired ? "Change" : "Set up"}
          </button>
        </div>

        {relayFormOpen && (
          <form
            id="atlas-relay-form"
            className="atlas-set-panel"
            data-testid="atlas-relay-form"
            onSubmit={handleSaveCloudConfig}
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              e.stopPropagation();
              closeRelayForm();
            }}
          >
            <div className="atlas-set-fields">
              <label className="atlas-field-label">
                Relay address
                <input
                  ref={relayUrlRef}
                  type="url"
                  className="atlas-input"
                  data-testid="atlas-relay-url"
                  value={relayUrl}
                  onChange={(e) => setRelayUrl(e.target.value)}
                  placeholder={DEFAULT_RELAY_URL}
                />
              </label>
              <label className="atlas-field-label">
                Save videos in
                <select
                  className="atlas-input"
                  data-testid="atlas-relay-workspace"
                  value={targetWorkspace}
                  onChange={(e) => setTargetWorkspace(e.target.value)}
                >
                  {optionsWith(targetWorkspace).map((ws) => (
                    <option key={ws.slug} value={ws.slug}>
                      {ws.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label className="atlas-field-label">
              {paired
                ? "Sync key (one is saved, leave empty to keep it)"
                : "Sync key (saved on this computer)"}
              <input
                type="password"
                className="atlas-input"
                data-testid="atlas-relay-key"
                value={bearerToken}
                onChange={(e) => setBearerToken(e.target.value)}
                autoComplete="off"
              />
            </label>
            <button
              type="submit"
              className="atlas-btn atlas-btn-subtle"
              style={{ justifySelf: "start" }}
              data-testid="atlas-relay-save"
              disabled={savingCloud}
            >
              {savingCloud && (
                <CircleNotch size={14} className="animate-spin" />
              )}
              <span>{savingCloud ? "Saving..." : "Save"}</span>
            </button>
          </form>
        )}

        {lastSyncResult && (
          <div
            className="atlas-backup-result"
            style={{ marginTop: "10px" }}
            role="status"
            data-testid="atlas-relay-result"
          >
            <div className="atlas-backup-result-title">
              <CheckCircle size={14} weight="fill" />
              <span>{describeSync(lastSyncResult)}</span>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
