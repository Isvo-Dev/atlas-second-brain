import React, { useEffect, useMemo, useRef, useState } from "react";
import { useMatch, useNavigate } from "react-router-dom";
import {
  MagnifyingGlass,
  Sparkle,
  ShieldCheck,
  ShieldWarning,
  GlobeHemisphereWest,
  ChatCircleText,
  SquaresFour,
  CubeTransparent,
  UsersThree,
  ChartBar,
  Waveform,
  Crosshair,
  Rss,
  HardDrives,
  GearSix,
  Palette,
  Sun,
  Moon,
  FileText,
  FolderSimple,
  X,
} from "@phosphor-icons/react";
import System from "@/models/system";
import Workspace from "@/models/workspace";
import paths from "@/utils/paths";
import showToast from "@/utils/toast";
import { useThemeContext } from "@/ThemeContext";
import AtlasAPI from "./api";
import { useAtlas } from "./AtlasContext";
import { openGeneralMap, openOrCreateGeneralChat } from "./generalChat";
import { ATLAS_MODEL_CHANGED_EVENT } from "./AtlasChatBar";
import { CHOOSE_OPENAI_EVENT } from "./events";
import { searchLists } from "./chatList.mjs";
import { choiceText, modelChoice, modelName } from "./modelChoice.mjs";
import { GENERAL_CHAT_SLUG, splitWorkspaces } from "./chatScope.mjs";
import {
  filterActions,
  findSources,
  groupItems,
  loadRecentPlaces,
  nextId,
  rememberPlace,
  startItems,
} from "./paletteItems.mjs";
import { extractDocList, prettyTitle } from "./visuals/utils";
import "./palette.css";

// The same title the Shelf shows.
const titleOf = (doc) =>
  prettyTitle(doc.title, doc.originalFilename || doc.filename);

// Long enough that a word is not searched for letter by letter.
const SEARCH_WAIT_MS = 250;
const CHAT_LIMIT = 8;
// The server looks for nothing shorter.
const CHAT_LETTERS = 3;

const storage = () => window.localStorage;

const VIEW_ICONS = {
  chat: ChatCircleText,
  shelf: SquaresFour,
  graph3d: CubeTransparent,
  meetings: UsersThree,
};

