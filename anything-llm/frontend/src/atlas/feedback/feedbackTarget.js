/** Describes the part of the screen that was clicked, for the person and the report. */
import { isGeneralChat, shownWorkspaceName } from "../chatScope.mjs";

export function isOwnFeedbackUi(el) {
  return Boolean(el?.closest?.("[data-atlas-feedback-ui='true']"));
}

function buildCompactSelector(el) {
  if (!el || el.nodeType !== 1) return "unknown";
  const parts = [];
  let cur = el;
  let depth = 0;
  while (cur && cur.nodeType === 1 && depth < 4) {
    const tag = cur.tagName.toLowerCase();
    if (cur.id) {
      parts.unshift(`${tag}#${cur.id}`);
      break;
    }
    const testId = cur.getAttribute?.("data-testid");
    if (testId) {
      parts.unshift(`${tag}[data-testid="${testId}"]`);
      break;
    }
    const cls =
      typeof cur.className === "string"
        ? cur.className
            .trim()
            .split(/\s+/)
            .filter(
              (c) =>
                c &&
                !c.startsWith("hover:") &&
                !c.startsWith("focus:") &&
                c.length < 36
            )
            .slice(0, 2)
        : [];
    parts.unshift(cls.length ? `${tag}.${cls.join(".")}` : tag);
    cur = cur.parentElement;
    depth += 1;
  }
  return parts.join(" > ");
}

function extractSafeSnippet(el) {
  if (!el) return "";
  const tag = (el.tagName || "").toLowerCase();
  if (tag === "input" || tag === "textarea") {
    const placeholder =
      el.getAttribute("placeholder") || el.getAttribute("aria-label") || "";
    return placeholder
      ? `[input: ${placeholder.slice(0, 60)}]`
      : "[input field]";
  }
  const aria =
    el.getAttribute?.("aria-label") || el.getAttribute?.("title") || "";
  if (aria) return aria.trim().slice(0, 80);
  const text = String(el.innerText || el.textContent || "")
    .replace(/\s+/g, " ")
    .trim();
  return text.slice(0, 80);
}

function detectWorkspaceSlug(pathname) {
  const m = String(pathname || "").match(/^\/workspace\/([^/]+)/);
  return m ? decodeURIComponent(m[1]) : "(none)";
}

/**
 * The first rule that holds the clicked part names its place in plain words
 * and the source file to open first.
 */
const SURFACE_RULES = [
  {
    selector: '[data-testid="atlas-analyst-drawer"]',
    region: "Find patterns",
    file: "frontend/src/atlas/AtlasAnalystDrawer.jsx",
  },
  {
    selector: '[data-testid="atlas-artifact-pane"]',
    region: "Side panel with a document",
    file: "frontend/src/atlas/AtlasArtifactPane.jsx",
  },
  {
    selector:
      '[data-testid="atlas-voice-strip"], [data-testid="atlas-voice-menu"], [data-testid="atlas-voice-btn"]',
    region: "Voice in the message box",
    file: "frontend/src/atlas/AtlasVoiceOverlay.jsx",
  },
  {
    selector: '[data-testid="atlas-command-palette"]',
    region: "Search window",
    file: "frontend/src/atlas/AtlasCommandPalette.jsx",
  },
  {
    selector: ".av-drawer-panel, .av-drawer-backdrop",
    region: "Source page",
    file: "frontend/src/atlas/visuals/AtlasPdfDrawer.jsx",
  },
  {
    selector: ".av-shelf-root",
    region: "Shelf",
    file: "frontend/src/atlas/visuals/AtlasVisualShelf.jsx",
  },
  {
    selector: ".atlas-vis",
    region: "Map",
    file: "frontend/src/atlas/visuals/AtlasMindmap3D.jsx",
  },
  {
    selector: ".atlas-scope-banner",
    region: "Bar at the top",
    file: "frontend/src/atlas/ScopeBanner.jsx",
  },
  {
    selector: ".atlas-chat-bar",
    region: "Buttons at the message box",
    file: "frontend/src/atlas/AtlasChatBar.jsx",
  },
  {
    selector: "#prompt-input-wrapper",
    region: "Message box",
    file: "frontend/src/components/WorkspaceChat/ChatContainer/PromptInput/index.jsx",
  },
  {
    selector: "#chat-history, .atlas-chat-msg",
    region: "Messages",
    file: "frontend/src/components/WorkspaceChat/ChatContainer/ChatHistory/HistoricalMessage/index.jsx",
  },
  {
    selector:
      '[data-testid="atlas-active-model-card"], [data-testid="atlas-model-wizard-card"]',
    region: "Choice of model",
    file: "frontend/src/atlas/AtlasModelWizardCard.jsx",
  },
  {
    selector:
      '[data-testid="atlas-watched-inbox-card"], [data-testid="atlas-cloud-relay-card"]',
    region: "Connections",
    file: "frontend/src/atlas/AtlasInboxCard.jsx",
  },
  {
    selector: ".atlas-settings-surface",
    region: "Settings page",
    file: "frontend/src/atlas/AtlasSettingsPanel.jsx",
  },
  {
    selector: '[data-testid="atlas-sidebar-footer"]',
    region: "Buttons at the bottom of the sidebar",
    file: "frontend/src/components/Footer/index.jsx",
  },
  {
    selector: '[data-testid="atlas-new-general-chat"]',
    region: "Top of the sidebar",
    file: "frontend/src/components/Sidebar/SearchBox/index.jsx",
  },
  {
    selector: ".atlas-logo-root",
    region: "Atlas logo",
    file: "frontend/src/atlas/AtlasLogo.jsx",
  },
  {
    selector: ".atlas-sidebar.is-settings",
    region: "Settings menu",
    file: "frontend/src/components/SettingsSidebar/index.jsx",
  },
  {
    selector: ".atlas-sidebar, .atlas-mobile-drawer",
    region: "Sidebar",
    file: "frontend/src/components/Sidebar/index.jsx",
  },
];

