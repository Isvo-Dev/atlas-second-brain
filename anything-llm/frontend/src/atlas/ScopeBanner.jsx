import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  LockSimple,
  Sparkle,
  Warning,
  ChatCircleText,
  SquaresFour,
  CubeTransparent,
  UsersThree,
  CaretDown,
  CircleNotch,
} from "@phosphor-icons/react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";
import ManageWorkspace, {
  useManageWorkspaceModal,
} from "@/components/Modals/ManageWorkspace";
import Workspace from "@/models/workspace";
import paths from "@/utils/paths";
import showToast from "@/utils/toast";
import AtlasAPI from "./api";
import { useAtlas } from "./AtlasContext";
import AddSourceMenu, {
  BannerMenu,
  PostLinkDialog,
  VideoLinkDialog,
} from "./AddSourceMenu";
import PodcastDialog from "./podcast/PodcastDialog";
import PodcastProgress from "./podcast/PodcastProgress";
import usePodcasts from "./podcast/usePodcasts";
import DigestDialog from "./digest/DigestDialog";
import DigestProgress from "./digest/DigestProgress";
import { useDigests } from "./digest/useDigest";
import { readerName } from "./digest/digestText.mjs";
import { BAR_RULES, answerRule } from "./answerRule.mjs";
import AtlasAnalystDrawer from "./AtlasAnalystDrawer";
import { isGeneralChat } from "./chatScope.mjs";
import { ADD_SOURCE_EVENT } from "./events";
import { uploadBatch } from "./uploadBatch.mjs";
import UploadProblems from "./UploadProblems";
import { watchBar } from "./barEdge.mjs";
import "./banner.css";

const VIEW_TABS = [
  { id: "chat", label: "Chat", icon: ChatCircleText },
  { id: "shelf", label: "Shelf", icon: SquaresFour },
  { id: "graph3d", label: "Map", icon: CubeTransparent },
  { id: "meetings", label: "Meetings", icon: UsersThree },
];

/**
 * Rules saved from this banner. The banner remounts when the thread changes
 * while the page keeps the workspace object it loaded, so the saved rule is
 * kept beside that object until the page loads a new one.
 */
const savedRules = new WeakMap();

function ruleLabel(mode, sourceCount) {
  if (mode === "chat" && sourceCount === 0) return "General knowledge";
  return answerRule(mode).label;
}

/**
 * The bar above a workspace: its name, answer rule, views and "Add source".
 * A normal chat has no workspace to show, so it has no bar.
 * @param {boolean} props.isHome - Home has no Shelf or Map of its own, so
 * those tabs go to the workspace.
 */
