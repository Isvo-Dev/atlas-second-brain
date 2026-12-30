import AtlasMark from "./AtlasMark";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { paintBackdrop, appearancePreview } from "./visuals/mapBackdrop";
import AtlasAPI, { DEFAULT_ATLAS_CONFIG } from "./api";
import { cleanUpTemporaryChats } from "./temporary";

const HARDWARE_POLL_MS = 15_000;

const AtlasContext = createContext(null);

function mergeConfig(prev, incoming) {
  const base = prev || DEFAULT_ATLAS_CONFIG;
  if (!incoming || typeof incoming !== "object") return base;
  return {
    ...DEFAULT_ATLAS_CONFIG,
    ...base,
    ...incoming,
    features: {
      ...DEFAULT_ATLAS_CONFIG.features,
      ...(base.features || {}),
      ...(incoming.features || {}),
    },
    workspaceCloudMcp: {
      ...(DEFAULT_ATLAS_CONFIG.workspaceCloudMcp || {}),
      ...(base.workspaceCloudMcp || {}),
      ...(incoming.workspaceCloudMcp || {}),
    },
    services: incoming.services || base.services || null,
  };
}

const styles = [
  ["observatory", "Observatory"],
  ["deep", "Deep Field"],
  ["drafting", "Drafting Room"],
  ["ink", "Ink"],
];
const themeKey = "atlas.appearance.v1";

// Chats of windows that closed without ending them. Once for each start.
let cleanedUp = false;
function cleanUpOnce() {
  if (cleanedUp) return;
  cleanedUp = true;
  cleanUpTemporaryChats();
}

