import { reelTitle, selectMapLinks } from "./reelTopics.mjs";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import fromKapsule from "react-kapsule";
import ForceGraph3DKapsule from "3d-force-graph";
import { useAtlas } from "../AtlasContext";
import { DiscoveryBar, useDiscovery } from "./MapDiscovery";
import { mapStyle } from "./mapBackdrop";
import MapSky from "./MapSky";
import { createLink, positionLink } from "./mapLinks";
import {
  lineAt,
  mapGroups,
  pairsFor,
  pointOnLine,
  progressText,
  removedText,
  typeLabel,
} from "./mapReasons.mjs";
import {
  LinkCard,
  LinkMaker,
  LinksList,
  ModeSwitch,
  useReasons,
} from "./LinkPanels";
import "./mapReasons.css";
import { createArtifact, createTypeDot } from "./mapArtifacts";
import { subscribePdfThumbnail } from "./pdfWorker";
import * as THREE from "three";
import "./visuals.css";
import "./library.css";
import { requestAddSource } from "@/atlas/events";
import { VisualErrorBoundary } from "./VisualErrorBoundary";
import Workspace from "@/models/workspace";
import {
  GENERAL_CHAT_SLUG,
  shownWorkspaceName,
  splitWorkspaces,
} from "../chatScope.mjs";
import { useWorkspaceName } from "./AtlasPdfDrawer";
import {
  addedDate,
  countText,
  fitView,
  freeArea,
  lengthText,
  sourceType,
} from "./libraryView.mjs";
import {
  atlasFetchHeaders,
  buildOriginalUrl,
  localPoster,
  buildGraphUrl,
  classifyFileKind,
  cleanPreviewSnippet,
  detectWebGLSupport,
  prefersReducedMotion,
  prettyTitle,
  truncateLabel,
} from "./utils";

// Equivalent to react-force-graph-3d's exact kapsule binding, omitting the
// legacy CommonJS prop-types shim that collides with Vite's process.env define.
const ForceGraph3D = fromKapsule(ForceGraph3DKapsule, {
  methodNames: [
    "emitParticle",
    "d3Force",
    "d3ReheatSimulation",
    "stopAnimation",
    "pauseAnimation",
    "resumeAnimation",
    "cameraPosition",
    "zoomToFit",
    "getGraphBbox",
    "screen2GraphCoords",
    "graph2ScreenCoords",
    "postProcessingComposer",
    "lights",
    "scene",
    "camera",
    "renderer",
    "controls",
    "refresh",
  ],
  initPropNames: ["controlType", "rendererConfig", "extraRenderers"],
});

const TYPE_COLORS = {
  pdf: "#5E6AD2",
  note: "#10B981",
  video: "#F59E0B",
  article: "#2DD4BF",
  podcast: "#E879F9",
  meeting: "#FB7185",
  repo: "#06B6D4",
  other: "#38BDF8",
};

const stellarColors = {
  ...TYPE_COLORS,
  pdf: "#83b1ff",
  note: "#ffeac7",
  video: "#ffae79",
};
const draftingColors = {
  ...TYPE_COLORS,
  pdf: "#25679e",
  video: "#bc501d",
  note: "#047364",
  article: "#0b7f95",
  podcast: "#96319f",
  meeting: "#b3243f",
};

// Bounded procedural Three.js texture caches (100% offline, tiny VRAM footprint)
let starDotTextureCache = null;

function applySRGB(texture) {
  if (THREE.SRGBColorSpace) {
    texture.colorSpace = THREE.SRGBColorSpace;
  }
  return texture;
}

