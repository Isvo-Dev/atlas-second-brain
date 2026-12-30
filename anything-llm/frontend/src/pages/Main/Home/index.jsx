import React, {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useContext,
} from "react";
import { PERMISSIONS, userCan } from "@/utils/permissions";
import { useNavigate } from "react-router-dom";
import { flushSync } from "react-dom";
import { isMobile } from "react-device-detect";
import PromptInput, {
  PROMPT_INPUT_EVENT,
  PROMPT_INPUT_ID,
  announceChatForFiles,
  readDraft,
} from "@/components/WorkspaceChat/ChatContainer/PromptInput";
import DnDFileUploaderWrapper, {
  DndUploaderContext,
  DnDFileUploaderProvider,
  ATTACHMENTS_PROCESSED_EVENT,
  MAY_NOT_ATTACH,
  PASTE_ATTACHMENT_EVENT,
  REMOVE_ATTACHMENT_EVENT,
  asAttachments,
  tellNotAdded,
} from "@/components/WorkspaceChat/ChatContainer/DnDWrapper";
import useGreeting from "@/hooks/useGreeting";
import Workspace from "@/models/workspace";
import paths from "@/utils/paths";
import showToast from "@/utils/toast";
import useUser from "@/hooks/useUser";
import { ChatTooltips } from "@/components/WorkspaceChat/ChatContainer/ChatTooltips";
import { ChatSidebarProvider } from "@/components/WorkspaceChat/ChatContainer/ChatSidebar";
import { THREAD_FORK_EVENT } from "@/components/Sidebar/ActiveWorkspaces/ThreadContainer";
import {
  addToPromptInputDraft,
  clearPromptInputDraft,
  movePromptInputDraft,
} from "@/hooks/usePromptInputStorage";
import {
  HOME_DRAFT_SESSION,
  getSessionReasoningEffort,
  setSessionReasoningEffort,
} from "@/utils/chat/reasoningEffort";
import MemoriesSidebar from "@/components/WorkspaceChat/ChatContainer/MemoriesSidebar";
import { rememberHomePage } from "@/utils/lastWorkspaceThread";
import { useAtlas } from "@/atlas/AtlasContext";
import { ensureGeneralChat, openGeneralMap } from "@/atlas/generalChat";
import { GENERAL_CHAT_SLUG } from "@/atlas/chatScope.mjs";
import { HOME_CHAT, moveChoice } from "@/atlas/generalScope.mjs";
import useGeneralScope from "@/atlas/useGeneralScope";
import GeneralScopeBar from "@/atlas/GeneralScopeBar";
import SetupNotice from "@/atlas/SetupNotice";
import { notMoved } from "@/atlas/temporary/opening.mjs";
import { savePendingMessage } from "@/atlas/pendingMessage.mjs";
import "@/atlas/chat.css";
import "@/atlas/shell.css";

const START_FAILED = "Could not start a new chat. Try again.";
const ALREADY_SENDING =
  "Your question is already being sent. Add the file in its chat.";