export function AtlasProvider({ children }) {
  useEffect(cleanUpOnce, []);

  const [config, setConfig] = useState(DEFAULT_ATLAS_CONFIG);
  const [configLoaded, setConfigLoaded] = useState(false);
  const [hardware, setHardware] = useState(null);
  const [hardwareError, setHardwareError] = useState(null);

  // Active view inside WorkspaceChat: "chat" | "shelf" | "graph3d" | "meetings"
  const [workspaceView, setWorkspaceView] = useState("chat");

  // Global Atlas interactive overlays (4-button footer & workspace tools)
  const [feedbackMode, setFeedbackMode] = useState(false);
  const [voiceModeOpen, setVoiceModeOpen] = useState(false);
  const [analystOpen, setAnalystOpen] = useState(false);

  // Shared PDF/Video/Note slide-over drawer state
  const [pdfDrawer, setPdfDrawer] = useState({
    open: false,
    workspaceSlug: null,
    filename: null,
    initialPage: 1,
    moment: null,
  });

  // Side-by-side Live Artifact Pane state (HTML/SVG/Markdown preview + Graduate to Vault)
  const [artifact, setArtifact] = useState({
    open: false,
    workspaceSlug: null,
    chatId: null,
    question: "",
    content: "",
    sources: [],
  });

  // Per-workspace documents-meta cache: { [slug]: { documents: [], loading, error, updatedAt } }
  const [docsMetaBySlug, setDocsMetaBySlug] = useState({});
  const docsInflightRef = useRef({});

  const [appearance, setAppearance] = useState(() => {
    try {
      const value = localStorage.getItem(themeKey);
      if (styles.some(([key]) => key === value)) return value;
    } catch {
      /* Device storage may be disabled. */
    }
    return "observatory";
  });
  useEffect(() => {
    document.documentElement.dataset.appearance = appearance;
    document.documentElement.style.setProperty(
      "--atlas-scenery",
      paintBackdrop(appearance)
    );
    try {
      localStorage.setItem(themeKey, appearance);
    } catch {
      /* Session only */
    }
    return () => {
      delete document.documentElement.dataset.appearance;
      document.documentElement.style.removeProperty("--atlas-scenery");
    };
  }, [appearance]);

  // Sync theme & density attributes onto <html>
  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute("data-atlas-theme", config.theme || "linear-studio");
    root.setAttribute("data-atlas-density", config.density || "compact");
  }, [config.theme, config.density]);

  // Initial config load
  const refreshConfig = useCallback(async () => {
    try {
      const remote = await AtlasAPI.getConfig();
      setConfig((prev) => mergeConfig(prev, remote));
    } catch {
      // Backend may be booting or offline; keep safe defaults.
    } finally {
      setConfigLoaded(true);
    }
  }, []);

  useEffect(() => {
    refreshConfig();
  }, [refreshConfig]);

  // Update & persist config via PUT /api/atlas/config
  const updateConfig = useCallback(async (patch) => {
    setConfig((prev) => mergeConfig(prev, patch));
    try {
      const saved = await AtlasAPI.updateConfig(patch);
      if (saved && typeof saved === "object") {
        setConfig((prev) => mergeConfig(prev, saved));
      }
      return { ok: true, config: saved };
    } catch (err) {
      return { ok: false, error: err?.message || "Failed to save config" };
    }
  }, []);

  const setShowRawSettings = useCallback(
    async (showRaw) => {
      const next = Boolean(showRaw);
      return updateConfig({
        showRawSettings: next,
        simplifiedSettings: !next,
      });
    },
    [updateConfig]
  );

  // Calm 15s hardware polling (pauses when tab is hidden)
  const refreshHardware = useCallback(async () => {
    try {
      const sample = await AtlasAPI.getHardware();
      setHardware(sample);
      setHardwareError(null);
      return sample;
    } catch (err) {
      setHardwareError(err?.message || "Hardware endpoint unavailable");
      return null;
    }
  }, []);

  useEffect(() => {
    refreshHardware();
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      refreshHardware();
    }, HARDWARE_POLL_MS);

    const onVisibility = () => {
      if (!document.hidden) refreshHardware();
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [refreshHardware]);

  // Per-workspace documents-meta fetcher
  const refreshWorkspaceDocsMeta = useCallback(async (slug) => {
    if (!slug) return [];
    if (docsInflightRef.current[slug]) {
      return docsInflightRef.current[slug];
    }

    setDocsMetaBySlug((prev) => ({
      ...prev,
      [slug]: {
        ...(prev[slug] || { documents: [] }),
        loading: true,
        error: null,
      },
    }));

    const promise = AtlasAPI.getDocumentsMeta(slug)
      .then((res) => {
        const docs = Array.isArray(res?.documents) ? res.documents : [];
        setDocsMetaBySlug((prev) => ({
          ...prev,
          [slug]: {
            documents: docs,
            loading: false,
            error: null,
            updatedAt: Date.now(),
          },
        }));
        return docs;
      })
      .catch((err) => {
        setDocsMetaBySlug((prev) => ({
          ...prev,
          [slug]: {
            ...(prev[slug] || { documents: [] }),
            loading: false,
            error: err?.message || "Could not load document metadata",
          },
        }));
        return [];
      })
      .finally(() => {
        delete docsInflightRef.current[slug];
      });

    docsInflightRef.current[slug] = promise;
    return promise;
  }, []);

  /**
   * `at` says more about the place: the words of a `passage`, the `second` in
   * a recording, the `report` to go back to, or `showCheck` for a report whose last
   * source check is shown again. Its `docId` says which document it is, because
   * two notes can have one file name.
   */
  const openPdfPage = useCallback(
    (workspaceSlug, filename, pageNumber = 1, at = {}) => {
      if (!workspaceSlug || !filename) return;
      const safePage =
        Number.isFinite(Number(pageNumber)) && Number(pageNumber) >= 1
          ? Math.floor(Number(pageNumber))
          : 1;
      setPdfDrawer({
        open: true,
        workspaceSlug,
        filename,
        initialPage: safePage,
        at,
      });
    },
    []
  );

  const closePdfDrawer = useCallback(() => {
    setPdfDrawer((prev) => ({ ...prev, open: false }));
  }, []);

  const openArtifact = useCallback(
    ({
      workspaceSlug = null,
      chatId = null,
      question = "",
      content = "",
      sources = [],
    } = {}) => {
      if (!content) return;
      setArtifact({
        open: true,
        workspaceSlug,
        chatId,
        question,
        content,
        sources: Array.isArray(sources) ? sources : [],
      });
    },
    []
  );

  const closeArtifact = useCallback(() => {
    setArtifact((prev) => ({ ...prev, open: false }));
  }, []);

  const voiceOffered = config.features?.voice === true;

  const value = useMemo(
    () => ({
      appearance,
      setAppearance,
      config,
      configLoaded,
      refreshConfig,
      updateConfig,
      simplifiedSettings:
        config.simplifiedSettings !== false && !config.showRawSettings,
      showRawSettings: Boolean(config.showRawSettings),
      setShowRawSettings,
      theme: config.theme || "linear-studio",
      density: config.density || "compact",
      showScopeBanner: config.features?.scopeLock !== false,
      hardware,
      hardwareError,
      refreshHardware,
      workspaceView,
      setWorkspaceView,
      feedbackMode,
      setFeedbackMode,
      voiceOffered,
      voiceModeOpen: voiceOffered && voiceModeOpen,
      setVoiceModeOpen,
      analystOpen,
      setAnalystOpen,
      pdfDrawer,
      openPdfPage,
      closePdfDrawer,
      artifact,
      openArtifact,
      closeArtifact,
      docsMetaBySlug,
      refreshWorkspaceDocsMeta,
    }),
    [
      appearance,
      setAppearance,
      config,
      configLoaded,
      refreshConfig,
      updateConfig,
      setShowRawSettings,
      hardware,
      hardwareError,
      refreshHardware,
      workspaceView,
      feedbackMode,
      voiceOffered,
      voiceModeOpen,
      analystOpen,
      pdfDrawer,
      openPdfPage,
      closePdfDrawer,
      artifact,
      openArtifact,
      closeArtifact,
      docsMetaBySlug,
      refreshWorkspaceDocsMeta,
    ]
  );

  return (
    <AtlasContext.Provider value={value}>{children}</AtlasContext.Provider>
  );
}

