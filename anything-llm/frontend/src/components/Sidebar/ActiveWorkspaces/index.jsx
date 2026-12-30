import React, { useState, useEffect } from "react";
import { PERMISSIONS, userCan } from "@/utils/permissions";
import * as Skeleton from "react-loading-skeleton";
import "react-loading-skeleton/dist/skeleton.css";
import Workspace from "@/models/workspace";
import paths from "@/utils/paths";
import { Link, useParams, useNavigate, useMatch } from "react-router-dom";
import {
  ArrowDown,
  ArrowUp,
  FilePlus,
  GearSix,
  NotePencil,
  Plus,
} from "@phosphor-icons/react";
import { useTranslation } from "react-i18next";
import useUser from "@/hooks/useUser";
import ThreadContainer, { THREAD_FORK_EVENT } from "./ThreadContainer";
import RowMenu from "../RowMenu";
import addSourceAfterOpening from "./addSourceAfterOpening";
import showToast from "@/utils/toast";
import { requestAddSource } from "@/atlas/events";
import { useAtlas } from "@/atlas/AtlasContext";
import { moveWorkspace, orderWorkspaces } from "@/atlas/chatList.mjs";
import { safeJsonParse } from "@/utils/request";
import { splitWorkspaces } from "@/atlas/chatScope.mjs";

export const REFETCH_WORKSPACES_EVENT = "refetchWorkspaces";

/**
 * The two lists of the sidebar: normal chats, and workspaces with the chats of
 * the open one.
 */
export default function ActiveWorkspaces({ onNewWorkspace }) {
  const { t } = useTranslation();
  const { slug } = useParams();
  const { user } = useUser();
  const [loading, setLoading] = useState(true);
  const [general, setGeneral] = useState(null);
  const [workspaces, setWorkspaces] = useState([]);

  async function getWorkspaces() {
    const lists = splitWorkspaces(await Workspace.all());
    setGeneral(lists.general);
    const savedOrder = localStorage.getItem(Workspace.workspaceOrderStorageKey);
    setWorkspaces(
      orderWorkspaces(lists.workspaces, safeJsonParse(savedOrder, []))
    );
    setLoading(false);
  }

  useEffect(() => {
    getWorkspaces();

    // Refetch when a workspace is created elsewhere in the app (eg: the
    // NewWorkspace modal) since those flows navigate via the router and no
    // longer trigger a full page reload.
    window.addEventListener(REFETCH_WORKSPACES_EVENT, getWorkspaces);
    return () =>
      window.removeEventListener(REFETCH_WORKSPACES_EVENT, getWorkspaces);
  }, []);

  if (loading) {
    return (
      <Skeleton.default
        height={40}
        width="100%"
        count={5}
        baseColor="var(--theme-sidebar-item-default)"
        highlightColor="var(--theme-sidebar-item-hover)"
        enableAnimation={true}
        className="my-1"
      />
    );
  }

  /** Moves a workspace one place. The order is kept in this browser. */
  function move(workspace, step) {
    const moved = moveWorkspace(workspaces, workspace.id, step);
    setWorkspaces(moved);
    if (Workspace.storeWorkspaceOrder(moved.map(({ id }) => id))) return;
    showToast("The new order could not be saved.", "error");
    getWorkspaces();
  }

  return (
    <>
      <section>
        <div className="atlas-side-head">
          <h2 className="atlas-side-title">Chats</h2>
        </div>
        {general ? (
          <ThreadContainer workspace={general} />
        ) : (
          <p className="atlas-meta atlas-side-empty">No chats yet</p>
        )}
      </section>
      <section>
        <div className="atlas-side-head">
          <h2 className="atlas-side-title">Workspaces</h2>
          {userCan(user, PERMISSIONS.workspacesCreate) && (
            <button
              type="button"
              className="atlas-row-btn"
              aria-label={t("new-workspace.title")}
              data-tooltip-id="new-workspace-tooltip"
              data-tooltip-content={t("new-workspace.title")}
              onClick={onNewWorkspace}
            >
              <Plus size={16} weight="bold" />
            </button>
          )}
        </div>
        {workspaces.length === 0 && (
          <p className="atlas-meta atlas-side-empty">No workspaces yet</p>
        )}
        <div role="list" aria-label="Workspaces">
          {workspaces.map((workspace, index) => {
            const isOpen = workspace.slug === slug;
            return (
              <div key={workspace.id} role="listitem">
                <div className="atlas-ws-row">
                  <Link
                    to={paths.workspace.chat(workspace.slug)}
                    // "true", not "page": the open chat is the page.
                    aria-current={isOpen ? "true" : undefined}
                    className="atlas-ws-link"
                    data-tooltip-id="workspace-name"
                    data-tooltip-content={workspace.name}
                  >
                    {workspace.name}
                  </Link>
                  <WorkspaceMenu
                    workspace={workspace}
                    isOpen={isOpen}
                    onMoveUp={index > 0 ? () => move(workspace, -1) : null}
                    onMoveDown={
                      index < workspaces.length - 1
                        ? () => move(workspace, 1)
                        : null
                    }
                  />
                </div>
                {isOpen && <ThreadContainer workspace={workspace} />}
              </div>
            );
          })}
        </div>
      </section>
    </>
  );
}

function WorkspaceMenu({ workspace, isOpen, onMoveUp, onMoveDown }) {
  const navigate = useNavigate();
  const { user } = useUser();
  const { setWorkspaceView } = useAtlas();
  const isInWorkspaceSettings = !!useMatch("/workspace/:slug/settings/:tab");
  const canManage = userCan(user, PERMISSIONS.workspacesManage);

  async function startChat() {
    const { thread } = await Workspace.threads.new(workspace.slug);
    if (!thread) {
      showToast("Could not start a new chat. Try again.", "error", {
        clear: true,
      });
      return;
    }
    // List the chat now: leaving the page can still be cancelled while an
    // answer is being written, and the chat exists either way.
    window.dispatchEvent(new CustomEvent(THREAD_FORK_EVENT));
    setWorkspaceView("chat");
    navigate(paths.workspace.thread(workspace.slug, thread.slug));
  }

  function addSource() {
    if (isOpen && !isInWorkspaceSettings) return requestAddSource();
    addSourceAfterOpening(workspace.slug, navigate);
  }

  const items = [
    { label: "New chat", icon: NotePencil, onSelect: startChat },
    userCan(user, PERMISSIONS.documentsManage) && {
      label: "Add source",
      icon: FilePlus,
      onSelect: addSource,
    },
    {
      label: "Move up",
      icon: ArrowUp,
      onSelect: onMoveUp,
      disabled: !onMoveUp,
    },
    {
      label: "Move down",
      icon: ArrowDown,
      onSelect: onMoveDown,
      disabled: !onMoveDown,
    },
    (canManage || userCan(user, PERMISSIONS.workspacesMembers)) && {
      label: "Workspace settings",
      icon: GearSix,
      onSelect: () =>
        navigate(
          canManage
            ? paths.workspace.settings.generalAppearance(workspace.slug)
            : paths.workspace.settings.members(workspace.slug)
        ),
    },
  ].filter(Boolean);

  return <RowMenu label={`Options for ${workspace.name}`} items={items} />;
}