export default function AtlasCommandPalette() {
  const navigate = useNavigate();
  const slug = useMatch("/workspace/:slug/*")?.params?.slug;
  const { theme: colorScheme, setTheme: setColorScheme } =
    useThemeContext() || {};
  const {
    appearance,
    setAppearance,
    workspaceView,
    setWorkspaceView,
    setFeedbackMode,
    voiceOffered,
    setVoiceModeOpen,
    setAnalystOpen,
    docsMetaBySlug,
    refreshWorkspaceDocsMeta,
    openPdfPage,
  } = useAtlas();

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  // Kept by id, so sources that load late do not move the choice.
  const [activeId, setActiveId] = useState(null);
  const [workspaces, setWorkspaces] = useState([]);
  const [places, setPlaces] = useState([]);
  // The chats found, with the words they were found for.
  const [found, setFound] = useState({ words: "", chats: [] });
  const inputRef = useRef(null);
  const activeRef = useRef(null);
  const openerRef = useRef(null);

  useEffect(() => {
    rememberPlace(storage, { slug, view: workspaceView });
  }, [slug, workspaceView]);

  function close() {
    setOpen(false);
    openerRef.current?.focus?.();
  }

  // Global Ctrl+K / Cmd+K toggle (capture phase so stock sidebar search doesn't steal focus)
  useEffect(() => {
    function onKeyDown(e) {
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        e.key.toLowerCase() === "k"
      ) {
        e.preventDefault();
        e.stopPropagation();
        if (open) close();
        else setOpen(true);
      } else if (e.key === "Escape" && open) {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    openerRef.current = document.activeElement;
    setQuery("");
    setActiveId(null);
    setPlaces(loadRecentPlaces(storage));
    // At once: letters typed right after Ctrl+K belong in the search box.
    inputRef.current?.focus();
    Workspace.all()
      .then((list) => setWorkspaces(Array.isArray(list) ? list : []))
      .catch(() => {});
  }, [open]);

  const typed = query.trim();
  const searchChats = typed.length >= CHAT_LETTERS;

  useEffect(() => {
    if (!open || !searchChats) return;
    let left = false;
    const timer = setTimeout(async () => {
      const result = await Workspace.searchWorkspaceOrThread(typed).catch(
        () => null
      );
      if (left) return;
      const { chats } = searchLists({ threads: result?.threads ?? [] });
      setFound({ words: typed, chats: chats.slice(0, CHAT_LIMIT) });
    }, SEARCH_WAIT_MS);
    return () => {
      left = true;
      clearTimeout(timer);
    };
  }, [open, typed, searchChats]);

  const openMeta = slug ? docsMetaBySlug?.[slug] : undefined;
  const needsSources = Boolean(open && slug && !openMeta?.updatedAt);

  useEffect(() => {
    if (needsSources) refreshWorkspaceDocsMeta(slug);
  }, [needsSources, slug, refreshWorkspaceDocsMeta]);

  function openPlace(placeSlug, view) {
    setWorkspaceView(view);
    navigate(paths.workspace.chat(placeSlug));
  }

  const quickSwitchModel = async (modeId) => {
    // An open chat has the model menu, which first says what goes to OpenAI.
    const ask = new Event(CHOOSE_OPENAI_EVENT, { cancelable: true });
    if (modeId === "openai-oauth" && !window.dispatchEvent(ask)) return;
    try {
      const [recs, system] = await Promise.all([
        AtlasAPI.getSetupRecommendations(),
        System.keys().catch(() => null),
      ]);
      const opt = (recs?.options || []).find((o) => o.id === modeId);
      const choice = modelChoice(opt, recs, system);
      if (choice.inUse && !choice.missing.length && !opt.cloud) {
        showToast(`${modelName(choice.model)} is already in use.`, "info");
        return;
      }
      if (
        modeId === "openai-oauth" &&
        !recs?.currentSetup?.openaiKeyConfigured
      ) {
        showToast(
          "Add your OpenAI API key in Models or the chat bar switcher.",
          "info"
        );
        navigate(paths.settings.atlas("models"));
        return;
      }
      if (modeId !== "openai-oauth" && choice.missing.length) {
        showToast(
          `${choice.missing.join(" and ")} must be installed first. Opening Model settings.`,
          "info"
        );
        navigate(paths.settings.atlas("models"));
        return;
      }
      const payload = {
        modelMode: modeId,
        hardwareProfile: recs?.recommendedProfile || "auto",
      };
      if (modeId === "openai-oauth") {
        payload.openaiAuthMode = "openai-api-key";
        payload.activeModel = recs?.currentSetup?.openaiModel;
      } else if (opt?.chatModel) {
        payload.activeModel = opt.chatModel;
      }
      const res = await AtlasAPI.applyModelProfile(payload);
      window.dispatchEvent(new CustomEvent(ATLAS_MODEL_CHANGED_EVENT));
      showToast(
        `${choiceText(modeId).name} (${modelName(res?.activeModel || payload.activeModel)}) answers from now on.`,
        "success"
      );
    } catch (err) {
      showToast(err?.message || "Could not switch model.", "error");
    }
  };

  // The normal chats live in a workspace that is never shown as one.
  const { general, workspaces: shownWorkspaces } = useMemo(
    () => splitWorkspaces(workspaces),
    [workspaces]
  );
  const inWorkspace = Boolean(
    slug && slug !== GENERAL_CHAT_SLUG && slug !== general?.slug
  );

  const actions = useMemo(() => {
    const workspaceActions = [
      {
        id: "view-chat",
        group: "Go to",
        label: "Chat",
        hint: "Ask about your sources",
        icon: ChatCircleText,
        run: () => setWorkspaceView("chat"),
      },
      {
        id: "view-shelf",
        group: "Go to",
        label: "Shelf",
        hint: "Your sources as cards or a list",
        icon: SquaresFour,
        run: () => setWorkspaceView("shelf"),
      },
      {
        id: "view-3d",
        group: "Go to",
        label: "Map",
        hint: "How your sources connect",
        icon: CubeTransparent,
        run: () => setWorkspaceView("graph3d"),
      },
      {
        id: "view-meetings",
        group: "Go to",
        label: "Meetings",
        hint: "Transcripts, decisions, actions and questions about them",
        icon: UsersThree,
        run: () => setWorkspaceView("meetings"),
      },
      {
        id: "tool-analyst",
        group: "Tools",
        label: "Find patterns",
        hint: "Count, list and compare across your sources",
        icon: ChartBar,
        run: () => setAnalystOpen(true),
      },
    ];

    return [
      {
        id: "quick-general-chat",
        group: "Go to",
        label: "New chat",
        hint: "Everyday questions, and questions to all workspaces",
        icon: Sparkle,
        run: () =>
          openOrCreateGeneralChat({
            navigate,
            setWorkspaceView,
            workspaces,
          }),
      },
      ...(general?.slug === GENERAL_CHAT_SLUG
        ? [
            {
              id: "quick-general-map",
              group: "Go to",
              label: "Map of all workspaces",
              hint: "How the sources of every workspace connect",
              icon: CubeTransparent,
              run: () => openGeneralMap(navigate),
            },
          ]
        : []),
      ...(inWorkspace ? workspaceActions : []),
      ...(voiceOffered
        ? [
            {
              id: "tool-voice",
              group: "Tools",
              label: "Voice conversation",
              hint: "Ctrl+Shift+V",
              icon: Waveform,
              run: () => setVoiceModeOpen((v) => !v),
            },
          ]
        : []),
      {
        id: "tool-following",
        group: "Tools",
        label: "Following",
        hint: "YouTube channels, podcasts and newsletters",
        icon: Rss,
        run: () => navigate("/following"),
      },
      {
        id: "tool-feedback",
        group: "Tools",
        label: "Give feedback",
        hint: "Point at what should change",
        icon: Crosshair,
        run: () => setFeedbackMode(true),
      },
      {
        id: "tool-backup",
        group: "Tools",
        label: "Backup",
        hint: "Saves a copy as a zip file",
        icon: HardDrives,
        run: async () => {
          try {
            const res = await AtlasAPI.exportBackup({
              include_anythingllm_db: true,
            });
            const missing = res?.missing_sources || [];
            if (missing.length)
              showToast(
                `The backup is not complete. Missing: ${missing.join(", ")}`,
                "warning"
              );
            else
              showToast(
                `Backup created: ${res?.backupName || "atlas-backup.zip"}`,
                "success"
              );
          } catch (err) {
            showToast(err?.message || "Backup failed.", "error");
          }
        },
      },
      {
        id: "model-local-qwen",
        group: "Model",
        label: "Use the local model",
        hint: "Text stays on this computer",
        icon: ShieldCheck,
        run: () => quickSwitchModel("local-qwen"),
      },
      {
        id: "model-openai-api",
        group: "Model",
        label: "Use OpenAI",
        hint: "Your question, passages and the earlier chat go to OpenAI",
        icon: GlobeHemisphereWest,
        run: () => quickSwitchModel("openai-oauth"),
      },
      {
        id: "model-local-abliterated",
        group: "Model",
        label: "Use the local model without refusals",
        hint: "Abliterated, text stays on this computer",
        icon: ShieldWarning,
        run: () => quickSwitchModel("local-qwen-abliterated"),
      },
      {
        id: "settings-models",
        group: "Settings",
        label: "Model settings",
        hint: "Choose and install models",
        icon: GearSix,
        run: () => navigate(paths.settings.atlas("models")),
      },
      {
        id: "settings-computer",
        group: "Settings",
        label: "Memory of this computer",
        hint: "How much is free for a local model",
        icon: GearSix,
        run: () => navigate(paths.settings.atlas("models")),
      },
      {
        id: "settings-connectors",
        group: "Settings",
        label: "Connector settings",
        hint: "Cloud folders, Instagram and other AI apps",
        icon: GearSix,
        run: () => navigate(paths.settings.atlas("connectors")),
      },
      {
        id: "theme-observatory",
        group: "Appearance",
        label: "Observatory theme",
        hint: appearance === "observatory" ? "In use" : "",
        icon: Palette,
        run: () => setAppearance("observatory"),
      },
      {
        id: "theme-deep",
        group: "Appearance",
        label: "Deep Field theme",
        hint: appearance === "deep" ? "In use" : "",
        icon: Palette,
        run: () => setAppearance("deep"),
      },
      {
        id: "theme-drafting",
        group: "Appearance",
        label: "Drafting Room theme",
        hint: appearance === "drafting" ? "In use" : "",
        icon: Palette,
        run: () => setAppearance("drafting"),
      },
      {
        id: "theme-ink",
        group: "Appearance",
        label: "Ink theme",
        hint: appearance === "ink" ? "In use" : "",
        icon: Palette,
        run: () => setAppearance("ink"),
      },
      {
        id: "mode-toggle",
        group: "Appearance",
        label:
          colorScheme === "light"
            ? "Switch to dark mode"
            : "Switch to light mode",
        icon: colorScheme === "light" ? Moon : Sun,
        run: () => setColorScheme?.(colorScheme === "light" ? "dark" : "light"),
      },
      ...shownWorkspaces.map((ws) => ({
        id: `ws-${ws.slug}`,
        group: "Workspaces",
        label: ws.name,
        hint: ws.slug === slug ? "Open now" : "",
        icon: FolderSimple,
        run: () => openPlace(ws.slug, "chat"),
      })),
    ];
  }, [
    workspaces,
    shownWorkspaces,
    inWorkspace,
    slug,
    appearance,
    colorScheme,
    navigate,
    setAppearance,
    setColorScheme,
    setWorkspaceView,
    setAnalystOpen,
    voiceOffered,
    setVoiceModeOpen,
    setFeedbackMode,
  ]);

  // Only the open workspace's list is ever handed on.
  const openDocs = useMemo(
    () =>
      slug ? { [slug]: { documents: extractDocList(openMeta, slug) } } : {},
    [openMeta, slug]
  );

  const sources = useMemo(
    () => findSources(openDocs, slug, query, titleOf),
    [openDocs, slug, query]
  );

  const workspaceName =
    shownWorkspaces.find((ws) => ws.slug === slug)?.name || "this workspace";
  const chatsReady = found.words === typed;

  // Once something is typed, sources come first, so Enter opens the best match.
  const listed = typed
    ? [
        ...sources.items.map((item) => ({
          ...item,
          group: `Sources in ${workspaceName}`,
          icon: FileText,
          run: () =>
            openPdfPage(item.slug, item.filename, 1, { docId: item.docId }),
        })),
        ...(chatsReady ? found.chats : []).map((chat) => ({
          id: `chat-${chat.slug}`,
          group: "Chats",
          label: chat.name,
          hint: chat.hint,
          icon: ChatCircleText,
          run: () => {
            setWorkspaceView("chat");
            navigate(paths.workspace.thread(chat.workspaceSlug, chat.slug));
          },
        })),
        ...filterActions(actions, query),
      ]
    : startItems({
        places,
        workspaces,
        here: { slug, view: workspaceView },
      }).map((item) => ({
        ...item,
        hint: item.id === `ws-${slug}` ? "Open now" : "",
        icon: item.group === "Recent" ? VIEW_ICONS[item.view] : FolderSimple,
        run: () => openPlace(item.slug, item.view),
      }));
  const groups = groupItems(listed);
  const items = groups.flatMap((group) => group.items);
  const active = items.find((item) => item.id === activeId) || items[0];

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest" });
  }, [active?.id]);

  if (!open) return null;

  let note = "";
  if (!typed) {
    note = "Type to find more: chats, actions, models, themes and settings.";
  } else if (inWorkspace && !openMeta?.updatedAt) {
    note = openMeta?.error
      ? "The sources could not be loaded. Close this and open it again to retry."
      : "Loading sources...";
  } else if (sources.total > sources.items.length) {
    note = `${sources.items.length} of ${sources.total} sources shown. Type more to narrow the list.`;
  } else if (!searchChats) {
    if (items.length === 0) note = "Type three letters or more to find a chat.";
  } else if (!chatsReady) {
    note = "Looking for chats...";
  } else if (items.length === 0) {
    note = inWorkspace
      ? `No source, chat, action or workspace matches "${typed}".`
      : `No chat, action or workspace matches "${typed}". Open a workspace to find its sources.`;
  }

  function runItem(item) {
    if (!item) return;
    // Focus goes back first, so what opens next can return it there too.
    close();
    item.run?.();
  }

  function handleInputKeyDown(e) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveId(nextId(items, active?.id, 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveId(nextId(items, active?.id, -1));
    } else if (e.key === "Enter" && active) {
      e.preventDefault();
      runItem(active);
    }
  }

  // File names can hold spaces, which an element id cannot.
  const optionId = (item) => `atlas-palette-option-${items.indexOf(item)}`;

  return (
    <div
      className="atlas-modal-backdrop atlas-palette-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Search"
      data-testid="atlas-command-palette"
      onClick={close}
    >
      <div
        className="atlas-modal-dialog atlas-palette"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="atlas-modal-header">
          <MagnifyingGlass size={16} className="atlas-palette-search-icon" />
          <input
            ref={inputRef}
            type="text"
            className="atlas-input atlas-palette-input"
            placeholder={
              inWorkspace
                ? "Find a source, a chat, an action or a workspace"
                : "Find a chat, an action or a workspace"
            }
            role="combobox"
            aria-label="Search Atlas"
            aria-autocomplete="list"
            aria-expanded={items.length > 0}
            aria-controls="atlas-palette-list"
            aria-activedescendant={active ? optionId(active) : undefined}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveId(null);
            }}
            onKeyDown={handleInputKeyDown}
          />
          <button
            type="button"
            className="atlas-btn atlas-btn-quiet"
            onClick={close}
            aria-label="Close search"
          >
            <X size={16} />
          </button>
        </div>

        <div className="atlas-modal-body">
          <p
            className="atlas-help atlas-palette-note"
            role="status"
            data-testid="atlas-palette-note"
          >
            {note}
          </p>
          <div
            id="atlas-palette-list"
            className="atlas-palette-list"
            role="listbox"
            aria-label="Results"
          >
            {groups.map((group, idx) => (
              <div
                key={group.heading}
                role="group"
                aria-labelledby={`atlas-palette-heading-${idx}`}
              >
                <div
                  id={`atlas-palette-heading-${idx}`}
                  className="atlas-meta atlas-palette-heading"
                >
                  {group.heading}
                </div>
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const selected = item === active;
                  return (
                    <button
                      key={item.id}
                      ref={selected ? activeRef : null}
                      id={optionId(item)}
                      type="button"
                      role="option"
                      tabIndex={-1}
                      aria-selected={selected}
                      className="atlas-menu-item atlas-palette-option"
                      // Not onMouseEnter: scrolling with the arrow keys would
                      // then hand the choice to the line under the mouse.
                      onMouseMove={() => setActiveId(item.id)}
                      onClick={() => runItem(item)}
                    >
                      <Icon size={16} />
                      <span className="atlas-palette-option-text">
                        <span>{item.label}</span>
                        {item.hint && (
                          <span className="atlas-meta">{item.hint}</span>
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>

        <div
          className="atlas-modal-footer atlas-meta atlas-palette-keys"
          data-testid="atlas-palette-keys"
        >
          <span>
            <kbd>Arrow keys</kbd> move
          </span>
          <span>
            <kbd>Enter</kbd> opens
          </span>
          <span>
            <kbd>Escape</kbd> closes
          </span>
        </div>
      </div>
    </div>
  );
}
