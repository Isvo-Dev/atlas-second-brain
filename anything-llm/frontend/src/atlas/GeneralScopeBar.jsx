import React, { useRef, useState } from "react";
import {
  CaretDown,
  ChatCircleText,
  Check,
  CubeTransparent,
  GlobeHemisphereWest,
  Stack,
} from "@phosphor-icons/react";
import { BannerMenu } from "./AddSourceMenu";
import { needsYes, onlineWarning, toggled } from "./generalScope.mjs";
import { watchBar } from "./barEdge.mjs";
import "./banner.css";

const MENU_NOTE =
  "Your workspaces never see this chat or each other. Tasks with @agent do not read them.";

/**
 * The bar above a normal chat: which workspaces it reads, the menu to change
 * it, and the Map of all workspaces.
 * @param {boolean} props.mapOpen
 * @param {Function} [props.onToggleMap] - left out where there is no Map to open
 */
export default function GeneralScopeBar({
  scope,
  mapOpen = false,
  onToggleMap,
}) {
  const buttonRef = useRef(null);
  const [open, setOpen] = useState(false);
  if (!scope.enabled) return null;

  const { info, choice, choose, state, label } = scope;
  const workspaces = info?.workspaces ?? [];
  const isAll = choice.workspaces === "all";
  const isNone = !isAll && choice.workspaces.length === 0;
  const canChoose = workspaces.length > 0;

  function item({ key, title, text, role, checked, onClick, testId }) {
    return (
      <button
        key={key}
        type="button"
        role={role}
        aria-checked={checked}
        tabIndex={-1}
        className="atlas-menu-item"
        onClick={onClick}
        data-testid={testId}
      >
        <Check size={14} style={{ visibility: checked ? "" : "hidden" }} />
        <span>
          <strong dir="auto">{title}</strong>
          {text && <small>{text}</small>}
        </span>
      </button>
    );
  }

  return (
    <>
      <div
        ref={watchBar}
        className="atlas-scope-banner"
        data-testid="atlas-general-scope"
      >
        <div className="atlas-scope-left">
          <button
            ref={buttonRef}
            type="button"
            disabled={!canChoose}
            onClick={() => setOpen(!open)}
            aria-haspopup="menu"
            aria-expanded={open}
            aria-label={`This chat reads: ${label}`}
            className={`atlas-scope-lock-badge atlas-scope-mode-btn ${state.kind === "ask" ? "is-warning" : ""}`}
            data-testid="atlas-general-scope-button"
            data-scope={state.kind}
          >
            <Stack size={13} weight="bold" />
            <span dir="auto">{label}</span>
            {canChoose && <CaretDown size={12} />}
          </button>
          {open && (
            <BannerMenu
              label="What this chat reads"
              heading="What this chat reads"
              note={MENU_NOTE}
              buttonRef={buttonRef}
              onClose={() => setOpen(false)}
              data-testid="atlas-general-scope-menu"
            >
              {item({
                title: "All workspaces",
                text: "Searches the sources of every workspace together.",
                role: "menuitemradio",
                checked: isAll,
                onClick: () => choose({ ...choice, workspaces: "all" }),
                testId: "atlas-general-scope-all",
              })}
              {item({
                title: "No workspaces",
                text: "General knowledge only.",
                role: "menuitemradio",
                checked: isNone,
                onClick: () => choose({ ...choice, workspaces: [] }),
                testId: "atlas-general-scope-none",
              })}
              {workspaces.map(({ slug, name }) =>
                item({
                  key: slug,
                  title: name,
                  role: "menuitemcheckbox",
                  checked: !isAll && choice.workspaces.includes(slug),
                  // The menu stays open, so that more than one can be picked.
                  onClick: (e) => {
                    e.stopPropagation();
                    choose(toggled(choice, slug));
                  },
                  testId: `atlas-general-scope-${slug}`,
                })
              )}
            </BannerMenu>
          )}
        </div>
        {onToggleMap && (
          <div className="atlas-scope-actions">
            <button
              type="button"
              className="atlas-btn atlas-btn-quiet"
              onClick={onToggleMap}
              title={
                mapOpen
                  ? "Back to this chat"
                  : "See the sources of all workspaces and how they connect"
              }
              data-testid="atlas-general-map"
            >
              {mapOpen ? (
                <ChatCircleText size={16} aria-hidden="true" />
              ) : (
                <CubeTransparent size={16} aria-hidden="true" />
              )}
              {mapOpen ? "Back to chat" : "Map of all workspaces"}
            </button>
          </div>
        )}
      </div>
      {needsYes(info, choice) && !mapOpen && (
        <div
          className="atlas-notice atlas-banner-notice"
          role="status"
          data-testid="atlas-general-scope-online"
        >
          <GlobeHemisphereWest size={16} aria-hidden="true" />
          <div>{onlineWarning(info.model)}</div>
          {info.model.provider && (
            <button
              type="button"
              className="atlas-btn"
              onClick={() => choose({ ...choice, online: info.model.provider })}
              data-testid="atlas-general-scope-yes"
            >
              {state.kind === "ask"
                ? "Use my workspaces and pictures in this chat"
                : "Use my pictures in this chat"}
            </button>
          )}
        </div>
      )}
    </>
  );
}
