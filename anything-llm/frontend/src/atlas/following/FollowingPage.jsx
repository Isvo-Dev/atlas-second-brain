import { useCallback, useEffect, useRef, useState } from "react";
import { isMobile } from "react-device-detect";
import Sidebar, { SidebarMobileHeader } from "@/components/Sidebar";
import { REFETCH_WORKSPACES_EVENT } from "@/components/Sidebar/ActiveWorkspaces";
import PasswordModal, { usePasswordModal } from "@/components/Modals/Password";
import { FullScreenLoader } from "@/components/Preloader";
import useUser from "@/hooks/useUser";
import Workspace from "@/models/workspace";
import { PERMISSIONS, userCan } from "@/utils/permissions";
import showToast from "@/utils/toast";
import { useAtlas } from "../AtlasContext";
import { splitWorkspaces } from "../chatScope.mjs";
import { loadRecentPlaces } from "../paletteItems.mjs";
import AddFollow from "./AddFollow";
import FollowApi, { FOLLOWING_CHANGED } from "./followApi";
import FollowCard from "./FollowCard";
import { isBusy } from "./followText.mjs";
import "./following.css";

const BUSY_MS = 1_500;
const QUIET_MS = 15_000;
const UNDO_MS = 60_000;

export default function FollowingPage() {
  const { loading, requiresAuth, mode } = usePasswordModal();
  if (loading) return <FullScreenLoader />;
  if (requiresAuth !== false)
    return <>{requiresAuth !== null && <PasswordModal mode={mode} />}</>;
  return (
    <div className="w-screen h-screen overflow-hidden bg-zinc-950 light:bg-slate-50 flex">
      {isMobile ? <SidebarMobileHeader /> : <Sidebar />}
      <div
        style={{ height: isMobile ? "100%" : "calc(100% - 32px)" }}
        className="atlas-settings-surface atlas-follow-surface relative md:ml-[2px] md:mr-[16px] md:my-[16px] md:rounded-[10px] border border-theme-sidebar-border bg-theme-bg-primary w-full overflow-hidden flex flex-col"
      >
        <main className="atlas-settings-shell">
          <Following />
        </main>
      </div>
    </div>
  );
}

function Following() {
  const { user } = useUser();
  const { openPdfPage, refreshWorkspaceDocsMeta } = useAtlas();
  const [follows, setFollows] = useState(null);
  const [notices, setNotices] = useState([]);
  const [failed, setFailed] = useState(false);
  const [workspaces, setWorkspaces] = useState(null);
  // `undo`: the follow that was just stopped
  const [said, setSaid] = useState({ text: "", undo: null });
  const [now, setNow] = useState(() => Date.now());
  const latest = useRef(0);
  const saidRef = useRef(null);
  const mayAdd = userCan(user, PERMISSIONS.documentsManage);
  const [preferred] = useState(
    () => loadRecentPlaces(() => window.localStorage)[0]?.slug ?? ""
  );

  const refresh = useCallback(async () => {
    const turn = ++latest.current;
    try {
      const answer = await FollowApi.list();
      if (turn !== latest.current) return;
      setFollows(answer.follows);
      setNotices(answer.notices);
      setFailed(false);
    } catch {
      if (turn === latest.current) setFailed(true);
    }
    setNow(Date.now());
    window.dispatchEvent(new Event(FOLLOWING_CHANGED));
  }, []);

  // The button that was pressed is gone, so the message takes the focus and comes into view.
  useEffect(() => {
    if (said.text) saidRef.current?.focus();
    if (!said.undo) return;
    const timer = setTimeout(
      () => setSaid(({ text }) => ({ text, undo: null })),
      UNDO_MS
    );
    return () => clearTimeout(timer);
  }, [said]);

  useEffect(() => {
    refresh();
    Workspace.all()
      .then((list) => setWorkspaces(splitWorkspaces(list ?? []).workspaces))
      .catch(() => setWorkspaces([]));
  }, [refresh]);

  // `now` changes with each answer, so this also goes on when nothing else did.
  useEffect(() => {
    const timer = setTimeout(
      refresh,
      follows && isBusy(follows) ? BUSY_MS : QUIET_MS
    );
    return () => clearTimeout(timer);
  }, [follows, now, refresh]);

  /** Does it, says when it did not work, and shows what is true now. */
  async function change(request) {
    let worked = true;
    try {
      await request();
    } catch (error) {
      worked = false;
      showToast(
        error.data?.error || "Atlas could not do this. Try again.",
        "error"
      );
    }
    await refresh();
    return worked;
  }

  async function undoStop({ workspace, id, name }) {
    if (await change(() => FollowApi.undoStop(workspace.slug, id)))
      setSaid({ text: `You follow ${name} again.`, undo: null });
  }

  const actions = {
    look: ({ workspace, id }) =>
      change(() => FollowApi.look(workspace.slug, id)),
    change: ({ workspace, id }, changes) =>
      change(() => FollowApi.change(workspace.slug, id, changes)),
    stop: async (follow) => {
      const { workspace, id, name } = follow;
      if (!(await change(() => FollowApi.stop(workspace.slug, id)))) return;
      setSaid({
        text: `You no longer follow ${name}. What was added stays in ${workspace.name}.`,
        undo: follow,
      });
    },
    seen: ({ workspace, id }) =>
      change(() => FollowApi.seen(workspace.slug, id)),
    piece: ({ workspace, id }, piece, action) => {
      if (action !== "open")
        return change(() => FollowApi.add(workspace.slug, id, piece.key));
      // The reader finds the text of an episode in the list of sources, which may be older than this piece.
      refreshWorkspaceDocsMeta(workspace.slug);
      openPdfPage(workspace.slug, piece.filename);
      return change(() => FollowApi.seen(workspace.slug, id, piece.key));
    },
  };

  return (
    <div
      className="atlas-settings-container"
      data-testid="atlas-following-page"
    >
      <div>
        <h1 className="atlas-page-title">Following</h1>
        <p className="atlas-help">
          Atlas watches these channels, podcasts and newsletters and adds what
          is new to your workspace.
        </p>
      </div>
      {mayAdd && workspaces && (
        <AddFollow
          workspaces={workspaces}
          preferred={preferred}
          mayCreate={userCan(user, PERMISSIONS.workspacesCreate)}
          draftKey={`atlas-follow-address-${user?.id ?? 0}`}
          onCreated={(workspace) => {
            setWorkspaces([workspace]);
            window.dispatchEvent(new CustomEvent(REFETCH_WORKSPACES_EVENT));
          }}
          onFollowed={async (name, workspace) => {
            setSaid({
              text: `You follow ${name} now. New pieces go to ${workspace}.`,
              undo: null,
            });
            await refresh();
          }}
        />
      )}
      <p
        ref={saidRef}
        tabIndex={-1}
        className="atlas-help atlas-follow-said"
        role="status"
      >
        {said.text}
        {said.undo && (
          <button
            type="button"
            className="atlas-btn"
            onClick={() => undoStop(said.undo)}
            data-testid="atlas-follow-undo"
          >
            Undo
          </button>
        )}
      </p>
      {failed && (
        <p className="atlas-notice" role="alert">
          Atlas could not load this list. It tries again by itself.
        </p>
      )}
      {notices.map((notice) => (
        <p key={notice} className="atlas-notice">
          {notice}
        </p>
      ))}
      {follows?.map((follow) => (
        <FollowCard
          key={follow.id}
          follow={follow}
          now={now}
          actions={actions}
        />
      ))}
      {follows?.length === 0 && (
        <p className="atlas-help">You do not follow anything yet.</p>
      )}
    </div>
  );
}