function extractReactComponentHint(el) {
  try {
    const fiberKey = Object.keys(el || {}).find(
      (k) =>
        k.startsWith("__reactFiber$") ||
        k.startsWith("__reactInternalInstance$")
    );
    if (!fiberKey) return "";
    let fiber = el[fiberKey];
    const names = [];
    let steps = 0;
    while (fiber && steps < 28 && names.length < 4) {
      const t = fiber.type;
      const rawName =
        (typeof t === "function" && (t.displayName || t.name)) ||
        (t &&
          typeof t === "object" &&
          (t.displayName || t.render?.name || t.type?.name)) ||
        "";
      if (
        rawName &&
        rawName.length > 2 &&
        /^[A-Z]/.test(rawName) &&
        ![
          "Provider",
          "Consumer",
          "Fragment",
          "Suspense",
          "Route",
          "Routes",
          "Link",
        ].includes(rawName) &&
        !names.includes(rawName)
      ) {
        names.push(rawName);
      }
      fiber = fiber.return;
      steps += 1;
    }
    return names.join(" < ");
  } catch {
    return "";
  }
}

function findNearestHeading(el) {
  let cur = el;
  for (let i = 0; i < 6 && cur && cur !== document.body; i += 1) {
    const heading = cur.querySelector?.("h1, h2, h3, [role='heading']");
    if (heading) {
      const txt = String(heading.innerText || heading.textContent || "")
        .replace(/\s+/g, " ")
        .trim();
      if (txt) return txt.slice(0, 72);
    }
    cur = cur.parentElement;
  }
  return "";
}

const WORKSPACE_VIEWS = {
  shelf: "Shelf",
  graph3d: "Map",
  meetings: "Meetings",
};

/** @param {Object<string, string>} names - the shown name of each workspace, by its address */
export function describeScreen(route, workspaceView, names = {}) {
  if (route === "/") return "Home";
  const workspace = route.match(/^\/workspace\/([^/]+)/);
  if (workspace) {
    const slug = decodeURIComponent(workspace[1]);
    if (isGeneralChat({ slug })) return shownWorkspaceName({ slug });
    const view = WORKSPACE_VIEWS[workspaceView] ?? "Chat";
    return `Workspace "${names[slug] ?? slug}" → ${view}`;
  }
  const settings = route.match(/^\/settings\/?(?:atlas\/?)?(.*)/);
  if (settings) return `Settings → ${settings[1] || "models"}`;
  return route;
}

/** Everything a comment says about the clicked part. */
export function describeTarget(
  el,
  { appearance, density, workspaceView = "chat", names }
) {
  const route = window.location.pathname || "/";
  const rect = el.getBoundingClientRect();
  const rule = SURFACE_RULES.find(({ selector }) => el.closest?.(selector));
  return {
    screen: describeScreen(route, workspaceView, names),
    region: rule?.region || "Main part of the screen",
    likelyFile:
      rule?.file ||
      (route.startsWith("/settings")
        ? "frontend/src/atlas/AtlasSettingsPanel.jsx"
        : "frontend/src/components/WorkspaceChat/ChatContainer/index.jsx"),
    testId: el.closest?.("[data-testid]")?.getAttribute("data-testid") || "",
    nearestHeading: findNearestHeading(el),
    componentHint: extractReactComponentHint(el),
    selector: buildCompactSelector(el),
    tag: (el.tagName || "").toLowerCase(),
    role: el.getAttribute?.("role") || "",
    snippet: extractSafeSnippet(el),
    route,
    workspace: detectWorkspaceSlug(route),
    workspaceView: workspaceView || "chat",
    appearance: appearance || "observatory",
    colorMode: document.documentElement.getAttribute("data-theme") || "dark",
    density: density || "compact",
    viewport: `${window.innerWidth}x${window.innerHeight}`,
    bounds: `${Math.round(rect.left)},${Math.round(rect.top)} (${Math.round(rect.width)}x${Math.round(rect.height)})`,
    capturedAt: new Date().toISOString(),
  };
}

/** Keeps Tab inside the open dialog. */
export function keepTabInside(e, dialog) {
  if (!dialog) return;
  const stops = [
    ...dialog.querySelectorAll(
      'button:not(:disabled), select, textarea, summary, [tabindex="0"]'
    ),
  ].filter((el) => el.matches("summary") || !el.closest("details:not([open])"));
  if (!stops.length) return;
  const first = stops[0];
  const last = stops[stops.length - 1];
  const current = document.activeElement;
  const outside = !dialog.contains(current) || current === dialog;
  if (e.shiftKey && (outside || current === first)) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (outside || current === last)) {
    e.preventDefault();
    first.focus();
  }
}