/** A new normal chat. It is made when the first message or file is sent. */
export default function Home() {
  const { user } = useUser();
  const [workspace, setWorkspace] = useState(null);
  const [threadSlug, setThreadSlug] = useState(null);
  const [workspaceLoading, setWorkspaceLoading] = useState(true);
  const [dragging, setDragging] = useState(false);
  const startingRef = useRef(false);
  // Files that wait for their chat, as the message box shows them until then.
  const pendingFilesRef = useRef([]);
  const [pendingFiles, setShownFiles] = useState([]);
  function setPendingFiles(files) {
    pendingFilesRef.current = files;
    setShownFiles(files);
  }
  const sendingRef = useRef(false);
  const madeChatRef = useRef(false);

  useEffect(() => {
    rememberHomePage();
    async function init() {
      const ws = await ensureGeneralChat();
      if (ws) {
        const { showAgentCommand } = await Workspace.agentCommandAvailable(
          ws.slug
        );
        setWorkspace({ ...ws, showAgentCommand });
      }
      setWorkspaceLoading(false);
    }
    init();
  }, []);

  const shownRef = useRef(false);
  useLayoutEffect(() => {
    shownRef.current = true;
    return () => {
      shownRef.current = false;
    };
  }, []);

  // When the chat for the files is there, hand them over
  useEffect(() => {
    if (!workspace || !threadSlug) return;
    const files = pendingFilesRef.current.map(({ file }) => file);
    pendingFilesRef.current = [];
    window.dispatchEvent(
      files.length
        ? new CustomEvent(PASTE_ATTACHMENT_EVENT, { detail: { files } })
        : new CustomEvent(ATTACHMENTS_PROCESSED_EVENT)
    );
  }, [workspace, threadSlug]);

  useEffect(() => {
    if (threadSlug) return;
    const handleRemove = ({ detail }) =>
      setPendingFiles(
        pendingFilesRef.current.filter(({ uid }) => uid !== detail.uid)
      );
    window.addEventListener(REMOVE_ATTACHMENT_EVENT, handleRemove);
    return () =>
      window.removeEventListener(REMOVE_ATTACHMENT_EVENT, handleRemove);
  }, [threadSlug]);

  /** Files need a chat to be uploaded into, so the first ones create it. */
  async function startWithFiles(files) {
    if (!files.length) return;
    if (!userCan(user, PERMISSIONS.documentsAttach)) {
      showToast(MAY_NOT_ATTACH, "error", { clear: true });
      return;
    }
    // The list of files comes a little later than the drop. Their chat can be open by then.
    if (madeChatRef.current) {
      window.dispatchEvent(
        new CustomEvent(PASTE_ATTACHMENT_EVENT, { detail: { files } })
      );
      return;
    }
    if (sendingRef.current) {
      showToast(ALREADY_SENDING, "info", { clear: true });
      return;
    }
    setPendingFiles([...pendingFilesRef.current, ...asAttachments(files)]);
    if (startingRef.current) return;
    startingRef.current = true;
    // Until its files have a chat, the draft of Home has the key of the workspace.
    const page = { from: workspace?.slug, isShown: () => shownRef.current };
    const own = await notMoved(pendingFilesRef.current, page);
    if (!shownRef.current) return tellNotAdded(own.map(({ file }) => file));
    if (own.length === 0) {
      startingRef.current = false;
      return;
    }

    const ws = workspace ?? (await ensureGeneralChat());
    const { thread } = ws ? await Workspace.threads.new(ws.slug) : {};
    if (!thread) {
      startingRef.current = false;
      setPendingFiles([]);
      showToast(START_FAILED, "error", { clear: true });
      return;
    }

    const waiting = pendingFilesRef.current;
    const left = await notMoved(waiting, page);
    if (left.length < waiting.length) {
      tellNotAdded(left.map(({ file }) => file));
      return;
    }

    // Home was left meanwhile. The message box on the page is another chat's,
    // and Home keeps its own draft.
    if (!shownRef.current || sendingRef.current) {
      tellNotAdded(pendingFilesRef.current.map(({ file }) => file));
      return;
    }

    // The message box reads its text again under the key of the new chat, so
    // the unsent draft has to be there first.
    movePromptInputDraft({
      from: ws.slug,
      to: thread.slug,
      value: readDraft(),
    });
    announceChatForFiles(thread.slug);
    // At once, or what is typed before the new message box comes is lost.
    flushSync(() => {
      setWorkspace(ws);
      setThreadSlug(thread.slug);
    });
    madeChatRef.current = true;
    window.dispatchEvent(new CustomEvent(THREAD_FORK_EVENT));
  }

  // Handle paste events when no thread exists yet
  useEffect(() => {
    if (threadSlug) return;
    const handlePaste = (e) => startWithFiles(e.detail?.files ?? []);

    window.addEventListener(PASTE_ATTACHMENT_EVENT, handlePaste);
    return () =>
      window.removeEventListener(PASTE_ATTACHMENT_EVENT, handlePaste);
  }, [workspace, threadSlug]);

  if (workspaceLoading) return <EmptyPanel />;

  if (!workspace && !userCan(user, PERMISSIONS.workspacesCreate)) {
    return (
      <EmptyPanel>
        <p className="atlas-help">
          New chats are not set up for your account yet. Open a workspace, or
          ask the person who manages Atlas.
        </p>
      </EmptyPanel>
    );
  }

  if (workspace && threadSlug) {
    return (
      <DnDFileUploaderProvider workspace={workspace} threadSlug={threadSlug}>
        <HomeContent
          workspace={workspace}
          threadSlug={threadSlug}
          sendingRef={sendingRef}
        />
      </DnDFileUploaderProvider>
    );
  }

  return (
    <DndUploaderContext.Provider
      value={{
        files: pendingFiles,
        dragging,
        setDragging,
        onDrop: (files) => {
          setDragging(false);
          startWithFiles(files);
        },
        parseAttachments: () => [],
      }}
    >
      <HomeContent
        workspace={workspace}
        threadSlug={null}
        sendingRef={sendingRef}
      />
    </DndUploaderContext.Provider>
  );
}