function getStarDotTexture() {
  if (starDotTextureCache) return starDotTextureCache;
  const size = 32;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const c = size / 2;
    const grad = ctx.createRadialGradient(c, c, 0, c, c, c);
    grad.addColorStop(0, "rgba(255, 255, 255, 1)");
    grad.addColorStop(0.45, "rgba(216, 224, 255, 0.55)");
    grad.addColorStop(1, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  starDotTextureCache = applySRGB(new THREE.CanvasTexture(canvas));
  return starDotTextureCache;
}

// Deterministic PRNG for subtle procedural coordinate dust (no random flicker)
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildAtmosphericBackdrop() {
  const container = new THREE.Group();
  container.name = "atlas-atmosphere";

  const count = 3400;
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const rand = mulberry32(0x41746c61);
  const palette = [
    new THREE.Color("#94A3B8"),
    new THREE.Color("#CBD5E1"),
    new THREE.Color("#818CF8"),
    new THREE.Color("#6EE7B7"),
  ];

  for (let i = 0; i < count; i += 1) {
    const radius = 230 + rand() * 340;
    const theta = rand() * Math.PI * 2;
    const phi = Math.acos(2 * rand() - 1);
    positions[i * 3] = radius * Math.sin(phi) * Math.cos(theta);
    positions[i * 3 + 1] = radius * Math.sin(phi) * Math.sin(theta);
    positions[i * 3 + 2] = radius * Math.cos(phi);

    const pick = palette[Math.floor(rand() * palette.length)];
    colors[i * 3] = pick.r;
    colors[i * 3 + 1] = pick.g;
    colors[i * 3 + 2] = pick.b;
  }

  const starsGeo = new THREE.BufferGeometry();
  starsGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  starsGeo.setAttribute("color", new THREE.BufferAttribute(colors, 3));

  const starsMat = new THREE.PointsMaterial({
    size: 3.2,
    map: getStarDotTexture(),
    vertexColors: true,
    transparent: true,
    opacity: 0.58,
    depthWrite: false,
    sizeAttenuation: true,
    blending: THREE.AdditiveBlending,
  });

  const stars = new THREE.Points(starsGeo, starsMat);
  container.add(stars);

  return {
    group: container,
    dispose: () => {
      starsGeo.dispose();
      starsMat.dispose();
    },
  };
}

function buildStudioLightsArray() {
  const ambient = new THREE.AmbientLight(0xdce6ff, 0.85);
  const key = new THREE.DirectionalLight(0xffffff, 1.4);
  key.position.set(130, 175, 145);

  const rim = new THREE.DirectionalLight(0x7c8aff, 0.8);
  rim.position.set(-150, -90, -130);

  const fill = new THREE.PointLight(0x10b981, 0.4, 480);
  fill.position.set(0, -140, 90);

  return [ambient, key, rim, fill];
}

function resolveNodeKind(node) {
  if ([node.group, node.type, node.docType].includes("repo")) return "repo";
  if (["article", "meeting"].includes(node.docType)) return node.docType;
  return classifyFileKind(
    node.originalFilename || node.filename || node.label || "",
    node.group || node.type || node.docType || ""
  );
}

function getEndpointId(endpoint) {
  if (endpoint && typeof endpoint === "object") return endpoint.id;
  return endpoint;
}

function normalizeGraphPayload(payload, fallbackWorkspace) {
  const rawNodes = Array.isArray(payload?.nodes) ? payload.nodes : [];
  const rawLinks = Array.isArray(payload?.links)
    ? payload.links
    : Array.isArray(payload?.edges)
      ? payload.edges
      : [];

  const validLinks = [];
  for (const link of rawLinks) {
    const s = getEndpointId(link.source);
    const t = getEndpointId(link.target);
    if (!s || !t || s === t) continue;
    validLinks.push({
      source: s,
      target: t,
      shared: Array.isArray(link.shared)
        ? link.shared.filter((term) => typeof term === "string").slice(0, 4)
        : [],
      weight: Number(link.weight ?? link.similarity ?? link.score ?? 0.5),
      kind:
        String(link.type || link.kind || "semantic").toLowerCase() ===
        "citation"
          ? "citation"
          : "semantic",
    });
  }

  const nodes = rawNodes.map((raw) => {
    const id = String(raw.id || raw.docId || raw.filename || "");
    // `kind` is the type people see, `group` the colour and shape on the Map.
    const kind = resolveNodeKind(raw);
    const group = TYPE_COLORS[kind] ? kind : "other";
    const pageCount = raw.pageCount ?? raw.page_count ?? raw.pages ?? null;
    const storedFilename =
      raw.filename || raw.stored_filename || raw.originalFilename || id;
    const displayFilename =
      raw.originalFilename || raw.original_filename || storedFilename;

    return {
      ...raw,
      id,
      label: prettyTitle(
        group === "video" ? reelTitle(raw) : raw.title || raw.label,
        displayFilename
      ),
      filename: storedFilename,
      originalFilename: displayFilename,
      kind,
      group,
      color: TYPE_COLORS[group] || TYPE_COLORS.other,
      degree: 0,
      pageCount: pageCount != null ? Number(pageCount) : null,
      excerpt: raw.excerpt || raw.snippet || "",
      // With all workspaces shown, a missing one stays empty: no guessing.
      workspace:
        raw.workspace ||
        raw.workspaceSlug ||
        (payload?.scope_isolated === false ? "" : fallbackWorkspace),
      parserUsed: raw.parserUsed || raw.parser_used || "",
      sha256: raw.sha256 || "",
    };
  });

  const filteredLinks = selectMapLinks(nodes, validLinks);
  const visibleDegree = new Map();
  for (const { source, target } of filteredLinks) {
    for (const id of [source, target])
      visibleDegree.set(id, (visibleDegree.get(id) || 0) + 1);
  }
  for (const node of nodes) node.degree = visibleDegree.get(node.id) || 0;

  return {
    workspace: payload?.workspace || fallbackWorkspace,
    scopeIsolated: payload?.scope_isolated !== false,
    nodes,
    links: filteredLinks,
  };
}

const NO_WEBGL =
  "This browser cannot draw the 3D map. You can open and ask about every source here.";

const escapeHtml = (text) =>
  String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

const nodeLength = (node) =>
  lengthText({ docType: node.kind, pageCount: node.pageCount });

// Shown when the user picks List, and when 3D is not possible (`reason`).
// `workspaceName` turns a slug into a name, and adds the Workspace column.
function GraphFallbackList({
  nodes,
  onOpenDocument,
  onAskDocument,
  reason,
  workspaceName,
  emptyText = "There are no sources to show.",
}) {
  return (
    <div className="atlas-vis av-map-list" data-testid="atlas-map-list">
      <h2 className="atlas-section-title">Sources</h2>
      {reason && (
        <div className="atlas-notice" role="status">
          {reason}
        </div>
      )}
      {nodes.length === 0 ? (
        <p className="atlas-help">{emptyText}</p>
      ) : (
        <div
          className={`av-source-table${workspaceName ? " av-source-table-ws" : ""}`}
        >
          <div className="av-source-head atlas-meta" aria-hidden="true">
            <span>Type</span>
            <span>Title</span>
            {workspaceName && <span>Workspace</span>}
            <span>Length</span>
            <span>Added</span>
          </div>
          <ul className="av-source-list" aria-label="Sources">
            {nodes.map((node) => {
              const type = sourceType(node.kind);
              return (
                <li key={node.id} className="av-source-row">
                  <span className={`av-badge ${type.cls}`}>{type.label}</span>
                  <span
                    className="av-source-row-title"
                    title={node.originalFilename}
                    dir="auto"
                  >
                    {node.label}
                  </span>
                  {workspaceName && (
                    <span className="atlas-meta" dir="auto">
                      {workspaceName(node.workspace)}
                    </span>
                  )}
                  <span className="atlas-meta">{nodeLength(node)}</span>
                  <span className="atlas-meta">
                    {addedDate(node.createdAt)}
                  </span>
                  <div className="av-source-actions">
                    {node.workspace && (
                      <button
                        type="button"
                        className="atlas-btn"
                        aria-label={`Open ${node.label}`}
                        data-testid="atlas-map-list-open"
                        onClick={() =>
                          onOpenDocument?.(
                            node.filename || node.originalFilename,
                            1,
                            node.workspace,
                            node.docId
                          )
                        }
                      >
                        Open
                      </button>
                    )}
                    {node.workspace && (
                      <button
                        type="button"
                        className="atlas-btn atlas-btn-quiet"
                        aria-label={`Ask about ${node.label}`}
                        data-testid="atlas-map-list-ask"
                        onClick={() => onAskDocument?.(node)}
                      >
                        Ask
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

// Only use scoped local media. Late image callbacks cannot repaint a retired node.
function loadNodeCover(node, artifact, wake) {
  const img = new Image();
  let stop;
  img.onload = () => {
    artifact.show(img);
    wake();
  };
  const poster = localPoster(node);
  const original = localPoster(
    node,
    node.originalUrl || buildOriginalUrl(node.workspace, node.filename) || null
  );
  if (poster) img.src = poster;
  else if (node.group === "pdf" && original) {
    const targetWidth = node.sun ? 768 : 384;
    stop = subscribePdfThumbnail({
      cacheKey: JSON.stringify([
        "atlas-map",
        targetWidth,
        node.workspace,
        node.id,
        node.sha256 || original,
      ]),
      url: original,
      httpHeaders: atlasFetchHeaders(),
      targetWidth,
      onResult: (url) => {
        if (url) img.src = url;
      },
    });
  }
  return () => {
    stop?.();
    img.onload = null;
    img.removeAttribute("src");
  };
}

// Include the near side of a deep cloud when fitting the orbit, so that a
// change of perspective does not put the camera inside the point set.
function fitCloud(fg, nodes) {
  const camera = fg.camera();
  const bounds = new THREE.Box3();
  for (const node of nodes) bounds.expandByPoint(node);
  const target = bounds.getCenter(new THREE.Vector3());
  const halfHeight = Math.tan((camera.fov * Math.PI) / 360);
  const halfWidth = halfHeight * camera.aspect;
  let distance = 1;
  for (const n of nodes) {
    const radius = Math.hypot(n.x - target.x, n.z - target.z);
    const vertical = Math.abs(n.y - target.y);
    distance = Math.max(
      distance,
      radius + (vertical + 16) / halfHeight,
      (radius + 13) * Math.hypot(1, 1 / halfWidth)
    );
  }
  if (!Number.isFinite(distance)) return;
  fg.cameraPosition(
    { x: target.x, y: target.y, z: target.z + distance },
    target,
    0
  );
}

// The control panel's place inside the Map, in pixels.
function panelBox(panel) {
  if (!panel) return null;
  const { offsetLeft: left, offsetTop: top } = panel;
  const { offsetWidth: width, offsetHeight: height } = panel;
  return { left, top, right: left + width, bottom: top + height };
}

// Native text stays at device resolution as the 3D camera zooms.
// Render only labels that survive screen-space collision checks.
function placeTitles(layer, entries, camera, { width, height }, focus, panel) {
  if (!layer) return;
  const candidates = [];
  const pos = new THREE.Vector3();
  const active = focus.selectedNodeId;
  const occupied = [];
  // No title goes under the control panel.
  if (panel)
    occupied.push({
      x: (panel.left + panel.right) / 2,
      y: (panel.top + panel.bottom) / 2,
      w: (panel.right - panel.left) / 2,
      h: (panel.bottom - panel.top) / 2,
    });
  for (const entry of entries.values()) {
    if (!entry.showLabel) continue;
    const { node } = entry;
    pos.copy(node).applyMatrix4(camera.matrixWorldInverse);
    const depth = -pos.z;
    if (!(depth > camera.near)) continue;
    pos.applyMatrix4(camera.projectionMatrix);
    if (Math.abs(pos.x) > 1 || Math.abs(pos.y) > 1 || pos.z > 1) continue;
    const scale = (height * camera.projectionMatrix.elements[5]) / (2 * depth);
    const primary = node.id === active;
    const offset = Math.min(height * 0.39, entry.holder.scale.x * scale * 1.25);
    const x = Math.round(((1 + pos.x) * width) / 2),
      cy = Math.round(((1 - pos.y) * height) / 2);
    if (primary) occupied.push({ x, y: cy, w: offset * 0.79, h: offset });
    const size = Math.round(
      Math.max(primary ? 14 : 12, Math.min(primary ? 19 : 16, 9 + scale * 1.25))
    );
    const text = truncateLabel(node.label, entry.emphasis ? 30 : 24);
    const type = typeLabel(node.kind);
    candidates.push({
      x,
      y: Math.round(cy - offset - size - 10),
      below: Math.round(cy + offset + size + 10),
      w: (text.length + type.length) * size * 0.32 + 23,
      h: size + 5,
      size,
      text,
      type,
      entry,
      rank: primary
        ? 4
        : entry.emphasis
          ? 3
          : focus.connectedNeighbors.has(node.id)
            ? 2
            : 1,
      depth,
    });
  }
  candidates.sort((a, b) => b.rank - a.rank || a.depth - b.depth);
  let count = 0;
  for (const item of candidates) {
    const { x, w, h, entry, size, text, type } = item;
    if (x < w || x > width - w) continue;
    const y = [item.y, item.below].find(
      (py) =>
        py >= h &&
        py <= height - h &&
        !occupied.some(
          (b) => Math.abs(b.x - x) < w + b.w && Math.abs(b.y - py) < h + b.h
        )
    );
    if (y === undefined) continue;
    occupied.push({ x, y, w, h });
    let el = layer.children[count++];
    if (!el) {
      el = document.createElement("span");
      el.className = "av-map-title";
      el.append(document.createElement("b"), document.createElement("span"));
      layer.appendChild(el);
    }
    const [typeEl, textEl] = el.children;
    if (typeEl.textContent !== type) typeEl.textContent = type;
    if (textEl.textContent !== text) textEl.textContent = text;
    el.style.fontSize = size + "px";
    el.style.setProperty("--dot", entry.colorHex);
    el.dataset.primary = String(entry.emphasis);
    el.style.transform =
      "translate(" + x + "px," + y + "px) translate(-50%,-50%)";
  }
  while (layer.childElementCount > count) layer.lastElementChild.remove();
  return occupied;
}

// Items without a link stay near the others, and all lie nearly in one plane, so
// that lines and names cover each other less.
function gatherItems() {
  let nodes = [];
  const force = (alpha) => {
    for (const node of nodes) {
      node.vx -= node.x * 0.05 * alpha;
      node.vy -= node.y * 0.085 * alpha;
      node.vz -= node.z * 0.6 * alpha;
    }
  };
  force.initialize = (all) => {
    nodes = all;
  };
  return force;
}

const MOST_REASONS = 24;

// The name on a line: what connects the two items. A click opens the passages.
function placeReasons(layer, links, project, size, focus, finish, occupied) {
  if (!layer) return;
  const active = focus.selectedNodeId || focus.hoveredNodeId;
  const candidates = [];
  for (const link of links) {
    if (!link.label) continue;
    const chosen = link.id === focus.selectedPairId;
    const near =
      active &&
      [link.source?.id ?? link.source, link.target?.id ?? link.target].includes(
        active
      );
    if ((active || focus.selectedPairId) && !near && !chosen) continue;
    const p = project(link.source);
    const q = project(link.target);
    if (!p || !q || Math.hypot(p.x - q.x, p.y - q.y) < 70) continue;
    candidates.push({
      link,
      chosen,
      rank: chosen ? 2 : link.weight,
      ...pointOnLine(link, p, q, 0.5, finish),
    });
  }
  candidates.sort((a, b) => b.rank - a.rank);
  let count = 0;
  for (const { link, chosen, x, y } of candidates) {
    if (count === MOST_REASONS) break;
    const text = truncateLabel(link.label, chosen ? 44 : 28);
    const w = text.length * 3.5 + 11;
    const h = 13;
    if (x < w || x > size.width - w || y < h || y > size.height - h) continue;
    if (
      !chosen &&
      occupied.some(
        (b) => Math.abs(b.x - x) < w + b.w && Math.abs(b.y - y) < h + b.h
      )
    )
      continue;
    occupied.push({ x, y, w, h });
    let el = layer.children[count++];
    if (!el) {
      el = document.createElement("button");
      el.type = "button";
      // The list of links is the way for the keyboard.
      el.tabIndex = -1;
      el.className = "av-map-reason";
      layer.appendChild(el);
    }
    if (el.textContent !== text) el.textContent = text;
    el.dataset.pair = link.id;
    el.dataset.chosen = String(chosen);
    el.dataset.own = String(Boolean(link.own));
    el.style.transform = `translate(${Math.round(x)}px,${Math.round(y)}px) translate(-50%,-50%)`;
  }
  while (layer.childElementCount > count) layer.lastElementChild.remove();
}

export function AtlasMindmap3D({
  startOrbit = false,
  discovery = false,
  workspaceSlug,
  onOpenDocument,
  onAskDocument,
}) {
  const {
    appearance: look = "observatory",
    docsMetaBySlug,
    pdfDrawer,
  } = useAtlas();
  const appearance = mapStyle(look);
  const docsStamp = docsMetaBySlug?.[workspaceSlug]?.updatedAt;
  const docsCount = docsMetaBySlug?.[workspaceSlug]?.documents?.length;
  const [lightMode, setLightMode] = useState(
    () => document.documentElement.dataset.theme === "light"
  );
  useEffect(() => {
    const observer = new MutationObserver(() =>
      setLightMode(document.documentElement.dataset.theme === "light")
    );
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => observer.disconnect();
  }, []);
  const finish = appearance === "drafting" && lightMode ? "vellum" : appearance;
  const typeColors =
    appearance === "deep"
      ? stellarColors
      : finish === "vellum"
        ? draftingColors
        : TYPE_COLORS;
  const containerRef = useRef(null);
  const hudRef = useRef(null);
  const fgRef = useRef(null);
  const idleTimerRef = useRef(null);
  const hasFittedRef = useRef(false);
  const nodeVisualsRef = useRef(new Map());
  const sceneDecorRef = useRef({ scene: null, dispose: null });
  const spotlightStateRef = useRef({
    selectedNodeId: null,
    hoveredNodeId: null,
    hasSearch: false,
    searchMatchIds: new Set(),
    connectedNeighbors: new Set(),
    landmarkIds: new Set(),
  });

  const [dimensions, setDimensions] = useState({ width: 720, height: 520 });
  const [threshold, setThreshold] = useState(0.35);
  const [debouncedThreshold, setDebouncedThreshold] = useState(0.35);
  // A workspace shows only itself. The server refuses "all" outside the general chat.
  const scopeMode = workspaceSlug === GENERAL_CHAT_SLUG ? "all" : "workspace";
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [searchActiveIndex, setSearchActiveIndex] = useState(0);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreSummaryRef = useRef(null);
  const [viewMode, setViewMode] = useState("3d"); // "3d" | "list"

  // MacBook Air Eco Mode: auto-freeze after cooldownTicks={100}
  const [ecoMode, setEcoMode] = useState(true);
  const [ecoIdle, setEcoIdle] = useState(false);
  const [autoOrbit, setAutoOrbit] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(() =>
    prefersReducedMotion()
  );

  const [sourceGraph, setRawGraphData] = useState({
    workspace: workspaceSlug || "",
    scopeIsolated: true,
    nodes: [],
    links: [],
  });
  const view = useDiscovery(sourceGraph, discovery);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refreshTick, setRefreshTick] = useState(0);

  // Links that say why, for one workspace. The general chat keeps the lines by similar text.
  const canSayWhy = !discovery && scopeMode === "workspace";
  const [linkMode, setLinkMode] = useState("entity");
  const [onlyName, setOnlyName] = useState(null);
  // The style sheet closes the panel only on a phone, where it covers most of the Map.
  const [controlsOpen, setControlsOpen] = useState(false);
  const [linkPanel, setLinkPanel] = useState(null); // "list" | "make" | null
  const [selectedPairId, setSelectedPairId] = useState(null);
  const [removed, setRemoved] = useState(null);
  const saysWhy = canSayWhy && linkMode !== "similar";
  const reasons = useReasons(workspaceSlug, canSayWhy, refreshTick);
  const { pairs, total: allPairs } = useMemo(
    () =>
      saysWhy
        ? pairsFor(reasons.links, sourceGraph.nodes, linkMode, onlyName?.key)
        : { pairs: [], total: 0 },
    [saysWhy, reasons.links, sourceGraph.nodes, linkMode, onlyName]
  );
  const rawGraphData = useMemo(() => {
    if (!saysWhy) return view.graph;
    const degree = new Map();
    for (const { source, target } of pairs)
      for (const id of [source, target])
        degree.set(id, (degree.get(id) || 0) + 1);
    // The nodes stay the same objects, so each keeps its place.
    for (const node of view.graph.nodes) node.degree = degree.get(node.id) || 0;
    return {
      ...view.graph,
      // With one name chosen, only the items that hold it are left.
      nodes: onlyName
        ? view.graph.nodes.filter((node) => node.degree)
        : view.graph.nodes,
      links: pairs.map((pair) => ({ ...pair })),
    };
  }, [saysWhy, view.graph, pairs, onlyName]);
  const reasonLayer = useRef(null);
  const labelLayer = useRef(null);
  const [selectedNodeId, setSelectedNodeId] = useState(null);
  const [hoveredNodeId, setHoveredNodeId] = useState(null);

  const webglSupported = useMemo(() => detectWebGLSupport(), []);
  const listView = viewMode === "list" || !webglSupported;
  const hasSources = !error && sourceGraph.nodes.length > 0;
  const mapIsEmpty = !loading && !error && sourceGraph.nodes.length === 0;
  const mapIsEmptyRef = useRef(mapIsEmpty);
  useEffect(() => {
    mapIsEmptyRef.current = mapIsEmpty;
  }, [mapIsEmpty]);

  // A source was added or removed while the Map was open: load it again.
  const seenDocsRef = useRef({});
  useEffect(() => {
    if (!docsStamp) return;
    const seen = seenDocsRef.current;
    const changed = seen.slug === workspaceSlug && seen.count !== docsCount;
    seenDocsRef.current = { slug: workspaceSlug, count: docsCount };
    if (changed || mapIsEmptyRef.current) setRefreshTick((n) => n + 1);
  }, [workspaceSlug, docsStamp, docsCount]);

  // Track prefers-reduced-motion dynamically
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return undefined;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => {
      setReducedMotion(mq.matches);
      if (mq.matches) setAutoOrbit(false);
    };
    onChange();
    if (mq.addEventListener) {
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    }
    mq.addListener(onChange);
    return () => mq.removeListener(onChange);
  }, []);

  // Start afresh when the user opens another workspace
  useEffect(() => {
    setCategoryFilter("all");
    setMoreOpen(false);
    setSearchQuery("");
    setSelectedNodeId(null);
    setHoveredNodeId(null);
    setSelectedPairId(null);
    setLinkPanel(null);
    setOnlyName(null);
    setRemoved(null);
    // Never show the sources of the workspace the user just left.
    setRawGraphData({
      workspace: workspaceSlug || "",
      scopeIsolated: true,
      nodes: [],
      links: [],
    });
    setAutoOrbit(
      startOrbit &&
        !window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
    hasFittedRef.current = false;
  }, [workspaceSlug, startOrbit]);

  // Debounce similarity threshold slider
  useEffect(() => {
    const t = setTimeout(() => setDebouncedThreshold(threshold), 200);
    return () => clearTimeout(t);
  }, [threshold]);

  // Measure container cleanly with ResizeObserver
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return undefined;

    const update = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.max(280, Math.floor(rect.width));
      const h = Math.max(360, Math.floor(rect.height));
      setDimensions((prev) =>
        prev.width === w && prev.height === h ? prev : { width: w, height: h }
      );
    };
    update();

    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", update);
      return () => window.removeEventListener("resize", update);
    }
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Fetch graph data from backend
  useEffect(() => {
    if (!workspaceSlug) {
      setRawGraphData({
        workspace: "",
        scopeIsolated: true,
        nodes: [],
        links: [],
      });
      setLoading(false);
      return undefined;
    }

    const controller = new AbortController();
    setLoading(true);
    setError("");
    hasFittedRef.current = false;

    fetch(
      buildGraphUrl(workspaceSlug, {
        threshold: debouncedThreshold,
        scope: scopeMode,
      }),
      {
        headers: atlasFetchHeaders(),
        signal: controller.signal,
      }
    )
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`Atlas answered with error ${res.status}.`);
        }
        return res.json();
      })
      .then((payload) => {
        const normalized = normalizeGraphPayload(payload, workspaceSlug);
        setRawGraphData(normalized);
        setLoading(false);
        setEcoIdle(false);
        try {
          fgRef.current?.resumeAnimation?.();
        } catch {}
      })
      .catch((err) => {
        if (err?.name === "AbortError") return;
        setError(
          /^Atlas /.test(err?.message) ? err.message : "Atlas did not answer."
        );
        setLoading(false);
      });

    return () => controller.abort();
  }, [workspaceSlug, debouncedThreshold, scopeMode, refreshTick]);

  // The names of the other workspaces, only for the view that shows them.
  const workspaceName = useWorkspaceName(workspaceSlug);
  const [otherNames, setOtherNames] = useState({});
  useEffect(() => {
    if (scopeMode !== "all") return undefined;
    let current = true;
    Workspace.all()
      .then((all) => {
        if (current)
          setOtherNames(
            Object.fromEntries(
              splitWorkspaces(all || []).workspaces.map((w) => [w.slug, w.name])
            )
          );
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [scopeMode]);
  const nameOf = useCallback(
    (slug) =>
      slug === GENERAL_CHAT_SLUG
        ? shownWorkspaceName({ slug })
        : slug === workspaceSlug
          ? workspaceName
          : otherNames[slug] || "Another workspace",
    [workspaceSlug, workspaceName, otherNames]
  );

  // Type filters with their numbers, across the whole graph
  const groups = useMemo(
    () => mapGroups(rawGraphData.nodes),
    [rawGraphData.nodes]
  );
  // A filter whose last source is gone counts as All.
  const activeCategory = groups.some((g) => g.id === categoryFilter)
    ? categoryFilter
    : "all";

  // Filtered graph fed to ForceGraph3D
  const graphData = useMemo(() => {
    if (activeCategory === "all") return rawGraphData;
    const keptNodes = rawGraphData.nodes.filter(
      (n) => n.kind === activeCategory
    );
    const keptIds = new Set(keptNodes.map((n) => n.id));
    const keptLinks = rawGraphData.links
      .filter(
        (l) =>
          keptIds.has(getEndpointId(l.source)) &&
          keptIds.has(getEndpointId(l.target))
      )
      .map((l) => ({
        ...l,
        source: getEndpointId(l.source),
        target: getEndpointId(l.target),
      }));
    return {
      ...rawGraphData,
      nodes: keptNodes,
      links: keptLinks,
    };
  }, [rawGraphData, activeCategory]);

  const citationEdgeCount = useMemo(
    () => graphData.links.filter((l) => l.kind === "citation").length,
    [graphData.links]
  );

  // Dispose per-node visuals cleanly when graphData identity resets or unmounts
  const disposeNodeVisuals = useCallback(() => {
    for (const entry of nodeVisualsRef.current.values()) {
      try {
        entry.release?.();
      } catch {}
    }
    nodeVisualsRef.current.clear();
  }, []);

  useEffect(() => {
    return () => {
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      disposeNodeVisuals();
      if (sceneDecorRef.current.dispose) {
        sceneDecorRef.current.dispose();
        sceneDecorRef.current = { scene: null, dispose: null };
      }
    };
  }, [disposeNodeVisuals]);

  // Retire visuals belonging to a previous workspace or filter.
  useEffect(() => {
    const ids = new Set(graphData.nodes.map((n) => n.id));
    for (const [id, entry] of nodeVisualsRef.current) {
      if (ids.has(id)) continue;
      entry.release?.();
      for (const value of Object.values(entry))
        if (value?.isMaterial || value?.isBufferGeometry) value.dispose();
      nodeVisualsRef.current.delete(id);
    }
    setSelectedNodeId((prev) =>
      prev && !graphData.nodes.some((n) => n.id === prev) ? null : prev
    );
  }, [graphData]);

  // Inject Studio Lighting + Subtle Deep-Space Starfield + Tuned D3 Forces
  useEffect(() => {
    if (loading || error || graphData.nodes.length === 0) return;
    const fg = fgRef.current;
    if (!fg) return;

    // 1. Decorate scene once with studio lights & procedural starfield dust
    try {
      const scene = fg.scene?.();
      if (scene && sceneDecorRef.current.scene !== scene) {
        if (sceneDecorRef.current.dispose) {
          sceneDecorRef.current.dispose();
        }
        const atmosphere = buildAtmosphericBackdrop();
        const studioLights = buildStudioLightsArray();
        scene.add(atmosphere.group);
        let fallbackLightsGroup = null;
        if (typeof fg.lights === "function") {
          fg.lights(studioLights);
        } else {
          fallbackLightsGroup = new THREE.Group();
          fallbackLightsGroup.add(...studioLights);
          scene.add(fallbackLightsGroup);
        }
        sceneDecorRef.current = {
          scene,
          atmosphere: atmosphere.group,
          dispose: () => {
            scene.remove(atmosphere.group);
            if (fallbackLightsGroup) scene.remove(fallbackLightsGroup);
            atmosphere.dispose();
          },
        };
      }
    } catch {}

    // 2. Tune D3 3D forces for airy constellation spacing (EXP-UX-02 figure/ground)
    try {
      const charge = fg.d3Force?.("charge");
      if (charge?.strength) {
        charge.strength(-185);
        charge.distanceMax?.(saysWhy ? 320 : Infinity);
      }
      const linkForce = fg.d3Force?.("link");
      if (linkForce?.distance) {
        linkForce.distance((link) => {
          if (link.reasons) return 118;
          if (link.kind === "citation") return 58;
          const w = Math.max(0, Math.min(1, Number(link.weight) || 0.5));
          return 62 + (1 - w) * 30;
        });
      }
      fg.d3Force?.("gather", saysWhy ? gatherItems() : null);
      fg.d3ReheatSimulation?.();
    } catch {}
  }, [loading, error, graphData, saysWhy]);

  // Wake renderer smoothly during interaction, then pause again with Eco Idle
  const wakeForInteraction = useCallback(
    (durationMs = 1500) => {
      if (idleTimerRef.current) {
        clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
      try {
        fgRef.current?.resumeAnimation?.();
      } catch {}
      setEcoIdle(false);

      if (ecoMode && !autoOrbit) {
        idleTimerRef.current = setTimeout(() => {
          // Let onEngineStop fit the overview before freezing its first frame.
          if (!hasFittedRef.current) return;
          try {
            fgRef.current?.pauseAnimation?.();
            setEcoIdle(true);
          } catch {}
        }, durationMs);
      }
    },
    [ecoMode, autoOrbit]
  );

  // Sync OrbitControls slow auto-rotate state
  useEffect(() => {
    const fg = fgRef.current;
    if (!fg) return;
    try {
      const controls = fg.controls?.();
      if (!controls) return;
      const shouldRotate = autoOrbit && !reducedMotion;
      controls.autoRotate = shouldRotate;
      controls.autoRotateSpeed = startOrbit ? 0.32 : 0.55;
      controls.enableDamping = true;
      controls.dampingFactor = 0.08;

      if (shouldRotate) {
        if (idleTimerRef.current) {
          clearTimeout(idleTimerRef.current);
          idleTimerRef.current = null;
        }
        fg.resumeAnimation?.();
        setEcoIdle(false);
      } else if (ecoMode) {
        wakeForInteraction(900);
      }
    } catch {}
  }, [
    autoOrbit,
    reducedMotion,
    ecoMode,
    wakeForInteraction,
    loading,
    appearance,
    startOrbit,
  ]);

  // Toggle Eco / Pause Physics explicitly
  const toggleEcoMode = () => {
    if (idleTimerRef.current) {
      clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
    setEcoMode((prev) => {
      const next = !prev;
      if (next) {
        setAutoOrbit(false);
        try {
          const controls = fgRef.current?.controls?.();
          if (controls) controls.autoRotate = false;
          fgRef.current?.pauseAnimation?.();
        } catch {}
        setEcoIdle(true);
      } else {
        try {
          fgRef.current?.resumeAnimation?.();
          fgRef.current?.d3ReheatSimulation?.();
        } catch {}
        setEcoIdle(false);
      }
      return next;
    });
  };

  // Moves the middle of the picture into the part the control panel leaves
  // free. Returns the tangents of half the viewing angles of that part.
  const centerInFreeArea = useCallback(
    (fg) => {
      const { width, height } = dimensions;
      const free = freeArea(dimensions, panelBox(hudRef.current));
      const dx = free.left + (free.width - width) / 2;
      const dy = free.top + (free.height - height) / 2;
      const camera = fg.camera();
      camera.setViewOffset(width, height, -dx, -dy, width, height);
      const tan = Math.tan((camera.fov * Math.PI) / 360) / height;
      return { tanX: tan * free.width, tanY: tan * free.height };
    },
    [dimensions]
  );

  // Shows every node, as large as the free part allows, from where the camera
  // looks now, or from the front.
  const fitWeb = useCallback(
    (front = false) => {
      const fg = fgRef.current;
      if (!fg) return;
      if (discovery) {
        fitCloud(fg, graphData.nodes);
        return;
      }
      const tangents = centerInFreeArea(fg);
      if (front) fg.camera().up.set(0, 1, 0);
      const turn = front
        ? new THREE.Quaternion()
        : fg.camera().quaternion.clone();
      const back = turn.clone().invert();
      const turned = graphData.nodes.map((n) =>
        new THREE.Vector3(n.x, n.y, n.z).applyQuaternion(back)
      );
      const fit = fitView(turned, { ...tangents, margin: 14 });
      if (!fit) return;
      const eye = new THREE.Vector3(fit.x, fit.y, fit.cameraZ);
      const target = new THREE.Vector3(fit.x, fit.y, fit.z);
      fg.cameraPosition(
        eye.applyQuaternion(turn),
        target.applyQuaternion(turn),
        reducedMotion ? 0 : 600
      );
    },
    [centerInFreeArea, discovery, graphData.nodes, reducedMotion]
  );

  // Auto-freeze physics once force layout stabilizes (MacBook Air Eco Mode)
  const handleEngineStop = useCallback(() => {
    if (!hasFittedRef.current && fgRef.current && graphData.nodes.length > 0) {
      hasFittedRef.current = true;
      try {
        // Items with reasons lie nearly in one plane, which is a thin line from the side.
        fitWeb(saysWhy);
      } catch {}
    }
    if (ecoMode && !autoOrbit) {
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      idleTimerRef.current = setTimeout(() => {
        try {
          fgRef.current?.pauseAnimation?.();
          setEcoIdle(true);
        } catch {}
      }, 750);
    }
  }, [ecoMode, autoOrbit, fitWeb, graphData.nodes, saysWhy]);

  const nodeById = useMemo(() => {
    const m = new Map();
    for (const n of graphData.nodes) m.set(n.id, n);
    return m;
  }, [graphData.nodes]);

  const selectedNode = useMemo(
    () => (selectedNodeId ? nodeById.get(selectedNodeId) || null : null),
    [selectedNodeId, nodeById]
  );

  // Ordered search matches for instant-jump autocomplete
  const searchMatchList = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    const hits = [];
    for (const n of graphData.nodes) {
      // One workspace's name would match all of its sources.
      const workspace = scopeMode === "all" ? nameOf(n.workspace) : "";
      const hay =
        `${n.label} ${n.originalFilename} ${workspace} ${typeLabel(n.kind)}`.toLowerCase();
      if (hay.includes(q)) hits.push(n);
    }
    hits.sort((a, b) => (b.degree || 0) - (a.degree || 0));
    return hits;
  }, [graphData.nodes, searchQuery, scopeMode, nameOf]);

  const searchMatchIds = useMemo(
    () => new Set(searchMatchList.map((n) => n.id)),
    [searchMatchList]
  );

  // Landmark nodes that always display uncluttered labels when nothing is focused
  const landmarkIds = useMemo(() => {
    if (graphData.nodes.length <= 16) {
      return new Set(graphData.nodes.map((n) => n.id));
    }
    const sorted = [...graphData.nodes].sort(
      (a, b) => (b.degree || 0) - (a.degree || 0)
    );
    return new Set(sorted.slice(0, 12).map((n) => n.id));
  }, [graphData.nodes]);

  // Adjacency for selected / hovered node (1-hop neighborhood spotlight)
  const connectedNeighbors = useMemo(() => {
    const activeId = selectedNodeId || hoveredNodeId;
    const neighborIds = new Set();
    if (!activeId) return neighborIds;
    neighborIds.add(activeId);
    for (const link of graphData.links) {
      const s = getEndpointId(link.source);
      const t = getEndpointId(link.target);
      if (s === activeId) neighborIds.add(t);
      if (t === activeId) neighborIds.add(s);
    }
    return neighborIds;
  }, [selectedNodeId, hoveredNodeId, graphData.links]);

  const selectedConnections = useMemo(() => {
    if (!selectedNodeId) return [];
    const list = [];
    for (const link of graphData.links) {
      const s = getEndpointId(link.source);
      const t = getEndpointId(link.target);
      if (s === selectedNodeId || t === selectedNodeId) {
        const otherId = s === selectedNodeId ? t : s;
        const other = nodeById.get(otherId);
        if (other) {
          list.push({
            node: other,
            outgoing: s === selectedNodeId,
            weight: link.weight,
            shared: link.shared,
            kind: link.kind,
            pair: link.reasons ? link : null,
          });
        }
      }
    }
    // Citations first, then highest cosine similarity
    list.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "citation" ? -1 : 1;
      return b.weight - a.weight;
    });
    return list;
  }, [selectedNodeId, graphData.links, nodeById]);

  // Selection never mutates the graph, filters edges or moves force anchors.
  const rendered = graphData;
  useEffect(() => {
    const fg = fgRef.current;
    if (!fg || loading || error || !rendered.nodes.length) return;
    hasFittedRef.current = false;
    if (discovery) {
      fitCloud(fg, sourceGraph.nodes);
      hasFittedRef.current = true;
    } else centerInFreeArea(fg);
    setEcoIdle(false);
    fg.resumeAnimation();
    fg.d3ReheatSimulation();
  }, [
    rendered,
    discovery,
    sourceGraph.nodes,
    centerInFreeArea,
    loading,
    error,
  ]);

  const focusNode = useCallback(
    (node) => {
      if (!node) return;
      setSelectedNodeId(node.id);
      setSelectedPairId(null);
      setLinkPanel(null);
      setHoveredNodeId(null);
      setSearchQuery("");
      setAutoOrbit(false);
      setSearchFocused(false);
      wakeForInteraction(1700);
      const fg = fgRef.current;
      if (!fg || !Number.isFinite(node.x)) return;
      hasFittedRef.current = true;
      const camera = fg.camera();
      const direction = camera.getWorldDirection(new THREE.Vector3());
      const right = new THREE.Vector3(1, 0, 0).applyQuaternion(
        camera.quaternion
      );
      const center = new THREE.Vector3(node.x, node.y, node.z);
      // Frame the source in the space left by the right-hand inspector.
      const distance = Math.min(
        234,
        Math.max(185, camera.position.distanceTo(center) * 0.6)
      );
      const pixelsPerUnit =
        (dimensions.height * camera.projectionMatrix.elements[5]) /
        (2 * distance);
      if (dimensions.width >= 730 && pixelsPerUnit > 0)
        center.addScaledVector(right, 155 / pixelsPerUnit);
      const eye = center.clone().addScaledVector(direction, -distance);
      fg.cameraPosition(eye, center, reducedMotion ? 0 : 780);
    },
    [wakeForInteraction, reducedMotion, dimensions]
  );

  const resetCamera = useCallback(() => {
    setAutoOrbit(false);
    setSelectedNodeId(null);
    setSelectedPairId(null);
    setLinkPanel(null);
    setOnlyName(null);
    setSearchQuery("");
    setCategoryFilter("all");
    wakeForInteraction(1400);
    try {
      fitWeb();
    } catch {}
  }, [wakeForInteraction, fitWeb]);

  const nodeByDoc = useMemo(
    () => new Map(sourceGraph.nodes.map((n) => [n.docId ?? n.id, n])),
    [sourceGraph.nodes]
  );
  const nodeOf = useCallback((docId) => nodeByDoc.get(docId), [nodeByDoc]);
  const selectedPair = useMemo(() => {
    if (!saysWhy || !selectedPairId) return null;
    // Also a line that was left out of the picture opens from the list.
    return (
      pairs.find((pair) => pair.id === selectedPairId) ??
      pairsFor(
        reasons.links.filter(
          ({ a, b }) =>
            [nodeOf(a.docId)?.id, nodeOf(b.docId)?.id].sort().join("|") ===
            selectedPairId
        ),
        sourceGraph.nodes,
        linkMode
      ).pairs[0] ??
      null
    );
  }, [
    saysWhy,
    selectedPairId,
    pairs,
    reasons.links,
    nodeOf,
    sourceGraph.nodes,
    linkMode,
  ]);
  // Both items beside the panel that opens at the right.
  const framePair = useCallback(
    (id) => {
      const fg = fgRef.current;
      const [a, b] = id.split("|").map((one) => nodeById.get(one));
      if (!fg || listView || !Number.isFinite(a?.x) || !Number.isFinite(b?.x))
        return;
      hasFittedRef.current = true;
      const camera = fg.camera();
      const free = freeArea(dimensions, panelBox(hudRef.current));
      const card = dimensions.width >= 1000 ? 400 : 0;
      const back = camera.quaternion.clone().invert();
      const [p, q] = [a, b].map((n) =>
        new THREE.Vector3(n.x, n.y, n.z).applyQuaternion(back)
      );
      const scale =
        (dimensions.height * camera.projectionMatrix.elements[5]) / 2;
      const distance = Math.max(
        170,
        (Math.abs(p.x - q.x) * scale) /
          Math.max(120, (free.width - card) * 0.7),
        (Math.abs(p.y - q.y) * scale) / (free.height * 0.6)
      );
      const center = p.add(q).multiplyScalar(0.5);
      center.x += (card / 2) * (distance / scale);
      const eye = center.clone();
      eye.z += distance;
      fg.cameraPosition(
        eye.applyQuaternion(camera.quaternion),
        center.applyQuaternion(camera.quaternion),
        reducedMotion ? 0 : 780
      );
    },
    [nodeById, listView, dimensions, reducedMotion]
  );
  const openPair = useCallback(
    (id) => {
      setSelectedNodeId(null);
      setHoveredNodeId(null);
      setLinkPanel(null);
      setAutoOrbit(false);
      setSelectedPairId(id);
      wakeForInteraction(1700);
      framePair(id);
    },
    [wakeForInteraction, framePair]
  );
  const openPanel = (panel) => {
    setSelectedNodeId(null);
    setSelectedPairId(null);
    setLinkPanel(panel);
  };
  const chooseLinks = (next) => {
    setLinkMode(next);
    setOnlyName(null);
    setSelectedPairId(null);
    setLinkPanel(null);
    setRemoved(null);
    wakeForInteraction(1700);
  };
  const removeReason = async (link) => {
    const { undo } = await reasons.send("/remove", { id: link.id });
    setRemoved({ name: link.name, undo, link });
  };
  const undoRemove = async () => {
    const { undo, link } = removed;
    try {
      if (undo) await reasons.send("/undo", { id: undo });
      else
        await reasons.send("", {
          a: link.a.docId,
          b: link.b.docId,
          about: link.kind,
          reason: link.reason,
        });
      setRemoved(null);
    } catch (e) {
      setRemoved({ ...removed, error: e.message });
    }
  };
  const saveLink = async (link) => {
    await reasons.send("", link);
    setLinkMode(link.about);
    setOnlyName(null);
    openPair([nodeOf(link.a).id, nodeOf(link.b).id].sort().join("|"));
  };
  const openSide = (node, side) =>
    onOpenDocument?.(
      node.filename || node.originalFilename,
      side.page || 1,
      node.workspace,
      node.docId,
      {
        ...(side.text && { passage: side.shown }),
        ...(typeof side.time === "number" && { second: side.time }),
      }
    );

  // A node in pixels, or null when it is behind the camera.
  const projectNode = useCallback(
    (node) => {
      const camera = fgRef.current?.camera?.();
      if (!camera || !Number.isFinite(node?.x)) return null;
      const at = new THREE.Vector3(node.x, node.y, node.z).project(camera);
      return at.z > 1
        ? null
        : {
            x: ((1 + at.x) * dimensions.width) / 2,
            y: ((1 - at.y) * dimensions.height) / 2,
          };
    },
    [dimensions]
  );
  const lineUnder = (event) => {
    if (!saysWhy || !containerRef.current) return null;
    const box = containerRef.current.getBoundingClientRect();
    const point = { x: event.clientX - box.left, y: event.clientY - box.top };
    return lineAt(graphData.links, point, projectNode, finish);
  };

  // Keyboard shortcut: Escape closes selected node inspector
  useEffect(() => {
    if (!selectedNodeId && !selectedPairId && !linkPanel) return undefined;
    // Escape closes the reader first.
    if (pdfDrawer?.open) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape") {
        const tag = e.target?.tagName?.toLowerCase();
        if (tag === "input" || tag === "textarea") return;
        setSelectedNodeId(null);
        setSelectedPairId(null);
        setLinkPanel(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedNodeId, selectedPairId, linkPanel, pdfDrawer?.open]);

  const applyVisualStateToEntry = useCallback((id, v, state) => {
    const {
      selectedNodeId: selId,
      hoveredNodeId: hovId,
      hasSearch,
      searchMatchIds: matchIds,
      connectedNeighbors: neighbors,
      landmarkIds: landmarks,
    } = state;
    const activeFocusId = selId || hovId;
    const isSearchHit = hasSearch && matchIds.has(id);
    const isFocused = id === selId || id === hovId;
    const isNeighbor = Boolean(activeFocusId) && neighbors.has(id);
    const isDimmed =
      (hasSearch && !isSearchHit) ||
      (!hasSearch && Boolean(activeFocusId) && !isNeighbor);

    const targetScale = isFocused ? 1.18 : isSearchHit ? 1.12 : 1.0;
    v.holder.scale.setScalar(id === selId ? 12 : v.baseRadius * targetScale);
    v.resolve(selId === id);
    if (selId !== id) v.artifact.dim(isDimmed);
    if (v.dot) {
      v.dot.visible = selId !== id;
      v.dot.material.opacity = isDimmed ? 0.25 : 1;
    }
    const showLabel =
      isFocused ||
      isSearchHit ||
      (Boolean(activeFocusId) && isNeighbor) ||
      (!hasSearch && landmarks.has(id));

    v.showLabel = showLabel;
    v.emphasis = isFocused || isSearchHit;
  }, []);

  // Build each node's layered 3D Three.js object ONCE (zero rebuild churn on hover)
  const buildNodeObject = useCallback(
    (node) => {
      const prev = nodeVisualsRef.current.get(node.id);
      if (prev) {
        try {
          prev.release?.();
        } catch {}
      }

      const group = new THREE.Group();
      const originalRadius = node.sun
        ? 8
        : Math.max(
            2.4,
            Math.min(
              5.2,
              2.4 +
                Math.sqrt(node.degree || 0) * 0.54 +
                Math.log2((node.pageCount || 1) + 1) * 0.22
            )
          );
      const dense =
        rendered.nodes.length > 48 || (discovery && rendered.nodes.length > 16);
      const small = dense && !node.sun && !landmarkIds.has(node.id);
      const baseRadius = small
        ? Math.max(3.7, originalRadius)
        : node.sun
          ? 14
          : node.satellite
            ? 6.6
            : Math.max(6, originalRadius * 1.65);
      const colorHex = typeColors[node.group] || typeColors.other;

      const artifact = createArtifact(node, appearance, small);
      const holder = new THREE.Group();
      holder.add(artifact.root);
      group.add(holder);
      const dot = discovery ? null : createTypeDot(colorHex);
      if (dot) holder.add(dot);
      const cancel =
        (small && (rendered.nodes.length > 150 || !localPoster(node))) ||
        (appearance === "deep" && !node.sun)
          ? null
          : loadNodeCover(node, artifact, () => wakeForInteraction(450));
      const shape = {
        holder,
        artifact,
        release: () => {
          cancel?.();
          artifact.dispose();
          dot?.geometry.dispose();
          dot?.material.dispose();
        },
      };
      // Upgrade only the chosen source. Keep all other meshes and forces alive.
      let detail = null,
        stop = null;
      const entry = {
        node,
        baseRadius,
        colorHex,
        holder,
        artifact,
        dot,
        resolve(active) {
          if (active === !!detail) return;
          if (active) {
            detail = createArtifact({ ...node, sun: true }, appearance, false);
            artifact.root.visible = false;
            holder.add(detail.root);
            stop = loadNodeCover(node, detail, () => wakeForInteraction(450));
          } else {
            stop?.();
            stop = null;
            holder.remove(detail.root);
            detail.dispose();
            detail = null;
            artifact.root.visible = true;
          }
          this.artifact = detail || artifact;
        },
        release() {
          this.resolve(false);
          shape.release();
        },
      };
      nodeVisualsRef.current.set(node.id, entry);
      applyVisualStateToEntry(node.id, entry, spotlightStateRef.current);

      return group;
    },
    [
      applyVisualStateToEntry,
      appearance,
      typeColors,
      discovery,
      landmarkIds,
      rendered.nodes.length,
      wakeForInteraction,
    ]
  );

  // Update only on frames the graph already draws. Eco Idle remains in charge.
  useEffect(() => {
    const scene = fgRef.current?.scene?.();
    if (!scene || loading || error) return;
    const decor = sceneDecorRef.current.atmosphere;
    if (decor) decor.visible = appearance !== "drafting";
    const previous = scene.onBeforeRender;
    scene.onBeforeRender = function (renderer, world, camera, ...rest) {
      previous?.call(this, renderer, world, camera, ...rest);
      const time = reducedMotion ? 0 : performance.now() / 1000;
      const dense = rendered.nodes.length > 48;
      const focus = spotlightStateRef.current;
      const occupied = placeTitles(
        labelLayer.current,
        nodeVisualsRef.current,
        camera,
        dimensions,
        focus,
        panelBox(hudRef.current)
      );
      placeReasons(
        reasonLayer.current,
        saysWhy ? rendered.links : [],
        projectNode,
        dimensions,
        focus,
        finish,
        occupied ?? []
      );
      for (const entry of nodeVisualsRef.current.values()) {
        if (!entry.artifact) continue;
        entry.holder.quaternion.copy(camera.quaternion);
        entry.artifact.update(
          time + entry.node.id.charCodeAt(entry.node.id.length - 1) || 0,
          false
        );
        // Keep the displacement inside the body so paths stay attached.
        if (dense && !reducedMotion && appearance !== "drafting") {
          const phase = Number(entry.node.index || 0) * 2.39996;
          entry.holder.position.set(
            0.56 * Math.cos(time * 0.35 + phase),
            0.75 * Math.sin(time * 0.49 + phase),
            0.45 * Math.sin(time * 0.32 - phase)
          );
        } else entry.holder.position.set(0, 0, 0);
        entry.holder.updateMatrixWorld(true);
      }
    };
    wakeForInteraction(950);
    return () => {
      scene.onBeforeRender = previous;
    };
  }, [
    appearance,
    lightMode,
    dimensions,
    loading,
    error,
    reducedMotion,
    wakeForInteraction,
    rendered,
    saysWhy,
    projectNode,
    finish,
  ]);

  // Reactive in-place spotlight & billboard label updates (60fps, zero rebuilds)
  useEffect(() => {
    const nextState = {
      quietLinks:
        discovery && ["Recency", "Projects", "Format"].includes(view.mode),
      selectedNodeId,
      hoveredNodeId,
      selectedPairId,
      hasSearch: searchQuery.trim().length > 0,
      searchMatchIds,
      connectedNeighbors,
      landmarkIds,
    };
    spotlightStateRef.current = nextState;

    const visuals = nodeVisualsRef.current;
    if (!visuals.size) return;

    for (const [id, v] of visuals.entries()) {
      applyVisualStateToEntry(id, v, nextState);
    }

    // Wake Eco renderer briefly so state changes paint immediately
    wakeForInteraction(selectedNodeId ? 1650 : 700);
  }, [
    selectedNodeId,
    hoveredNodeId,
    selectedPairId,
    searchQuery,
    searchMatchIds,
    connectedNeighbors,
    landmarkIds,
    discovery,
    view.mode,
    applyVisualStateToEntry,
    wakeForInteraction,
  ]);

  // Showcase coordinates come from the same fixture as the concepts.
  // Interpolate the force anchors so paths and nodes stay together in flight.
  useEffect(() => {
    if (!discovery || loading || !fgRef.current) return;
    const moves = rendered.nodes
      .filter((n) => n.layouts)
      .map((n) => ({
        n,
        from: [n.fx, n.fy, n.fz],
        to: n.layouts[view.mode] || n.layouts.Topics,
      }));
    if (!moves.some(({ from, to }) => from.some((value, j) => value !== to[j])))
      return;
    const start = performance.now();
    let frame;
    function advance(now) {
      const u = reducedMotion ? 1 : Math.min(1, (now - start) / 1050);
      const k = u * u * (3 - 2 * u);
      for (const { n, from, to } of moves) {
        n.fx = from[0] + (to[0] - from[0]) * k;
        n.fy = from[1] + (to[1] - from[1]) * k;
        n.fz = from[2] + (to[2] - from[2]) * k;
      }
      if (u === 0 || u === 1) fgRef.current?.d3ReheatSimulation();
      if (u < 1) frame = requestAnimationFrame(advance);
    }
    wakeForInteraction(2000);
    advance(start);
    return () => cancelAnimationFrame(frame);
  }, [
    discovery,
    loading,
    rendered,
    view.mode,
    reducedMotion,
    wakeForInteraction,
  ]);

  const buildLink = useCallback(
    (link) => createLink(link, finish, spotlightStateRef, reducedMotion),
    [finish, reducedMotion]
  );
  const nodeTooltip = useCallback(
    (node) => {
      const degree = node.degree || 0;
      const facts = [
        scopeMode === "all" && escapeHtml(nameOf(node.workspace)),
        typeLabel(node.kind),
        nodeLength(node),
        `${degree} ${degree === 1 ? "link" : "links"}`,
      ]
        .filter(Boolean)
        .join(" · ");
      const safeLabel = escapeHtml(node.label);
      return `<div class="av-map-tip"><span class="av-dot" style="background:${typeColors[node.group] || typeColors.other}"></span><strong>${safeLabel}</strong><div class="atlas-meta">${facts}</div></div>`;
    },
    [typeColors, scopeMode, nameOf]
  );

  const filtering = activeCategory !== "all" || Boolean(searchQuery.trim());
  const shownNodes = searchQuery.trim() ? searchMatchList : graphData.nodes;

  const chooseView = (next) => {
    setViewMode(next);
    setSelectedPairId(null);
    setLinkPanel(null);
    setAutoOrbit(false);
    setSelectedNodeId(null);
    setHoveredNodeId(null);
    wakeForInteraction(1700);
  };
  const showEverything = () => {
    setCategoryFilter("all");
    setSearchQuery("");
    if (discovery) {
      view.setMonth(12);
      view.setMode("Topics");
    }
  };

  const showAutocomplete =
    !listView &&
    searchFocused &&
    searchQuery.trim().length > 0 &&
    searchMatchList.length > 0;
  const visibleAutocomplete = searchMatchList.slice(0, 6);

  // Always in view, also while the Map loads, when it is empty and on an error.
  const scopeLine = (
    <>
      <div className="av-hud-row">
        {scopeMode === "all" || !rawGraphData.scopeIsolated ? (
          <span className="av-badge av-badge-amber">
            <span className="av-dot" style={{ background: "#F59E0B" }} />
            All workspaces
          </span>
        ) : (
          <span
            className="av-badge av-badge-emerald"
            style={{ minWidth: 0, overflow: "hidden" }}
            title={`Only the sources of ${workspaceName}`}
          >
            <span className="av-dot" style={{ background: "#10B981" }} />
            <span
              style={{
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              Only: {workspaceName}
            </span>
          </span>
        )}
      </div>
      {scopeMode === "all" && (
        <div className="av-scope-warning">
          You see the sources of every workspace. Each one names its own.
        </div>
      )}
    </>
  );

  return (
    <VisualErrorBoundary
      resetKey={`${workspaceSlug}:${scopeMode}`}
      fallback={() => (
        <GraphFallbackList
          nodes={graphData.nodes}
          onOpenDocument={onOpenDocument}
          onAskDocument={onAskDocument}
          reason="The 3D map stopped working. You can open and ask about every source here."
          workspaceName={scopeMode === "all" ? nameOf : undefined}
        />
      )}
    >
      <section
        ref={containerRef}
        className={`atlas-vis av-graph-root${listView ? " av-graph-root-list" : ""}${
          hasSources ? "" : " av-graph-root-bare"
        }`}
        aria-label="Map of your sources"
        onPointerMove={(e) => {
          if (e.target.tagName !== "CANVAS") return;
          if (ecoIdle) wakeForInteraction(850);
          if (saysWhy && !hoveredNodeId && !e.buttons)
            e.currentTarget.style.cursor = lineUnder(e) ? "pointer" : "grab";
        }}
        onPointerLeave={() => {
          setHoveredNodeId(null);
          wakeForInteraction(400);
        }}
        onPointerDown={(e) => {
          // Pause cinematic orbit immediately when user grabs canvas
          if (e.target?.tagName?.toLowerCase() === "canvas" && autoOrbit) {
            setAutoOrbit(false);
          }
          wakeForInteraction(1700);
        }}
        onWheel={() => {
          if (autoOrbit) setAutoOrbit(false);
          wakeForInteraction(1300);
        }}
      >
        <MapSky
          nodes={rendered.nodes}
          graph={fgRef}
          theme={appearance}
          reduced={reducedMotion}
          enabled={!loading && !error && !listView}
        />
        {discovery && hasSources && !listView && !selectedNode && !loading && (
          <DiscoveryBar
            view={view}
            reduced={reducedMotion}
            onChange={() => {
              setSearchQuery("");
              setHoveredNodeId(null);
            }}
          />
        )}
        {/* Map controls */}
        <div
          className={listView && hasSources ? "av-map-list-layout" : undefined}
        >
          {!hasSources && (
            <aside className="av-graph-hud" aria-label="What the Map shows">
              {scopeLine}
            </aside>
          )}
          {hasSources && (
            <aside
              className="av-graph-hud"
              aria-label="Map controls"
              ref={hudRef}
              data-closed={controlsOpen ? undefined : ""}
            >
              {scopeLine}
              <button
                type="button"
                className="av-btn av-hud-toggle"
                data-testid="atlas-map-controls"
                aria-expanded={controlsOpen}
                onClick={() => setControlsOpen((open) => !open)}
              >
                {controlsOpen ? "Hide search and links" : "Search and links"}
              </button>

              {/* Search with instant-jump autocomplete */}
              <div className="av-hud-search-wrap">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!listView && visibleAutocomplete.length > 0) {
                      const target =
                        visibleAutocomplete[
                          Math.min(
                            searchActiveIndex,
                            visibleAutocomplete.length - 1
                          )
                        ] || visibleAutocomplete[0];
                      if (target) focusNode(target);
                    }
                  }}
                >
                  <input
                    type="search"
                    className="av-input av-hud-search-input"
                    placeholder="Find a source"
                    data-testid="atlas-map-find"
                    value={searchQuery}
                    onFocus={() => setSearchFocused(true)}
                    onBlur={() => {
                      setTimeout(() => setSearchFocused(false), 150);
                    }}
                    onKeyDown={(e) => {
                      if (!showAutocomplete) return;
                      if (e.key === "ArrowDown") {
                        e.preventDefault();
                        setSearchActiveIndex(
                          (idx) => (idx + 1) % visibleAutocomplete.length
                        );
                      } else if (e.key === "ArrowUp") {
                        e.preventDefault();
                        setSearchActiveIndex(
                          (idx) =>
                            (idx - 1 + visibleAutocomplete.length) %
                            visibleAutocomplete.length
                        );
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        setSearchFocused(false);
                      }
                    }}
                    onChange={(e) => {
                      setSearchQuery(e.target.value);
                      setSearchActiveIndex(0);
                      setSearchFocused(true);
                      wakeForInteraction(900);
                    }}
                    aria-label="Find a source"
                    role={listView ? undefined : "combobox"}
                    aria-autocomplete={listView ? undefined : "list"}
                    aria-expanded={listView ? undefined : showAutocomplete}
                    aria-controls={
                      showAutocomplete ? "atlas-map-matches" : undefined
                    }
                    aria-activedescendant={
                      showAutocomplete
                        ? `atlas-map-match-${searchActiveIndex}`
                        : undefined
                    }
                  />
                </form>

                {showAutocomplete && (
                  <div
                    className="av-hud-autocomplete"
                    id="atlas-map-matches"
                    role="listbox"
                    aria-label="Matching sources"
                  >
                    {visibleAutocomplete.map((item, idx) => (
                      <button
                        key={item.id}
                        id={`atlas-map-match-${idx}`}
                        type="button"
                        role="option"
                        tabIndex={-1}
                        aria-selected={idx === searchActiveIndex}
                        className={`av-hud-ac-item${
                          idx === searchActiveIndex
                            ? " av-hud-ac-item-active"
                            : ""
                        }`}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          focusNode(item);
                        }}
                      >
                        <span
                          className="av-dot"
                          style={{ background: item.color }}
                        />
                        <span className="av-hud-ac-label" dir="auto">
                          {item.label}
                        </span>
                        <span className="av-badge-mono av-hud-ac-meta">
                          {item.degree} {item.degree === 1 ? "link" : "links"}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="av-hud-type">
                <label htmlFor="av-type-select" className="av-hud-label">
                  Type
                </label>
                <select
                  id="av-type-select"
                  className="av-input"
                  data-testid="atlas-map-type"
                  value={activeCategory}
                  onChange={(e) => {
                    setCategoryFilter(e.target.value);
                    hasFittedRef.current = false;
                    wakeForInteraction(1200);
                  }}
                >
                  {groups.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.label} ({cat.count})
                    </option>
                  ))}
                </select>
              </div>

              {canSayWhy && (
                <ModeSwitch mode={linkMode} onChange={chooseLinks} />
              )}
              {saysWhy && (
                <div className="av-reason-tools">
                  <button
                    type="button"
                    className="av-btn"
                    data-testid="atlas-map-links"
                    onClick={() => openPanel("list")}
                  >
                    All links ({allPairs})
                  </button>
                  <button
                    type="button"
                    className="av-btn"
                    data-testid="atlas-map-make-link"
                    onClick={() => openPanel("make")}
                  >
                    Make a link
                  </button>
                </div>
              )}
              {saysWhy && onlyName && (
                <button
                  type="button"
                  className="av-btn av-reason-only"
                  data-testid="atlas-map-show-all-links"
                  onClick={() => setOnlyName(null)}
                >
                  Only {onlyName.name}. Show all links
                </button>
              )}
              {saysWhy && progressText(reasons, linkMode) && (
                <p className="atlas-help" role="status">
                  {progressText(reasons, linkMode)}
                </p>
              )}

              {canSayWhy && (
                <div className="av-reason-legend" aria-label="Kinds of items">
                  {groups.slice(1).map(({ id, label }) => (
                    <span key={id} className="av-legend-item">
                      <span
                        className="av-dot"
                        style={{
                          background: typeColors[id] || typeColors.other,
                        }}
                      />
                      {label}
                    </span>
                  ))}
                </div>
              )}

              <button
                type="button"
                className="av-btn"
                data-testid="atlas-map-reset"
                onClick={resetCamera}
                title="Clear the search and the type, and show everything"
              >
                Reset view
              </button>

              <details
                className="atlas-details"
                data-testid="atlas-map-more"
                open={moreOpen}
                onToggle={(e) => setMoreOpen(e.currentTarget.open)}
                onKeyDown={(e) => {
                  if (e.key !== "Escape" || !moreOpen) return;
                  e.preventDefault();
                  e.stopPropagation();
                  setMoreOpen(false);
                  moreSummaryRef.current?.focus();
                }}
              >
                <summary ref={moreSummaryRef}>More</summary>
                <div className="av-map-more">
                  {webglSupported && (
                    <div className="av-map-view" role="group" aria-label="View">
                      <button
                        type="button"
                        className={`av-btn ${listView ? "" : "av-btn-primary"}`}
                        aria-pressed={!listView}
                        data-testid="atlas-map-view-3d"
                        onClick={() => chooseView("3d")}
                      >
                        3D
                      </button>
                      <button
                        type="button"
                        className={`av-btn ${listView ? "av-btn-primary" : ""}`}
                        aria-pressed={listView}
                        data-testid="atlas-map-view-list"
                        onClick={() => chooseView("list")}
                      >
                        List
                      </button>
                    </div>
                  )}

                  <div hidden={saysWhy}>
                    <div className="av-hud-row">
                      <label
                        htmlFor="av-threshold-range"
                        className="av-hud-label"
                      >
                        Link strength
                      </label>
                      <span className="av-badge av-badge-mono">
                        {threshold.toFixed(2)}
                      </span>
                    </div>
                    <input
                      id="av-threshold-range"
                      type="range"
                      min="0.15"
                      max="0.85"
                      step="0.05"
                      value={threshold}
                      onChange={(e) => setThreshold(parseFloat(e.target.value))}
                      className="av-hud-range"
                      aria-describedby="av-threshold-help"
                    />
                    <p id="av-threshold-help" className="atlas-help">
                      Higher shows fewer, closer links. Now{" "}
                      {graphData.links.length}{" "}
                      {graphData.links.length === 1 ? "link" : "links"} between{" "}
                      {countText(null, graphData.nodes.length, false)}.
                    </p>
                  </div>
                  {!listView && (
                    <>
                      <button
                        type="button"
                        className={`av-btn ${autoOrbit ? "av-btn-primary" : ""}`}
                        data-testid="atlas-map-orbit"
                        disabled={reducedMotion}
                        aria-pressed={autoOrbit}
                        onClick={() => setAutoOrbit((v) => !v)}
                        title={
                          reducedMotion
                            ? "Off because your device asks for less motion"
                            : "Turn the map slowly. Dragging stops it."
                        }
                      >
                        {autoOrbit ? "Orbit: on" : "Orbit: off"}
                      </button>
                      <button
                        type="button"
                        className={`av-btn ${ecoMode ? "av-btn-emerald" : ""}`}
                        data-testid="atlas-map-eco"
                        aria-pressed={ecoMode}
                        onClick={toggleEcoMode}
                        title="Eco saves battery: the map rests when nothing moves"
                      >
                        <span
                          className="av-dot"
                          style={{
                            background: ecoMode ? "#10B981" : "#8A8F98",
                          }}
                        />
                        {ecoMode ? "Eco: on" : "Eco: off"}
                      </button>
                    </>
                  )}

                  {/* Compact Legend */}
                  <div className="av-legend-row" hidden={canSayWhy}>
                    <span className="av-legend-item">
                      <span
                        className="av-dot"
                        style={{ background: typeColors.pdf }}
                      />
                      PDF
                    </span>
                    <span className="av-legend-item">
                      <span
                        className="av-dot"
                        style={{ background: typeColors.note }}
                      />
                      Note
                    </span>
                    <span className="av-legend-item">
                      <span
                        className="av-dot"
                        style={{ background: typeColors.video }}
                      />
                      Reel
                    </span>
                    <span className="av-legend-item">
                      <span
                        className="av-dot"
                        style={{ background: typeColors.other }}
                      />
                      Other
                    </span>
                    {citationEdgeCount > 0 && (
                      <span
                        className="av-badge av-badge-emerald av-badge-mono"
                        style={{ marginLeft: "auto" }}
                        title="Links that come from a citation in a note"
                      >
                        {citationEdgeCount}{" "}
                        {citationEdgeCount === 1 ? "citation" : "citations"}
                      </span>
                    )}
                  </div>
                </div>
              </details>
            </aside>
          )}

          {listView && hasSources && (
            <div className="av-map-list-pane">
              <div className="av-map-list-count">
                <span role="status" data-testid="atlas-map-count">
                  {countText(
                    shownNodes.length,
                    rawGraphData.nodes.length,
                    filtering
                  )}
                </span>
                {filtering && (
                  <button
                    type="button"
                    className="av-btn"
                    data-testid="atlas-map-show-all"
                    onClick={showEverything}
                  >
                    Show all sources
                  </button>
                )}
              </div>
              <GraphFallbackList
                nodes={shownNodes}
                onOpenDocument={onOpenDocument}
                onAskDocument={onAskDocument}
                reason={webglSupported ? undefined : NO_WEBGL}
                workspaceName={scopeMode === "all" ? nameOf : undefined}
                emptyText="No sources match."
              />
            </div>
          )}
        </div>

        {/* Canvas, or the empty, loading and error states */}
        {error ? (
          <div className="av-map-message">
            <div className="atlas-empty" role="alert">
              <h2 className="atlas-section-title">The map did not load</h2>
              <p className="atlas-help">
                {error} Your sources are not changed.
              </p>
              <div className="av-source-actions">
                <button
                  type="button"
                  className="av-btn av-btn-primary"
                  data-testid="atlas-map-retry"
                  onClick={() => setRefreshTick((n) => n + 1)}
                >
                  Retry
                </button>
              </div>
            </div>
          </div>
        ) : loading ? (
          !(listView && hasSources) && (
            <div className="av-map-message">
              <div className="atlas-empty" role="status">
                <p className="atlas-help">Loading the map.</p>
              </div>
            </div>
          )
        ) : !hasSources ? (
          <div className="av-map-message">
            <div className="atlas-empty">
              <h2 className="atlas-section-title">No sources yet</h2>
              <p className="atlas-help">
                {scopeMode === "all"
                  ? "Open a workspace and add a file or a video link. The sources of every workspace then show here."
                  : "Add a file or a video link. Each source becomes a point here, and sources about the same things are linked."}
              </p>
              {scopeMode !== "all" && (
                <button
                  type="button"
                  className="av-btn av-btn-primary"
                  data-testid="atlas-map-add-source"
                  onClick={() => requestAddSource("menu")}
                >
                  Add source
                </button>
              )}
            </div>
          </div>
        ) : !webglSupported ? null : graphData.nodes.length === 0 ? (
          !listView && (
            <div className="av-map-message">
              <div className="atlas-empty">
                <p className="atlas-help">No sources match this filter.</p>
                <button
                  type="button"
                  className="av-btn"
                  data-testid="atlas-map-show-all"
                  onClick={showEverything}
                >
                  Show all sources
                </button>
              </div>
            </div>
          )
        ) : (
          <div
            className="av-graph-canvas-host"
            style={{ visibility: listView ? "hidden" : undefined }}
          >
            <div
              className="av-map-labels"
              ref={labelLayer}
              aria-hidden="true"
            />
            <div
              className="av-map-labels av-map-reasons"
              ref={reasonLayer}
              aria-hidden="true"
              onClick={(e) => {
                const { pair } = e.target.dataset;
                if (pair) openPair(pair);
              }}
            />
            <ForceGraph3D
              controlType="orbit"
              ref={fgRef}
              width={dimensions.width}
              height={dimensions.height}
              graphData={rendered}
              enableNodeDrag={!discovery}
              backgroundColor="rgba(0,0,0,0)"
              showNavInfo={false}
              rendererConfig={{
                antialias: true,
                powerPreference: "low-power",
                alpha: true,
              }}
              warmupTicks={24}
              cooldownTicks={55}
              cooldownTime={1800}
              d3AlphaDecay={0.038}
              d3VelocityDecay={0.34}
              onEngineStop={handleEngineStop}
              nodeThreeObject={buildNodeObject}
              nodeLabel={nodeTooltip}
              linkThreeObject={buildLink}
              linkPositionUpdate={positionLink}
              onNodeClick={(node) => focusNode(node)}
              onNodeHover={(node) => {
                setHoveredNodeId(node?.id || null);
                if (containerRef.current) {
                  containerRef.current.style.cursor = node ? "pointer" : "grab";
                }
              }}
              onBackgroundClick={(event) => {
                const line = lineUnder(event);
                if (line) return openPair(line.id);
                setSelectedNodeId(null);
                setSelectedPairId(null);
                setLinkPanel(null);
                wakeForInteraction(800);
              }}
            />
          </div>
        )}

        {/* Single-node or Eco status pill bottom-left */}
        {!listView && !loading && !error && graphData.nodes.length > 0 && (
          <div
            className="av-graph-status-pill"
            hidden={discovery && !selectedNode}
          >
            {selectedNode ? (
              <span>
                {selectedConnections.length}{" "}
                {selectedConnections.length === 1 ? "link" : "links"} &middot;
                Esc closes the details
              </span>
            ) : graphData.nodes.length === 1 ? (
              <span>1 source here. Links appear between two or more.</span>
            ) : saysWhy ? (
              <span>
                {graphData.links.length === 0
                  ? "No links here. No line is better than a guess."
                  : allPairs > pairs.length
                    ? `The strongest ${pairs.length} of ${allPairs} links. All links has the rest.`
                    : "Select a line to see why two items are linked"}
              </span>
            ) : graphData.links.length === 0 ? (
              <span>
                No links at {threshold.toFixed(2)}. Lower Link strength under
                More to see more links.
              </span>
            ) : (
              <span>
                {autoOrbit
                  ? "Turning slowly · drag or scroll to stop"
                  : "Drag to turn · scroll to zoom · select a source for details"}
              </span>
            )}
          </div>
        )}

        {canSayWhy && removed && (
          <div className="av-reason-undo" role="status">
            <span dir="auto">{removed.error ?? removedText(removed.name)}</span>
            <button
              type="button"
              className="av-btn"
              data-testid="atlas-map-link-undo"
              onClick={undoRemove}
            >
              Undo
            </button>
            <button
              type="button"
              className="av-btn av-btn-icon"
              aria-label="Close this message"
              onClick={() => setRemoved(null)}
            >
              ✕
            </button>
          </div>
        )}
        {selectedPair && (
          <LinkCard
            key={selectedPair.id}
            pair={selectedPair}
            nodeOf={nodeOf}
            colorOf={(node) => typeColors[node.group] || typeColors.other}
            onOpen={openSide}
            onRemove={removeReason}
            onClose={() => setSelectedPairId(null)}
          />
        )}
        {saysWhy && linkPanel === "list" && (
          <LinksList
            key={linkMode}
            links={reasons.links}
            everywhere={reasons.everywhere}
            mode={linkMode}
            only={onlyName?.key}
            nodeOf={nodeOf}
            onOnly={setOnlyName}
            onPick={(a, b) => openPair([a.id, b.id].sort().join("|"))}
            onMake={() => openPanel("make")}
            onClose={() => setLinkPanel(null)}
          />
        )}
        {saysWhy && linkPanel && linkPanel !== "list" && (
          <LinkMaker
            key={linkPanel}
            nodes={sourceGraph.nodes.filter((n) => n.docId)}
            from={linkPanel === "make" ? "" : linkPanel}
            mode={linkMode}
            onSave={saveLink}
            onClose={() => setLinkPanel(null)}
          />
        )}

        {/* Spring-Eased Slide-In Node Detail Inspector Card */}
        {selectedNode && (
          <aside
            key={selectedNode.id}
            className="av-node-card"
            aria-label="Selected document details"
          >
            <div className="av-node-card-head">
              <div style={{ minWidth: 0 }}>
                <div className="av-node-card-title-row">
                  <span
                    className="av-dot"
                    style={{
                      background: selectedNode.color,
                      boxShadow: `0 0 8px ${selectedNode.color}`,
                    }}
                  />
                  <div className="av-node-card-title" dir="auto">
                    {selectedNode.label}
                  </div>
                </div>
                <div className="av-card-meta-row" style={{ marginTop: 6 }}>
                  <span
                    className={`av-badge ${sourceType(selectedNode.kind).cls}`}
                  >
                    {typeLabel(selectedNode.kind)}
                  </span>
                  {selectedNode.pageCount != null &&
                    selectedNode.pageCount > 0 && (
                      <span className="av-badge av-badge-mono">
                        {selectedNode.pageCount}{" "}
                        {selectedNode.pageCount === 1 ? "page" : "pages"}
                      </span>
                    )}
                  {scopeMode === "all" && selectedNode.workspace && (
                    <span className="av-badge av-badge-amber">
                      {nameOf(selectedNode.workspace)}
                    </span>
                  )}
                </div>
              </div>
              <button
                type="button"
                className="av-btn av-btn-icon"
                onClick={() => setSelectedNodeId(null)}
                aria-label="Close detail card"
                title="Close (Esc)"
              >
                ✕
              </button>
            </div>

            <div className="av-node-card-body">
              {discovery && selectedNode.savedMonth && (
                <small>
                  {selectedNode.project} / Saved in{" "}
                  {new Date(
                    2026,
                    selectedNode.savedMonth - 1,
                    1
                  ).toLocaleDateString("en", {
                    month: "long",
                    year: "numeric",
                  })}{" "}
                  (sample)
                </small>
              )}
              {localPoster(selectedNode) && (
                <img
                  className="av-source-poster"
                  src={localPoster(selectedNode)}
                  alt=""
                  onError={(e) => {
                    e.currentTarget.hidden = true;
                  }}
                />
              )}
              {selectedNode.readNotice && (
                <p className="av-node-snippet">{selectedNode.readNotice}</p>
              )}
              {selectedNode.excerpt && (
                <p className="av-node-snippet" dir="auto">
                  {cleanPreviewSnippet(selectedNode.excerpt, 280)}
                </p>
              )}

              <div>
                <div className="av-hud-row" style={{ marginBottom: 6 }}>
                  <span className="av-hud-label">Linked sources</span>
                  <span className="av-badge av-badge-mono">
                    {selectedConnections.length}
                  </span>
                </div>
                {selectedConnections.length === 0 ? (
                  <div style={{ fontSize: 13, color: "var(--av-muted)" }}>
                    {saysWhy
                      ? "No links yet. You can make one yourself."
                      : "No matching links. Reels also need shared topic terms."}
                  </div>
                ) : (
                  <div className="av-neighbors-list">
                    {selectedConnections.map((conn) => {
                      const pct = Math.max(
                        1,
                        Math.min(100, Math.round(conn.weight * 100))
                      );
                      return (
                        <button
                          key={conn.node.id}
                          type="button"
                          className="av-neighbor-btn"
                          onClick={() =>
                            conn.pair
                              ? openPair(conn.pair.id)
                              : focusNode(conn.node)
                          }
                          title={
                            conn.pair
                              ? "See why they are linked"
                              : `Go to ${conn.node.label}`
                          }
                        >
                          <span className="av-neighbor-left">
                            <span
                              className="av-dot"
                              style={{ background: conn.node.color }}
                            />
                            <span className="av-neighbor-name" dir="auto">
                              {conn.node.label}
                              {conn.pair && (
                                <small className="av-reason-why">
                                  {conn.pair.label}
                                </small>
                              )}
                              {conn.shared?.length > 0 && (
                                <small
                                  style={{
                                    display: "block",
                                    color: "var(--av-muted)",
                                    whiteSpace: "normal",
                                    marginTop: 3,
                                  }}
                                >
                                  Shared: {conn.shared.join(" / ")}
                                </small>
                              )}
                            </span>
                          </span>
                          <span className="av-neighbor-right">
                            {conn.pair ? (
                              <span aria-hidden="true">›</span>
                            ) : conn.kind === "citation" ? (
                              <span className="av-badge av-badge-emerald av-badge-mono">
                                Citation
                              </span>
                            ) : (
                              <>
                                <span className="av-sim-bar" aria-hidden="true">
                                  <span
                                    className="av-sim-fill"
                                    style={{ width: `${pct}%` }}
                                  />
                                </span>
                                <span className="av-badge av-badge-mono">
                                  {pct}%
                                </span>
                              </>
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            <div className="av-node-card-foot">
              {selectedNode.workspace && (
                <button
                  type="button"
                  className="av-btn"
                  onClick={() =>
                    onOpenDocument?.(
                      selectedNode.filename || selectedNode.originalFilename,
                      1,
                      selectedNode.workspace,
                      selectedNode.docId
                    )
                  }
                >
                  Open
                </button>
              )}
              {saysWhy && selectedNode.docId && (
                <button
                  type="button"
                  className="av-btn"
                  onClick={() => openPanel(selectedNode.docId)}
                >
                  Link to
                </button>
              )}
              {selectedNode.workspace && (
                <button
                  type="button"
                  className="av-btn av-btn-primary"
                  onClick={() => onAskDocument?.(selectedNode)}
                >
                  Ask
                </button>
              )}
            </div>
          </aside>
        )}
      </section>
    </VisualErrorBoundary>
  );
}

export default AtlasMindmap3D;
