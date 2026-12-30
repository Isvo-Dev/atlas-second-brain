import React, { useEffect, useState } from "react";
import { PERMISSIONS, userCan } from "@/utils/permissions";
import { Link, Navigate, NavLink, useParams } from "react-router-dom";
import Sidebar from "@/components/Sidebar";
import Workspace from "@/models/workspace";
import PasswordModal, { usePasswordModal } from "@/components/Modals/Password";
import { isMobile } from "react-device-detect";
import { FullScreenLoader } from "@/components/Preloader";
import { ArrowLeft } from "@phosphor-icons/react";
import paths from "@/utils/paths";
import GeneralAppearance from "./GeneralAppearance";
import ChatSettings from "./ChatSettings";
import VectorDatabase from "./VectorDatabase";
import Members from "./Members";
import WorkspaceAgentConfiguration from "./AgentConfig";
import useUser from "@/hooks/useUser";
import System from "@/models/system";
import { workspaceReturnPath } from "@/utils/lastWorkspaceThread";
import { tabToShow, visibleTabs } from "./tabs.mjs";
import "@/atlas/settings.css";

const CONTENT = {
  "general-appearance": GeneralAppearance,
  "chat-settings": ChatSettings,
  "vector-database": VectorDatabase,
  "agent-config": WorkspaceAgentConfiguration,
  members: Members,
};

export default function WorkspaceSettings() {
  const { loading, requiresAuth, mode } = usePasswordModal();

  if (loading) return <FullScreenLoader />;
  if (requiresAuth !== false) {
    return <>{requiresAuth !== null && <PasswordModal mode={mode} />}</>;
  }

  return <ShowWorkspaceSettings />;
}

function ShowWorkspaceSettings() {
  const { slug, tab } = useParams();
  const { user } = useUser();
  // Read again for every tab, so that a tab never starts from old values.
  const [loaded, setLoaded] = useState(null);

  useEffect(() => {
    let current = true;
    async function getWorkspace() {
      const workspace = await Workspace.bySlug(slug);
      const settings = workspace ? await System.keys() : null;
      if (current)
        setLoaded({ slug, tab, workspace, settings: settings ?? {} });
    }
    getWorkspace();
    return () => {
      current = false;
    };
  }, [slug, tab]);

  if (loaded?.slug !== slug) return <FullScreenLoader />;
  const { workspace, settings } = loaded;
  // The workspace does not exist or this user cannot reach it.
  if (!workspace) return <Navigate to={paths.home()} replace />;

  const access = {
    canManage: userCan(user, PERMISSIONS.workspacesManage),
    canManageMembers: !!user && userCan(user, PERMISSIONS.workspacesMembers),
  };
  const tabs = visibleTabs(access);
  const shown = tabToShow(tab, access);
  if (!shown) return <Navigate to={paths.workspace.chat(slug)} replace />;
  if (shown !== tab) {
    const { path } = tabs.find((item) => item.id === shown);
    return <Navigate to={paths.workspace.settings[path](slug)} replace />;
  }

  const TabContent = CONTENT[shown];
  return (
    <div className="w-screen h-screen overflow-hidden bg-zinc-950 light:bg-slate-50 flex">
      {!isMobile && <Sidebar />}
      <div
        style={{ height: isMobile ? "100%" : "calc(100% - 32px)" }}
        className="atlas-settings-surface relative md:ml-[2px] md:mr-[16px] md:my-[16px] md:rounded-[10px] border border-theme-sidebar-border bg-theme-bg-primary w-full h-full overflow-hidden flex flex-col"
      >
        <main className="atlas-settings-shell">
          <div className="atlas-settings-container">
            <div className="atlas-settings-header">
              <div className="atlas-set-break">
                <h1 className="atlas-settings-title">{workspace.name}</h1>
                <p className="atlas-help">
                  Settings of this workspace. Changes are saved as you make
                  them.
                </p>
              </div>
              <Link to={workspaceReturnPath(slug)} className="atlas-btn">
                <ArrowLeft size={14} />
                <span>Back to the chat</span>
              </Link>
            </div>

            <nav aria-label="Workspace settings">
              <div className="atlas-settings-tabbar">
                {tabs.map((item) => (
                  <NavLink
                    key={item.id}
                    to={paths.workspace.settings[item.path](slug)}
                    className={({ isActive }) =>
                      `atlas-btn ${isActive ? "atlas-btn-subtle is-selected" : ""}`
                    }
                  >
                    {item.label}
                  </NavLink>
                ))}
              </div>
            </nav>

            {loaded.tab === tab && (
              <TabContent
                workspace={workspace}
                settings={settings}
                onRename={(name) =>
                  setLoaded((prev) => ({
                    ...prev,
                    workspace: { ...prev.workspace, name },
                  }))
                }
              />
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