export default function ScopeBanner({ workspace, onUploaded, isHome = false }) {
  const {
    workspaceView,
    setWorkspaceView,
    showScopeBanner,
    docsMetaBySlug,
    refreshWorkspaceDocsMeta,
    analystOpen,
    setAnalystOpen,
    openPdfPage,
  } = useAtlas();
  const navigate = useNavigate();

  const fileInputRef = useRef(null);
  const ruleButtonRef = useRef(null);
  const segListRef = useRef(null);
  const tabRefs = useRef({});
  const mountedRef = useRef(true);
  const [indicator, setIndicator] = useState({
    left: 0,
    width: 0,
    ready: false,
  });
  // { workspaceName, progress } while files go up, { workspaceName, failed } after
  const [upload, setUpload] = useState(null);
  const [syncingReels, setSyncingReels] = useState(false);
  // The entry for saved reels is shown only when a relay is set up.
  const [reelsSetUp, setReelsSetUp] = useState(false);
  const [modeBusy, setModeBusy] = useState(false);
  const [ruleOpen, setRuleOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [videoOpen, setVideoOpen] = useState(false);
  const [postOpen, setPostOpen] = useState(false);
  const websiteRef = useRef(null);
  const {
    showing: websiteOpen,
    showModal: openWebsite,
    hideModal: closeWebsite,
  } = useManageWorkspaceModal();

  const general = isGeneralChat(workspace);
  // Without a slug the bar and everything it opens stay away.
  const slug = general ? null : workspace?.slug;
  const workspaceName = workspace?.name || slug;
  const activeView = isHome ? "chat" : workspaceView;
  const uploading = Boolean(upload?.progress);

  // { id } of the episode the dialog is about, { file } for one that was just chosen, or null
  const [podcastDialog, setPodcastDialog] = useState(null);
  const { podcasts, ...podcastActions } = usePodcasts(slug, () => {
    refreshWorkspaceDocsMeta(slug);
    if (typeof onUploaded === "function") onUploaded();
  });
  // The dialog belongs to the workspace it was opened in.
  useEffect(() => setPodcastDialog(null), [slug]);
  // Asked each time the menu opens, so that the entry comes as soon as a relay is saved in Settings.
  useEffect(() => {
    if (!addOpen) return undefined;
    let current = true;
    AtlasAPI.getCloudRelayConfig()
      .catch(() => null)
      .then((relay) => current && setReelsSetUp(Boolean(relay?.configured)));
    return () => {
      current = false;
    };
  }, [addOpen]);

  // digest: everything that is summarised in this workspace
  const [digestOpen, setDigestOpen] = useState(false);
  const { digests, ...digestActions } = useDigests(slug, () =>
    refreshWorkspaceDocsMeta(slug)
  );
  useEffect(() => setDigestOpen(false), [slug]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (slug) {
      refreshWorkspaceDocsMeta(slug);
    }
  }, [slug, refreshWorkspaceDocsMeta]);

  // A normal chat opens as a chat, whatever the page before it showed. Only
  // its own button opens the Map, also from Home (see generalChat.js).
  const { key: visit, pathname, state: arrival } = useLocation();
  // While the next page loads, this chat is still shown and must not decide.
  const isArrival =
    general && pathname.startsWith(paths.workspace.chat(workspace.slug));
  useLayoutEffect(() => {
    if (isArrival) setWorkspaceView(arrival?.map ? "graph3d" : "chat");
  }, [isArrival, visit]);

  useEffect(() => {
    if (!websiteOpen) return;
    websiteRef.current?.focus();
    return () => {
      refreshWorkspaceDocsMeta(slug);
      document.querySelector('[data-testid="atlas-add-source"]')?.focus();
    };
  }, [websiteOpen, slug, refreshWorkspaceDocsMeta]);

  useEffect(() => {
    if (!slug) return;
    function onAddSource(e) {
      const kind = e.detail?.kind;
      if (kind === "video") setVideoOpen(true);
      else if (kind === "file" || !showScopeBanner)
        fileInputRef.current?.click();
      else setAddOpen(true);
    }
    window.addEventListener(ADD_SOURCE_EVENT, onAddSource);
    return () => window.removeEventListener(ADD_SOURCE_EVENT, onAddSource);
  }, [slug, showScopeBanner]);

  // Measure active tab position for the spring-eased sliding pill indicator
  const measureIndicator = useCallback(() => {
    const activeEl = tabRefs.current[activeView];
    const listEl = segListRef.current;
    if (!activeEl || !listEl) return;
    setIndicator({
      left: activeEl.offsetLeft,
      width: activeEl.offsetWidth,
      ready: true,
    });
  }, [activeView]);

  useLayoutEffect(() => {
    measureIndicator();
  }, [measureIndicator, slug, showScopeBanner]);

  useEffect(() => {
    const listEl = segListRef.current;
    if (!listEl || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => measureIndicator());
    ro.observe(listEl);
    window.addEventListener("resize", measureIndicator);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measureIndicator);
    };
  }, [measureIndicator, slug, showScopeBanner]);

  function openView(id) {
    setWorkspaceView(id);
    if (isHome && id !== "chat") navigate(paths.workspace.chat(slug));
  }

  function handleTabKeyDown(e) {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const idx = VIEW_TABS.findIndex(
      (t) => tabRefs.current[t.id] === document.activeElement
    );
    const next = VIEW_TABS[(idx + step + VIEW_TABS.length) % VIEW_TABS.length];
    tabRefs.current[next.id]?.focus();
    // On Home a view leaves the page, so arrows only move and Enter opens.
    if (!isHome) setWorkspaceView(next.id);
  }

  if (!slug) return null;

  const docsState = docsMetaBySlug[slug];
  const docsCount = Array.isArray(docsState?.documents)
    ? docsState.documents.length
    : Array.isArray(workspace?.documents)
      ? workspace.documents.length
      : 0;

  const chatMode = (
    savedRules.get(workspace) ||
    workspace?.chatMode ||
    ""
  ).toLowerCase();
  const isQueryMode = chatMode === "query";
  const isPureGeneralChat = chatMode === "chat" && docsCount === 0;
  const isListedRule = BAR_RULES.some((rule) => rule.id === chatMode);

  async function handleRuleChange(nextMode) {
    if (modeBusy || nextMode === chatMode) return;
    setModeBusy(true);
    try {
      const { workspace: updated, message } = await Workspace.update(slug, {
        chatMode: nextMode,
      });
      if (!updated) {
        showToast(message || "Could not change the answer rule.", "error");
        return;
      }
      savedRules.set(workspace, updated.chatMode || nextMode);
      showToast(
        `${workspaceName} now answers with: ${ruleLabel(nextMode, docsCount)}.`,
        "success"
      );
    } catch (err) {
      console.error("Changing the answer rule failed:", err);
      showToast("Could not change the answer rule.", "error");
    } finally {
      setModeBusy(false);
    }
  }

  async function handleFileSelected(event) {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    if (!files.length) return;
    // A recording takes minutes, so its own dialog says how long first.
    if (files.length === 1 && /\.(mp3|m4a|wav)$/i.test(files[0].name)) {
      setPodcastDialog({ file: files[0] });
      return;
    }
    if (uploading) {
      showToast("Wait until the files before these are added.", "info");
      return;
    }

    const { added, failed, partly } = await uploadBatch(
      files,
      (file) => AtlasAPI.uploadDocument(slug, file),
      (progress) => setUpload({ workspaceName, progress })
    );
    setUpload(
      failed.length || partly.length ? { workspaceName, failed, partly } : null
    );
    if (added > 0) {
      showToast(
        `Added ${added} ${added === 1 ? "file" : "files"} to ${workspaceName}.`,
        "success"
      );
    }
    // The strip under the banner is gone when the user went elsewhere.
    if (!mountedRef.current) {
      const names = (files) => files.map((f) => f.name).join(", ");
      if (failed.length)
        showToast(
          `These files did not work in ${workspaceName}: ${names(failed)}`,
          "error",
          { autoClose: false }
        );
      if (partly.length)
        showToast(
          `Some pages of these files have no readable text: ${names(partly)}`,
          "warning",
          { autoClose: false }
        );
    }
    await refreshWorkspaceDocsMeta(slug);
    if (typeof onUploaded === "function") onUploaded();
  }

  /** digest: adds a file like any other, then has its summary made. */
  async function digestFile(file) {
    setUpload({ workspaceName, progress: file.name });
    try {
      const { document, readNotice, embedError } =
        await AtlasAPI.uploadDocument(slug, file);
      setUpload(null);
      await refreshWorkspaceDocsMeta(slug);
      if (!document)
        return showToast(
          readNotice || embedError || "Atlas could not read this file.",
          "error"
        );
      await digestActions.start(document.docpath);
    } catch (error) {
      console.error("Adding a file for a summary failed:", error);
      setUpload(null);
      showToast(`${file.name} could not be added: ${error.message}`, "error");
    }
  }

  async function handleAddVideo({ url, title }) {
    const res = await AtlasAPI.ingestReel(slug, {
      url,
      title,
      allowNetwork: true,
    });
    if (res?.embedded === false) {
      showToast(
        `The video was saved in ${workspaceName}, but Atlas cannot search it.`,
        "warning"
      );
    } else {
      showToast(`Video added to ${workspaceName}.`, "success");
    }
    refreshWorkspaceDocsMeta(slug);
    if (typeof onUploaded === "function") onUploaded();
  }

  async function handleAddPost({ url }) {
    await AtlasAPI.addPost(slug, url);
    showToast(`Post added to ${workspaceName}.`, "success");
    refreshWorkspaceDocsMeta(slug);
    if (typeof onUploaded === "function") onUploaded();
  }

  async function handleQuickCloudSync() {
    if (syncingReels) return;
    setSyncingReels(true);
    try {
      const cfg = await AtlasAPI.getCloudRelayConfig().catch(() => null);
      if (!cfg?.configured) {
        showToast("Connect your saved reels here first.", "info");
        navigate(paths.settings.atlas("connectors"));
        return;
      }
      const res = await AtlasAPI.syncCloudInbox({ target_workspace: slug });
      await refreshWorkspaceDocsMeta(slug);
      if (typeof onUploaded === "function") onUploaded();
      const synced = res?.synced_count ?? res?.synced ?? 0;
      const failed = res?.failed ?? 0;
      const repos = res?.repoCardsEmbeddedCount ?? 0;
      const addedText =
        synced > 0
          ? `Added ${synced} saved ${synced === 1 ? "reel" : "reels"}${
              repos
                ? ` and ${repos} GitHub ${repos === 1 ? "project" : "projects"}`
                : ""
            } to ${workspaceName}.`
          : "";
      if (failed > 0) {
        showToast(
          `${addedText} ${failed} ${failed === 1 ? "reel" : "reels"} could not be added.`.trim(),
          "warning"
        );
      } else {
        showToast(addedText || "No new saved reels.", "success");
      }
    } catch (err) {
      console.error("Syncing saved reels failed:", err);
      showToast("Could not sync your saved reels. Try again.", "error");
    } finally {
      setSyncingReels(false);
    }
  }

  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".pdf,.docx,.pptx,.xlsx,.html,.htm,.md,.txt,.eml,.mp4,.webm,.mov,.mp3,.m4a,.wav,.ogg,.flac,.png,.jpg,.jpeg,.webp"
        style={{ display: "none" }}
        onChange={handleFileSelected}
        data-testid="atlas-add-source-input"
      />

      {showScopeBanner && (
        <div
          ref={watchBar}
          className="atlas-scope-banner"
          data-testid="atlas-scope-banner"
        >
          {/* Left: workspace, answer rule */}
          <div className="atlas-scope-left">
            <span
              className="atlas-banner-name"
              title={workspaceName}
              data-testid="atlas-scope-name"
            >
              {workspaceName}
            </span>
            <button
              ref={ruleButtonRef}
              type="button"
              onClick={() => setRuleOpen(!ruleOpen)}
              aria-haspopup="menu"
              aria-expanded={ruleOpen}
              aria-label={`Answer rule: ${ruleLabel(chatMode, docsCount)}`}
              data-testid="atlas-scope-mode-toggle"
              data-chat-mode={chatMode}
              className={`atlas-scope-lock-badge atlas-scope-mode-btn ${isQueryMode ? "" : "is-warning"}`}
            >
              {modeBusy ? (
                <CircleNotch size={13} className="animate-spin" />
              ) : isQueryMode ? (
                <LockSimple size={13} weight="bold" />
              ) : isPureGeneralChat ? (
                <Sparkle size={13} weight="bold" />
              ) : (
                <Warning size={13} weight="bold" />
              )}
              <span>{ruleLabel(chatMode, docsCount)}</span>
              <CaretDown size={12} />
            </button>
            {ruleOpen && (
              <BannerMenu
                label="Answer rule"
                heading="How Atlas answers here"
                note={
                  isListedRule
                    ? "Sources in other workspaces are not used."
                    : `Now set to: ${ruleLabel(chatMode, docsCount)}. Pick a rule above to change it.`
                }
                buttonRef={ruleButtonRef}
                onClose={() => setRuleOpen(false)}
                data-testid="atlas-rule-menu"
              >
                {BAR_RULES.map((rule) => (
                  <button
                    key={rule.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={chatMode === rule.id}
                    tabIndex={-1}
                    className="atlas-menu-item"
                    disabled={modeBusy}
                    onClick={() => handleRuleChange(rule.id)}
                    data-testid={`atlas-rule-${rule.id}`}
                  >
                    <span>
                      <strong>{rule.label}</strong>
                      <small>
                        {rule.text}
                        {rule.id === "chat" &&
                          docsCount === 0 &&
                          " There are no sources here yet, so only general knowledge is used."}
                      </small>
                    </span>
                  </button>
                ))}
              </BannerMenu>
            )}
          </div>

          {/* Center: Animated Sliding Segmented View Switcher */}
          <div
            ref={segListRef}
            className="atlas-segmented atlas-segmented-sliding"
            role="tablist"
            aria-label="Workspace view"
            onKeyDown={handleTabKeyDown}
          >
            <span
              className={`atlas-segmented-indicator ${indicator.ready ? "is-ready" : ""}`}
              aria-hidden="true"
              style={{
                width: `${indicator.width}px`,
                transform: `translate3d(${indicator.left}px, 0, 0)`,
              }}
            />
            {VIEW_TABS.map((tab) => {
              const Icon = tab.icon;
              const active = activeView === tab.id;
              return (
                <button
                  key={tab.id}
                  ref={(el) => {
                    tabRefs.current[tab.id] = el;
                  }}
                  type="button"
                  role="tab"
                  tabIndex={active ? 0 : -1}
                  aria-selected={active}
                  aria-label={
                    tab.id === "shelf"
                      ? `Shelf, ${docsCount} ${docsCount === 1 ? "source" : "sources"}`
                      : undefined
                  }
                  className={`atlas-segmented-btn ${active ? "is-active" : ""}`}
                  onClick={() => openView(tab.id)}
                  data-testid={`atlas-view-${tab.id}`}
                >
                  <Icon size={13} weight={active ? "fill" : "regular"} />
                  <span>{tab.label}</span>
                  {tab.id === "shelf" && (
                    <span
                      className="atlas-tab-count"
                      data-testid="atlas-scope-sources"
                    >
                      {docsCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Right: Add source */}
          <div className="atlas-scope-actions">
            <AddSourceMenu
              workspaceName={workspaceName}
              open={addOpen}
              setOpen={setAddOpen}
              uploading={uploading}
              syncing={syncingReels}
              onDigest={() => setDigestOpen(true)}
              onFile={() => fileInputRef.current?.click()}
              onPodcast={() => setPodcastDialog({})}
              onVideo={() => setVideoOpen(true)}
              onPost={() => setPostOpen(true)}
              onSync={reelsSetUp ? handleQuickCloudSync : null}
              onWebsite={openWebsite}
              onFind={() =>
                navigate(paths.find(), { state: { workspace: slug } })
              }
            />
          </div>
        </div>
      )}

      {upload && (
        <div
          className="atlas-notice atlas-banner-notice"
          role="status"
          data-testid="atlas-upload-status"
        >
          {upload.failed ? (
            <>
              <UploadProblems {...upload} />
              <button
                type="button"
                className="atlas-btn"
                onClick={() => setUpload(null)}
                data-testid="atlas-upload-dismiss"
              >
                Dismiss
              </button>
            </>
          ) : (
            <>
              <CircleNotch size={14} className="animate-spin" />
              <span>
                Adding files to {upload.workspaceName}: {upload.progress}
              </span>
            </>
          )}
        </div>
      )}

      <PodcastProgress
        podcasts={podcasts.filter(({ id }) => id !== podcastDialog?.id)}
        workspaceName={workspaceName}
        onOpen={(podcast) => {
          openPdfPage(slug, podcast.filename);
          podcastActions.remove(podcast.id).catch(() => {});
        }}
        onContinue={({ id }) => setPodcastDialog({ id })}
        onRemove={({ id }) =>
          podcastActions
            .remove(id)
            .catch(() => showToast("Atlas did not answer. Try again.", "error"))
        }
      />

      {/* digest */}
      <DigestProgress
        digests={digests}
        onOpen={(item) => {
          openPdfPage(slug, readerName(item, docsState), 1, {
            docId: item.docId,
          });
          if (item.status === "done")
            digestActions.remove(item).catch(() => {});
        }}
        onListen={(item) => {
          digestActions.remove(item).catch(() => {});
          setPodcastDialog({ url: item.address });
        }}
        onRemove={(item) =>
          digestActions
            .remove(item)
            .catch(() => showToast("Atlas did not answer. Try again.", "error"))
        }
      />
      {digestOpen && (
        <DigestDialog
          workspaceName={workspaceName}
          onLink={digestActions.addLink}
          onDocument={digestFile}
          onSound={(file) => setPodcastDialog({ file })}
          onClose={() => setDigestOpen(false)}
        />
      )}

      <AtlasAnalystDrawer
        workspace={workspace}
        open={Boolean(analystOpen)}
        onClose={() => setAnalystOpen(false)}
      />

      {videoOpen && (
        <VideoLinkDialog
          workspaceName={workspaceName}
          onSubmit={handleAddVideo}
          onClose={() => setVideoOpen(false)}
        />
      )}
      {postOpen && (
        <PostLinkDialog
          workspaceName={workspaceName}
          onSubmit={handleAddPost}
          onClose={() => setPostOpen(false)}
        />
      )}

      {podcastDialog && (
        <PodcastDialog
          workspaceName={workspaceName}
          podcast={podcasts.find(({ id }) => id === podcastDialog.id)}
          file={podcastDialog.file}
          url={podcastDialog.url}
          actions={podcastActions}
          onPodcast={(id) => setPodcastDialog({ id })}
          onClose={() => setPodcastDialog(null)}
        />
      )}

      {/* In the body, or the chat panel would cut the full-screen dialog. */}
      {websiteOpen &&
        createPortal(
          <div
            ref={websiteRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label={`Add a website or other service to ${workspaceName}`}
          >
            <ManageWorkspace hideModal={closeWebsite} providedSlug={slug} />
          </div>,
          document.body
        )}
    </>
  );
}
