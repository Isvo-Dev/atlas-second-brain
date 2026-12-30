import React, { useEffect, useState } from "react";
import { House, List, SlidersHorizontal } from "@phosphor-icons/react";
import { isMobile } from "react-device-detect";
import { Link, useLocation } from "react-router-dom";
import paths, { isPathMatch } from "@/utils/paths";
import AtlasLogo from "@/atlas/AtlasLogo";
import { ADVANCED_HREF, ATLAS_SETTINGS_PANELS } from "@/atlas/settingsPanels";
import { ADVANCED_GROUPS } from "@/atlas/advanced/advancedLinks.mjs";
import Footer from "../Footer";
import { NarrowBar, useNarrowDrawer } from "../Sidebar/SidebarToggle";
import "@/atlas/shell.css";
import "@/atlas/settings.css";

export default function SettingsSidebar() {
  const {
    narrow,
    narrowOpen: showSidebar,
    setNarrowOpen: setShowSidebar,
  } = useNarrowDrawer(undefined, isMobile);
  const [showBgOverlay, setShowBgOverlay] = useState(false);

  useEffect(() => {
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

  if (isMobile) {
    return (
      <>
        <div className="atlas-mobile-header fixed top-0 left-0 right-0 z-10 flex justify-between items-center px-4 py-2 bg-zinc-925 light:bg-white text-theme-text-secondary shadow-lg h-16">
          <button
            type="button"
            aria-label="Show sidebar"
            onClick={() => setShowSidebar(true)}
            className="atlas-sidebar-toggle rounded-md p-2 flex items-center justify-center text-theme-text-secondary"
          >
            <List className="h-6 w-6" />
          </button>
          <div className="flex items-center justify-center flex-grow">
            <AtlasLogo />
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
          <div className="h-[100vh] supports-[height:100dvh]:h-[100dvh] fixed top-0 left-0 rounded-r-[26px] bg-zinc-925 light:bg-slate-200 w-[80%] p-[18px]">
            <div className="w-full h-full flex flex-col overflow-x-hidden items-between">
              {/* Header Information */}
              <div className="flex w-full items-center justify-between gap-x-4">
                <AtlasLogo />
                <div className="flex gap-x-2 items-center text-slate-500 shrink-0">
                  <a
                    href={paths.home()}
                    aria-label="Home"
                    className="transition-all duration-300 p-2 rounded-full text-white bg-theme-action-menu-bg hover:bg-theme-action-menu-item-hover hover:border-slate-100 hover:border-opacity-50 border-transparent border"
                  >
                    <House className="h-4 w-4" />
                  </a>
                </div>
              </div>

              {/* Primary Body */}
              <h2 className="atlas-section-title ml-2 mt-4">Settings</h2>
              <div className="flex-1 min-h-0 flex flex-col gap-y-2 w-full pt-[10px] overflow-y-scroll no-scroll">
                <AtlasSettingsNav />
              </div>
              <div className="atlas-sidebar-bottom">
                <Footer />
              </div>
            </div>
          </div>
        </div>
      </>
    );
  }

  return (
    <div
      className={`atlas-sidebar is-settings ${narrow ? "is-narrow" : ""} ${!narrow || showSidebar ? "is-open" : "is-closed"}`}
    >
      {narrow && (
        <NarrowBar showSidebar={showSidebar} setShowSidebar={setShowSidebar} />
      )}
      <div className="atlas-sidebar-body h-full">
        {!narrow && (
          <Link
            to={paths.home()}
            aria-label="Home"
            className="flex shrink-0 items-center justify-start mx-[20.5px] my-[14px]"
          >
            <AtlasLogo />
          </Link>
        )}
        <div className="atlas-shell-panel relative m-[16px] rounded-[16px] bg-zinc-925 light:bg-slate-200 border-[2px] border-theme-sidebar-border light:border-none min-w-[250px] p-[10px] h-[calc(100%-72px)]">
          <div className="w-full h-full flex flex-col overflow-x-hidden items-between min-w-[235px]">
            <h2 className="atlas-section-title ml-2 mt-[4px]">Settings</h2>
            <div className="flex-1 min-h-0 flex flex-col gap-y-1.5 w-full pt-[10px] overflow-y-scroll no-scroll">
              <AtlasSettingsNav />
            </div>
            <div className="atlas-sidebar-bottom">
              <Footer />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function AtlasSettingsNav() {
  const { pathname } = useLocation();
  // The technical pages have no entry of their own, so Advanced stands for them.
  const inAdvanced =
    pathname === ADVANCED_HREF ||
    ADVANCED_GROUPS.some((group) =>
      group.links.some((link) => isPathMatch(link.href, pathname))
    );

  return (
    <nav aria-label="Settings" className="flex flex-col gap-y-1 px-1">
      {ATLAS_SETTINGS_PANELS.map((panel) => {
        const Icon = panel.icon;
        const active =
          pathname === panel.href ||
          (pathname === "/settings/atlas" && panel.id === "models");
        return (
          <Link
            key={panel.id}
            to={panel.href}
            aria-current={active ? "page" : undefined}
            className={`atlas-nav-item ${active ? "is-active" : ""}`}
          >
            <Icon size={16} weight={active ? "fill" : "regular"} />
            <span className="truncate">{panel.label}</span>
          </Link>
        );
      })}
      <Link
        to={ADVANCED_HREF}
        aria-current={inAdvanced ? "page" : undefined}
        className={`atlas-nav-item atlas-set-quiet mt-3 ${inAdvanced ? "is-active" : ""}`}
        data-testid="atlas-advanced-link"
      >
        <SlidersHorizontal size={16} />
        <span className="truncate">Advanced</span>
      </Link>
    </nav>
  );
}
