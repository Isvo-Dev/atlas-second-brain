import React, { useEffect, useState } from "react";
import { SidebarSimple } from "@phosphor-icons/react";
import { Link, useLocation } from "react-router-dom";
import paths from "@/utils/paths";
import { Tooltip } from "react-tooltip";
import AtlasLogo from "@/atlas/AtlasLogo";
import { ADD_SOURCE_EVENT } from "@/atlas/events";
import {
  isNarrow,
  openFromStored,
  sidebarOpen,
  valueToStore,
} from "@/atlas/sidebarWidth.mjs";
const SIDEBAR_TOGGLE_STORAGE_KEY = "anythingllm_sidebar_toggle";
export const SIDEBAR_TOGGLE_EVENT = "sidebar-toggle";

// What can be open on top of the drawer. Escape closes these first.
const LAYERS_ABOVE_DRAWER =
  '[role="dialog"], .atlas-menu, .fixed.z-99:not(.atlas-mobile-drawer)';

/**
 * The sidebar as a drawer over the content, for windows with no room beside it.
 * It starts closed and closes on Escape, on every navigation and for "Add
 * source".
 * @param {(update: (open: boolean) => boolean) => void} [toggleWide] - What the
 * keyboard shortcut toggles in a wide window.
 * @param {boolean} [always] - A drawer at every width, as on a phone.
 */
export function useNarrowDrawer(toggleWide, always = false) {
  const { key: locationKey } = useLocation();
  const [narrowWindow, setNarrowWindow] = useState(() =>
    isNarrow(window.innerWidth)
  );
  const [narrowOpen, setNarrowOpen] = useState(false);
  const narrow = always || narrowWindow;

  useEffect(() => {
    const onResize = () => setNarrowWindow(isNarrow(window.innerWidth));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => setNarrowOpen(false), [locationKey, narrow]);

  // "Add source" opens in the banner, which the drawer would cover.
  useEffect(() => {
    const close = () => setNarrowOpen(false);
    window.addEventListener(ADD_SOURCE_EVENT, close);
    return () => window.removeEventListener(ADD_SOURCE_EVENT, close);
  }, []);

  useEffect(() => {
    function toggleSidebar(e) {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.shiftKey &&
        e.key.toLowerCase() === "s"
      ) {
        if (narrow) setNarrowOpen((prev) => !prev);
        else toggleWide?.((prev) => !prev);
      }
    }
    window.addEventListener("keydown", toggleSidebar);
    return () => window.removeEventListener("keydown", toggleSidebar);
  }, [narrow, toggleWide]);

  useEffect(() => {
    if (!narrowOpen) return;
    function closeOnEscape(e) {
      if (e.key !== "Escape") return;
      if (document.querySelector(LAYERS_ABOVE_DRAWER)) return;
      e.stopPropagation();
      setNarrowOpen(false);
      document.querySelector(".atlas-sidebar-toggle")?.focus();
    }
    window.addEventListener("keydown", closeOnEscape, true);
    return () => window.removeEventListener("keydown", closeOnEscape, true);
  }, [narrowOpen]);

  return { narrow, narrowOpen, setNarrowOpen };
}

/**
 * The one owner of open or closed. A wide window follows and stores the choice
 * in localStorage; a narrow one has its own state that is never stored.
 */
export function useSidebarToggle() {
  const [wideOpen, setWideOpen] = useState(() =>
    openFromStored(window.localStorage.getItem(SIDEBAR_TOGGLE_STORAGE_KEY))
  );
  const { narrow, narrowOpen, setNarrowOpen } = useNarrowDrawer(setWideOpen);
  const [canToggleWide, setCanToggleWide] = useState(true);
  const showSidebar = sidebarOpen({ narrow, wideOpen, narrowOpen });

  useEffect(() => {
    function checkPath() {
      const currentPath = window.location.pathname;
      const isVisible =
        currentPath === paths.home() ||
        /^\/workspace\/[^\/]+$/.test(currentPath) ||
        /^\/workspace\/[^\/]+\/t\/[^\/]+$/.test(currentPath);
      setCanToggleWide(isVisible);
    }
    checkPath();
  }, [window.location.pathname]);

  useEffect(() => {
    const value = valueToStore({ narrow, wideOpen });
    if (value) window.localStorage.setItem(SIDEBAR_TOGGLE_STORAGE_KEY, value);
    window.dispatchEvent(
      new CustomEvent(SIDEBAR_TOGGLE_EVENT, {
        detail: { open: showSidebar },
      })
    );
  }, [narrow, wideOpen, showSidebar]);

  return {
    narrow,
    showSidebar,
    setShowSidebar: narrow ? setNarrowOpen : setWideOpen,
    canToggleSidebar: narrow || canToggleWide,
  };
}

export function ToggleSidebarButton({
  showSidebar,
  setShowSidebar,
  narrow = false,
}) {
  const isMac = navigator.userAgent.includes("Mac");
  const shortcut = isMac ? "⌘ + Shift + S" : "Ctrl + Shift + S";
  const position = showSidebar
    ? "top-[18px] left-[248px]"
    : "top-[20px] left-[30px]";

  return (
    <>
      <button
        type="button"
        className={`atlas-sidebar-toggle border-none bg-transparent outline-none ring-0 ${narrow ? "" : `hidden md:block absolute transition-all duration-500 z-10 ${position}`}`}
        onClick={() => setShowSidebar((prev) => !prev)}
        data-tooltip-id="sidebar-toggle"
        data-tooltip-content={
          showSidebar
            ? `Hide Sidebar (${shortcut})`
            : `Show Sidebar (${shortcut})`
        }
        aria-label={
          showSidebar
            ? `Hide Sidebar (${shortcut})`
            : `Show Sidebar (${shortcut})`
        }
      >
        <SidebarSimple
          className="text-theme-text-secondary hover:text-theme-text-primary"
          size={24}
        />
      </button>
      <Tooltip
        id="sidebar-toggle"
        place="top"
        delayShow={300}
        className="tooltip !text-xs z-99"
      />
    </>
  );
}

/** The bar above the content in a narrow window, and the layer beside the drawer. */
export function NarrowBar({ showSidebar, setShowSidebar }) {
  return (
    <>
      <div className="atlas-sidebar-bar">
        <ToggleSidebarButton
          narrow
          showSidebar={showSidebar}
          setShowSidebar={setShowSidebar}
        />
        <Link to={paths.home()} aria-label="Home">
          <AtlasLogo />
        </Link>
      </div>
      {showSidebar && (
        <div
          className="atlas-sidebar-backdrop"
          onClick={() => setShowSidebar(false)}
        />
      )}
    </>
  );
}
