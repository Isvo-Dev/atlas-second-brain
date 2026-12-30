import React, { useEffect, useRef, useState } from "react";
import { Binoculars, List, Plus } from "@phosphor-icons/react";
import NewWorkspaceModal, {
  useNewWorkspaceModal,
} from "../Modals/NewWorkspace";
import ActiveWorkspaces from "./ActiveWorkspaces";
import useLogo from "@/hooks/useLogo";
import Footer from "../Footer";
import { Link, NavLink, useNavigate } from "react-router-dom";
import paths from "@/utils/paths";
import {
  NarrowBar,
  ToggleSidebarButton,
  useNarrowDrawer,
  useSidebarToggle,
} from "./SidebarToggle";
import SearchBox from "./SearchBox";
import { Tooltip } from "react-tooltip";
import { createPortal } from "react-dom";
import AtlasLogo from "@/atlas/AtlasLogo";
import { useAtlas } from "@/atlas/AtlasContext";
import { openOrCreateGeneralChat } from "@/atlas/generalChat";
import FollowingLink from "@/atlas/following/FollowingLink";
import "@/atlas/shell.css";

export default function Sidebar() {
  const { narrow, showSidebar, setShowSidebar, canToggleSidebar } =
    useSidebarToggle();

  return (
    <>
      <div
        style={
          narrow
            ? undefined
            : {
                width: showSidebar ? "292px" : "0px",
                paddingLeft: showSidebar ? "0px" : "16px",
              }
        }
        className={`atlas-sidebar ${showSidebar ? "is-open" : "is-closed"} ${narrow ? "is-narrow" : "relative transition-all duration-500"}`}
      >
        {narrow ? (
          <NarrowBar
            showSidebar={showSidebar}
            setShowSidebar={setShowSidebar}
          />
        ) : (
          canToggleSidebar && (
            <ToggleSidebarButton
              showSidebar={showSidebar}
              setShowSidebar={setShowSidebar}
            />
          )
        )}
        <div className="atlas-sidebar-body overflow-hidden h-full">
          {!narrow && (
            <div className="flex shrink-0 w-full justify-center my-[14px]">
              <div className="flex w-[250px] min-w-[250px] items-center">
                <Link to={paths.home()} aria-label="Home">
                  <AtlasLogo visible={showSidebar} />
                </Link>
              </div>
            </div>
          )}
          <div className="atlas-shell-panel relative m-[16px] rounded-[16px] bg-zinc-925 light:bg-slate-200 border-[2px] border-theme-sidebar-border light:border-none min-w-[250px] p-[10px] h-[calc(100%-72px)]">
            <div className="flex flex-col h-full min-w-[235px] overflow-hidden">
              <SidebarContent />
            </div>
          </div>
        </div>
      </div>
      <SidebarTooltips />
    </>
  );
}

export function SidebarMobileHeader() {
  const { logo } = useLogo();
  const { narrowOpen: showSidebar, setNarrowOpen: setShowSidebar } =
    useNarrowDrawer(undefined, true);
  const [showBgOverlay, setShowBgOverlay] = useState(false);

  useEffect(() => {
    // Darkens the rest of the screen
    // when sidebar is open.
    function handleBg() {
      if (showSidebar) {
        setTimeout(() => {
          setShowBgOverlay(true);
        }, 300);
      } else {
        setShowBgOverlay(false);
      }
    }
    handleBg();
  }, [showSidebar]);

  return (
    <>
      <div className="atlas-mobile-header fixed top-0 left-0 right-0 z-10 flex justify-between items-center px-4 py-2 bg-zinc-925 light:bg-white text-slate-200 shadow-lg h-16">
        <button
          type="button"
          aria-label="Show sidebar"
          onClick={() => setShowSidebar(true)}
          className="atlas-sidebar-toggle rounded-md p-2 flex items-center justify-center text-theme-text-secondary"
        >
          <List className="h-6 w-6" />
        </button>
        <div className="flex items-center justify-center flex-grow">
          <img
            src={logo}
            alt="Logo"
            className="block mx-auto h-6 w-auto"
            style={{ maxHeight: "40px", objectFit: "contain" }}
          />
        </div>
        <div className="w-12"></div>
      </div>
      <div
        style={{
          transform: showSidebar ? `translateX(0vw)` : `translateX(-100vw)`,
        }}
        className={`atlas-mobile-drawer z-99 fixed top-0 left-0 transition-all duration-500 w-[100vw] h-[100vh] supports-[height:100dvh]:h-[100dvh]`}
      >
        <div
          className={`${
            showBgOverlay
              ? "transition-all opacity-1"
              : "transition-none opacity-0"
          }  duration-500 fixed top-0 left-0 bg-theme-bg-secondary bg-opacity-75 w-screen h-[100vh] supports-[height:100dvh]:h-[100dvh]`}
          onClick={() => setShowSidebar(false)}
        />
        <div className="relative h-[100vh] supports-[height:100dvh]:h-[100dvh] fixed top-0 left-0  rounded-r-[26px] bg-zinc-925 light:bg-slate-200 w-[80%] p-[18px] ">
          <div className="w-full h-full flex flex-col overflow-x-hidden items-between">
            {/* Header Information */}
            <div className="flex w-full items-center justify-between gap-x-4 pb-4">
              <div className="flex shrink-1 w-fit items-center justify-start">
                <img
                  src={logo}
                  alt="Logo"
                  className="rounded w-full max-h-[40px]"
                  style={{ objectFit: "contain" }}
                />
              </div>
            </div>
            <SidebarContent />
          </div>
        </div>
      </div>
    </>
  );
}

/** What every sidebar shows, from "New chat" down to Settings. */
function SidebarContent() {
  const navigate = useNavigate();
  const { setWorkspaceView } = useAtlas();
  const newWorkspaceButton = useRef(null);
  const { showing, showModal, hideModal } = useNewWorkspaceModal();

  return (
    <>
      <div className="atlas-side-top">
        <button
          type="button"
          className="atlas-btn atlas-btn-primary"
          data-testid="atlas-new-general-chat"
          onClick={() =>
            openOrCreateGeneralChat({ navigate, setWorkspaceView })
          }
        >
          <Plus size={16} weight="bold" />
          New chat
        </button>
        <SearchBox />
        <FollowingLink />
        <NavLink
          to={paths.find()}
          className={({ isActive }) =>
            `atlas-nav-item ${isActive ? "is-active" : ""}`
          }
          data-testid="atlas-find-link"
        >
          <Binoculars size={16} />
          Research
        </NavLink>
      </div>
      <div className="atlas-side-lists no-scroll">
        <ActiveWorkspaces
          onNewWorkspace={(e) => {
            newWorkspaceButton.current = e.currentTarget;
            showModal();
          }}
        />
      </div>
      <div className="atlas-sidebar-bottom">
        <Footer />
      </div>
      {showing && (
        <NewWorkspaceModal
          hideModal={() => {
            hideModal();
            newWorkspaceButton.current?.focus();
          }}
        />
      )}
    </>
  );
}

function SidebarTooltips() {
  return createPortal(
    <React.Fragment>
      <Tooltip
        id="workspace-name"
        place="right"
        delayShow={800}
        className="tooltip !text-xs z-99"
      />
      <Tooltip
        id="workspace-thread-name"
        place="right"
        delayShow={800}
        className="tooltip !text-xs z-99"
      />
      <Tooltip
        id="new-workspace-tooltip"
        place="top"
        delayShow={300}
        className="tooltip !text-xs z-99"
      />
    </React.Fragment>,
    document.body
  );
}