function HomeContent({ workspace, threadSlug, sendingRef }) {
  const greeting = useGreeting();
  const navigate = useNavigate();
  const { setWorkspaceView } = useAtlas();
  const [loading, setLoading] = useState(false);
  const { files, parseAttachments } = useContext(DndUploaderContext);
  const scope = useGeneralScope({
    enabled: !workspace || workspace.slug === GENERAL_CHAT_SLUG,
    chat: HOME_CHAT,
  });

  const shownRef = useRef(false);
  useLayoutEffect(() => {
    shownRef.current = true;
    return () => {
      shownRef.current = false;
    };
  }, []);

  /** The chat to send in. One made here takes over the picked effort. */
  async function findOrCreateThread(workspaceSlug) {
    if (threadSlug) return threadSlug;
    const { thread } = await Workspace.threads.new(workspaceSlug);
    if (!thread) return null;
    setSessionReasoningEffort(
      workspaceSlug,
      thread.slug,
      getSessionReasoningEffort(workspaceSlug, HOME_DRAFT_SESSION)
    );
    setSessionReasoningEffort(workspaceSlug, HOME_DRAFT_SESSION, null);
    return thread.slug;
  }

  async function submitMessage(message, attachments = []) {
    if (!message || loading) return;
    setLoading(true);
    sendingRef.current = true;
    try {
      const target = workspace ?? (await ensureGeneralChat());
      const targetThread = target && (await findOrCreateThread(target.slug));
      if (!targetThread) {
        showToast(START_FAILED, "error", { clear: true });
        setLoading(false);
        sendingRef.current = false;
        return;
      }

      moveChoice(HOME_CHAT, targetThread);
      savePendingMessage(
        () => sessionStorage,
        { workspace: target.slug, thread: targetThread },
        { message, attachments }
      );

      // The message is sent by the chat it opens -
      // drop the local draft so the sent text cannot be restored later.
      clearPromptInputDraft(threadSlug ?? target.slug);

      // The workspace may have been left on Shelf or 3D Map.
      setWorkspaceView("chat");
      // A voice conversation goes on there, unless the person left this page meanwhile.
      navigate(paths.workspace.thread(target.slug, targetThread), {
        state: { fromShownPage: shownRef.current },
      });
    } catch (error) {
      console.error("Error submitting message:", error);
      showToast("Your message could not be sent. Try again.", "error");
      setLoading(false);
      sendingRef.current = false;
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    const currentMessage =
      document.getElementById(PROMPT_INPUT_ID)?.value?.trim() || "";
    await submitMessage(currentMessage, parseAttachments());
  }

  function sendCommand({
    text = "",
    autoSubmit = false,
    writeMode = "replace",
    spoken = null,
  }) {
    // Dictation can finish after Home left the page. The message box is another chat's by then.
    if (!shownRef.current) {
      if (writeMode === "append" || spoken !== null)
        addToPromptInputDraft(threadSlug ?? workspace?.slug, spoken ?? text);
      return;
    }
    if (autoSubmit) {
      if (writeMode === "append") {
        const currentText =
          document.getElementById(PROMPT_INPUT_ID)?.value ?? "";
        text = currentText + text;
      }
      if (!text.trim()) return;
      submitMessage(text.trim());
      return;
    }
    window.dispatchEvent(
      new CustomEvent(PROMPT_INPUT_EVENT, {
        detail: { messageContent: text, writeMode },
      })
    );
  }

  return (
    <ChatSidebarProvider>
      <div
        style={{ height: isMobile ? "100%" : "calc(100% - 32px)" }}
        className="atlas-home relative flex min-w-0 md:ml-[2px] md:mr-[16px] md:my-[16px] w-full h-full z-[2]"
      >
        <main className="atlas-shell-panel flex-1 min-w-0 transition-all duration-500 relative md:rounded-[16px] bg-zinc-900 light:bg-white w-full h-full overflow-hidden border-none light:border-solid light:border light:border-theme-modal-border flex flex-col">
          <GeneralScopeBar
            scope={scope}
            onToggleMap={workspace ? () => openGeneralMap(navigate) : undefined}
          />
          <SetupNotice />
          <div className="relative flex-1 min-h-0 w-full overflow-hidden">
            <div className="atlas-view-stage">
              <DnDFileUploaderWrapper>
                <div className="atlas-start flex flex-col h-full w-full items-center">
                  <div className="flex flex-col items-center w-full max-w-[750px]">
                    <h1 className="atlas-page-title atlas-start-title">
                      {greeting}
                    </h1>
                    <PromptInput
                      workspace={workspace}
                      submit={handleSubmit}
                      isStreaming={loading}
                      sendCommand={sendCommand}
                      attachments={files}
                      centered={true}
                      workspaceSlug={workspace?.slug}
                      threadSlug={threadSlug}
                      reasoningSessionSlug={threadSlug ?? HOME_DRAFT_SESSION}
                      placeholder={null}
                    />
                  </div>
                </div>
              </DnDFileUploaderWrapper>
              <ChatTooltips />
            </div>
          </div>
        </main>
        <MemoriesSidebar workspace={workspace} />
      </div>
    </ChatSidebarProvider>
  );
}

/** The panel while the chat is being prepared, or when there can be none. */
function EmptyPanel({ children = null }) {
  return (
    <div
      style={{ height: isMobile ? "100%" : "calc(100% - 32px)" }}
      className="atlas-home transition-all duration-500 relative md:ml-[2px] md:mr-[16px] md:my-[16px] md:rounded-[16px] bg-zinc-900 light:bg-white w-full h-full overflow-hidden flex items-center justify-center p-6 text-center"
    >
      {children}
    </div>
  );
}