export function useAtlas() {
  const ctx = useContext(AtlasContext);
  if (!ctx) {
    return {
      config: DEFAULT_ATLAS_CONFIG,
      configLoaded: false,
      refreshConfig: async () => {},
      updateConfig: async () => ({ ok: false }),
      simplifiedSettings: true,
      showRawSettings: false,
      setShowRawSettings: async () => ({ ok: false }),
      theme: "linear-studio",
      density: "compact",
      showScopeBanner: true,
      hardware: null,
      hardwareError: null,
      refreshHardware: async () => null,
      workspaceView: "chat",
      setWorkspaceView: () => {},
      feedbackMode: false,
      setFeedbackMode: () => {},
      voiceOffered: false,
      voiceModeOpen: false,
      setVoiceModeOpen: () => {},
      analystOpen: false,
      setAnalystOpen: () => {},
      pdfDrawer: {
        open: false,
        workspaceSlug: null,
        filename: null,
        initialPage: 1,
      },
      openPdfPage: () => {},
      closePdfDrawer: () => {},
      artifact: {
        open: false,
        workspaceSlug: null,
        question: "",
        content: "",
        sources: [],
      },
      openArtifact: () => {},
      closeArtifact: () => {},
      docsMetaBySlug: {},
      refreshWorkspaceDocsMeta: async () => [],
    };
  }
  return ctx;
}

export function AppearancePicker() {
  const { appearance, setAppearance } = useAtlas();
  return (
    <div className="atlas-worlds" role="group" aria-label="App theme">
      {styles.map(([key, title]) => (
        <button
          type="button"
          key={key}
          aria-pressed={key === appearance}
          onClick={() => setAppearance(key)}
        >
          <span
            data-preview={key}
            aria-hidden="true"
            style={{ backgroundImage: appearancePreview(key) }}
          >
            <AtlasMark theme={key} size={60} />
          </span>
          {title}
        </button>
      ))}
    </div>
  );
}
