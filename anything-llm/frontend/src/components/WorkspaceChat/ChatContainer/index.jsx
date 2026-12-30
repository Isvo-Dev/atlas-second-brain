import {
  useState,
  useEffect,
  useLayoutEffect,
  useContext,
  useRef,
  useCallback,
} from "react";
import ChatHistory from "./ChatHistory";
import { CLEAR_ATTACHMENTS_EVENT, DndUploaderContext } from "./DnDWrapper";
import PromptInput, {
  PROMPT_INPUT_EVENT,
  PROMPT_INPUT_ID,
} from "./PromptInput";
import Workspace from "@/models/workspace";
import handleChat, { ABORT_STREAM_EVENT } from "@/utils/chat";
import { isMobile } from "react-device-detect";
import { SidebarMobileHeader } from "../../Sidebar";
import { useNavigate } from "react-router-dom";
import { Plus } from "@phosphor-icons/react";
import { v4 } from "uuid";
import handleSocketResponse, {
  websocketURI,
  AGENT_SESSION_END,
  AGENT_SESSION_START,
  agentEventLoadingState,
  setAgentSessionActive,
  setAgentSessionSocket,
} from "@/utils/chat/agent";
import DnDFileUploaderWrapper from "./DnDWrapper";
import SpeechRecognition, {
  useSpeechRecognition,
} from "react-speech-recognition";
import { ChatTooltips } from "./ChatTooltips";
import useChatContainerQuickScroll from "@/hooks/useChatContainerQuickScroll";
import {
  addToPromptInputDraft,
  clearPromptInputDraft,
} from "@/hooks/usePromptInputStorage";
import { getSessionReasoningEffort } from "@/utils/chat/reasoningEffort";
import { safeJsonParse } from "@/utils/request";
import useGreeting from "@/hooks/useGreeting";
import showToast from "@/utils/toast";
import paths from "@/utils/paths";
import SuggestedMessages from "@/components/lib/SuggestedMessages";
import ChatSettingsMenu from "./ChatSettingsMenu";
import { ChatSidebarProvider } from "./ChatSidebar";
import SourcesSidebar from "./SourcesSidebar";
import MemoriesSidebar from "./MemoriesSidebar";
import ActiveGenerationGuard from "./ActiveGenerationGuard";
import ScopeBanner from "@/atlas/ScopeBanner";
import GeneralScopeBar from "@/atlas/GeneralScopeBar";
import SetupNotice from "@/atlas/SetupNotice";
import useGeneralScope from "@/atlas/useGeneralScope";
import AtlasArtifactPane from "@/atlas/AtlasArtifactPane";
import { askAbout, takePendingAsk } from "@/atlas/recentSources.mjs";
import {
  hasPendingMessage,
  savePendingMessage,
  takePendingMessage,
} from "@/atlas/pendingMessage.mjs";
import { useAtlas } from "@/atlas/AtlasContext";
import {
  AtlasVisualShelfSlot,
  AtlasMindmap3DSlot,
  MeetingsSlot,
} from "@/atlas/VisualsSlot";
import { GENERAL_CHAT_SLUG, isGeneralChat } from "@/atlas/chatScope.mjs";
import { ASK_SOURCE_EVENT, requestAddSource } from "@/atlas/events";
import useAskedSource from "@/atlas/useAskedSource";
import { splitAttachments, talkSource } from "@/atlas/askedSource.mjs";
import { withReplaced } from "@/atlas/pictures/pictures.mjs";
import { fromMessage, toMessage, useSkills } from "@/atlas/skills";
import { TemporaryBar, useTemporaryChat } from "@/atlas/temporary";
import { isTempThread } from "@/atlas/tempThreads.mjs";
import { isProgress } from "@/atlas/answerProgress/steps.mjs";
import {
  aboutIn,
  isOpeningTemporary,
  markUsed,
  refuseEnter,
} from "@/atlas/temporary/opening.mjs";
import { ASK_PASSAGE_EVENT } from "@/atlas/quote/quote.mjs";
import useQuote from "@/atlas/quote/useQuote";
import "@/atlas/chat.css";

export default function ChatContainer({
  workspace,
  threadSlug = null,
  knownHistory = [],
  switching = false,
}) {
  const navigate = useNavigate();
  const [loadingResponse, setLoadingResponse] = useState(false);
  const [chatHistory, setChatHistory] = useState(knownHistory);
  // The steps of the open question. Not in the history: a change there while an answer is awaited asks again.
  const [progress, setProgress] = useState([]);
  const [socketId, setSocketId] = useState(null);
  const [websocket, setWebsocket] = useState(null);
  const { files, parseAttachments } = useContext(DndUploaderContext);
  const { chatHistoryRef } = useChatContainerQuickScroll();
  const activeThreadSlug = threadSlug;
  // For what finishes late, such as dictation. There is one message box on the page, and after this chat left it is another chat's.
  const pageRef = useRef({ shown: false, switching });
  // While the new chat for a first question is made, a second Enter must not make another one.
  const startingRef = useRef(false);
  const [starting, setStarting] = useState(false);
  useLayoutEffect(() => {
    pageRef.current = { shown: true, switching };
  });
  useLayoutEffect(
    () => () => {
      pageRef.current = { shown: false, switching: false };
    },
    []
  );
  const { workspaceView, setWorkspaceView, openPdfPage, docsMetaBySlug } =
    useAtlas();
  const { skills } = useSkills();
  const asked = useAskedSource(workspace?.slug, activeThreadSlug);
  const temporary = useTemporaryChat({ workspace, threadSlug });
  // The server knows the general chat by its address only.
  const scope = useGeneralScope({
    enabled: workspace?.slug === GENERAL_CHAT_SLUG && !temporary.active,
    chat: activeThreadSlug ?? GENERAL_CHAT_SLUG,
  });
  // A temporary chat has no Shelf or Map to go to, and a normal chat no Shelf or Meetings.
  const view =
    temporary.active ||
    (scope.enabled && ["shelf", "meetings"].includes(workspaceView))
      ? "chat"
      : workspaceView;

  // The Map can show sources of other workspaces, so it says which one.
  const handleOpenDocument = useCallback(
    // `at`: the passage and the time of a link on the Map.
    (filename, page = 1, slug = workspace?.slug, docId = null, at = {}) => {
      if (!slug || !filename) return;
      openPdfPage(slug, filename, page, { ...at, docId });
    },
    [workspace?.slug, openPdfPage]
  );

  const handleAskDocument = useCallback(
    (doc) => {
      const went = askAbout(doc, {
        openSlug: workspace?.slug,
        storage: () => sessionStorage,
        goTo: (slug) => navigate(paths.workspace.chat(slug)),
        place: asked.attach,
      });
      if (went) setWorkspaceView("chat");
    },
    [workspace?.slug, navigate, setWorkspaceView, asked.attach]
  );

  // digest: a talk with one source keeps it after a reload.
  useEffect(() => {
    const source = switching ? null : talkSource(knownHistory);
    if (source && source.workspace === workspace?.slug) asked.attach(source);
  }, [workspace?.slug, activeThreadSlug, switching]);

  // The source window lies above every page, so it asks through an event.
  useEffect(() => {
    function onAsk({ detail: { source } }) {
      if (source.workspace === workspace?.slug) asked.attach(source);
    }
    window.addEventListener(ASK_SOURCE_EVENT, onAsk);
    return () => window.removeEventListener(ASK_SOURCE_EVENT, onAsk);
  }, [workspace?.slug, asked.attach]);

  const isEmpty =
    chatHistory.length === 0 &&
    !hasPendingMessage(() => sessionStorage, {
      workspace: workspace?.slug,
      thread: activeThreadSlug,
    });

  const { listening, resetTranscript } = useSpeechRecognition({
    clearTranscriptOnListen: true,
  });

  /**
   * Emit an update to the state of the prompt input without directly
   * passing a prop in so that it does not re-render constantly.
   * @param {string} messageContent - The message content to set
   * @param {'replace' | 'append'} writeMode - Replace current text or append to existing text (default: replace)
   */
  function setMessageEmit(messageContent = "", writeMode = "replace") {
    if (!pageRef.current.shown) return;
    window.dispatchEvent(
      new CustomEvent(PROMPT_INPUT_EVENT, {
        detail: { messageContent, writeMode },
      })
    );
  }

  const maySend = () => !pageRef.current.switching && !startingRef.current;

  /** What is asked while a temporary chat opens is meant for that chat. The message box says so. */
  function waitsForTemporary() {
    if (!isOpeningTemporary()) return false;
    refuseEnter();
    return true;
  }

  /** The new chat for a first question, or null. It is opened, and sends the question itself. */
  async function startThread(message, attachments) {
    startingRef.current = true;
    setStarting(true);
    const { thread } = await Workspace.threads.new(workspace.slug);
    startingRef.current = false;
    setStarting(false);
    if (!thread) return null;
    savePendingMessage(
      () => sessionStorage,
      { workspace: workspace.slug, thread: thread.slug },
      { message, attachments }
    );
    setMessageEmit("");
    // A voice conversation goes on in the new chat, unless the person left this one meanwhile.
    navigate(paths.workspace.thread(workspace.slug, thread.slug), {
      state: { fromShownPage: pageRef.current.shown },
    });
    return thread;
  }

  /** Words that come after this chat left the page wait in its own draft. Those of a temporary chat are gone with it. */
  function keepAsDraft(text) {
    if (isTempThread(activeThreadSlug)) return;
    addToPromptInputDraft(activeThreadSlug ?? workspace.slug, text);
  }

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (!maySend() || waitsForTemporary()) return false;
    const currentMessage =
      document.getElementById(PROMPT_INPUT_ID)?.value || "";
    if (!currentMessage || asked.source?.status === "failed") return false;
    const attachments = asked.withSource(parseAttachments());
    asked.sent();

    // Clear the localStorage draft for this thread/workspace so that if the
    // PromptInput remounts (empty→chat transition), it won't restore stale text
    clearPromptInputDraft(activeThreadSlug ?? workspace.slug);

    // If we're on a bare workspace route (no thread) and no chats exist yet,
    // create a new thread and navigate to it — mimicking Home page behavior.
    if (!activeThreadSlug && chatHistory.length === 0) {
      if (await startThread(currentMessage, attachments)) return;
      if (!pageRef.current.shown) return keepAsDraft(currentMessage);
    }

    const prevChatHistory = [
      ...chatHistory,
      {
        content: currentMessage,
        role: "user",
        attachments,
      },
      {
        content: "",
        role: "assistant",
        pending: true,
        userMessage: currentMessage,
        attachments,
        animate: true,
      },
    ];

    if (listening) {
      endSTTSession();
    }
    setChatHistory(prevChatHistory);
    setMessageEmit("");
    setLoadingResponse(true);
  };

  function endSTTSession() {
    SpeechRecognition.stopListening();
    resetTranscript();
  }

  const sendCommandRef = useRef(null);

  /**
   * Send a command to the LLM prompt input.
   * @param {Object} options - Arguments to send to the LLM
   * @param {string} options.text - The text to send to the LLM
   * @param {boolean} options.autoSubmit - Determines if the text should be sent immediately or if it should be added to the message state (default: false)
   * @param {Object[]} options.history - The history of the chat prior to this message for overriding the current chat history
   * @param {Object[]} [options.before] - The chat as it was, shown again when no new answer comes
   * @param {Object[import("./DnDWrapper").Attachment]} options.attachments - The attachments to send to the LLM for this message
   * @param {string} [options.spoken] - The new words in a text that also holds the draft, kept when it cannot be sent
   * @param {'replace' | 'append' | 'prepend'} options.writeMode - Replace current text or append to existing text (default: replace)
   * @param {boolean} [options.keepBox] - The text did not come from the message box, so what is typed there stays
   * @returns {void}
   */
  const sendCommand = async ({
    text = "",
    autoSubmit = false,
    history = [],
    before = null,
    attachments = null,
    writeMode = "replace",
    spoken = null,
    keepBox = false,
  } = {}) => {
    if (!pageRef.current.shown) {
      if (autoSubmit || writeMode === "append") keepAsDraft(spoken ?? text);
      return false;
    }
    // An answer that is written again belongs here. The new question in the message box is about to move.
    if (autoSubmit && history.length > 0 && isOpeningTemporary())
      keepBox = true;
    // With keepBox and no history it is a question that was sent before.
    else if (autoSubmit && !keepBox && waitsForTemporary()) {
      // A suggested question. It goes along, unless something is typed already.
      if (!document.getElementById(PROMPT_INPUT_ID)?.value)
        setMessageEmit(text);
      return false;
    }
    // Nothing is sent from a chat that is being left. An answer that is written again has its own history and not the message box.
    if (autoSubmit && !maySend() && history.length === 0) {
      if (writeMode !== "append" && spoken === null) return false;
      text = spoken ?? text;
      writeMode = "append";
      autoSubmit = false;
    }

    // If we are not auto-submitting, we can just emit the text to the prompt input.
    if (!autoSubmit) {
      setMessageEmit(text, writeMode);
      return;
    }

    if (writeMode === "prepend") {
      const currentText = document.getElementById(PROMPT_INPUT_ID)?.value ?? "";
      text = currentText + " " + text;
    }

    // If we are auto-submitting in append mode
    // than we need to update text with whatever is in the prompt input + the text we are sending.
    // @note: `message` will not work here since it is not updated yet.
    // If text is still empty, after this, then we should just return.
    if (writeMode === "append") {
      const currentText = document.getElementById(PROMPT_INPUT_ID)?.value ?? "";
      text = currentText + text;
    }

    if (!text || text === "") return false;
    // A new message takes the attached source along. A message that is sent
    // again brings its own.
    if (!attachments) {
      attachments = asked.withSource();
      asked.sent();
    }

    // If on a bare workspace route with no thread and no chat yet, create a
    // virtual thread and navigate — same as handleSubmit does.
    if (!activeThreadSlug && chatHistory.length === 0 && history.length === 0) {
      if (await startThread(text, attachments)) return;
      if (!pageRef.current.shown) return keepAsDraft(text);
    }

    // Clear the localStorage draft so that if the PromptInput remounts
    // (e.g. /reset causing empty→chat or chat→empty transitions),
    // it won't restore stale text.
    if (!keepBox) clearPromptInputDraft(activeThreadSlug ?? workspace.slug);

    // If we are auto-submitting
    // Then we can replace the current text since this is not accumulating.
    let prevChatHistory;
    if (history.length > 0) {
      // use pre-determined history chain.
      prevChatHistory = [
        ...history,
        {
          content: "",
          role: "assistant",
          pending: true,
          userMessage: text,
          before,
          attachments,
          animate: true,
        },
      ];
    } else {
      prevChatHistory = [
        ...chatHistory,
        {
          content: text,
          role: "user",
          attachments,
        },
        {
          content: "",
          role: "assistant",
          pending: true,
          userMessage: text,
          attachments,
          animate: true,
        },
      ];
    }

    setChatHistory(prevChatHistory);
    if (!keepBox) setMessageEmit("");
    setLoadingResponse(true);
  };

  // The newest of both, for a callback that must stay the same function.
  const latestHistoryRef = useRef(chatHistory);
  useEffect(() => {
    sendCommandRef.current = sendCommand;
    latestHistoryRef.current = chatHistory;
  });

  const regenerateAssistantMessage = useCallback(
    (chatId) => {
      // Drop the whole previous response, not just the reply - agent status
      // updates sit between the prompt and the reply, and leaving them would
      // fold the old run's activity (and its timing) into the new one.
      const history = latestHistoryRef.current;
      const lastUserIdx = history.findLastIndex((msg) => msg.role === "user");
      const filteredHistory = history.slice(0, lastUserIdx + 1);
      const lastUserMessage = history[lastUserIdx];
      // A skill that works in steps is saved without its command.
      const sent = fromMessage(lastUserMessage.content, skills);
      const text = sent
        ? toMessage(sent.skill, sent.question)
        : lastUserMessage.content;
      // The old answer is hidden when the new one is saved, so it is not lost.
      sendCommandRef.current({
        text,
        autoSubmit: true,
        history: filteredHistory,
        before: history,
        attachments: withReplaced(lastUserMessage?.attachments, chatId),
      });
    },
    [skills]
  );

  useEffect(() => {
    if (!workspace?.slug || switching) return;
    // Taken only when it is sent, so that it waits for the next visit when the person leaves before that.
    const timer = setTimeout(() => {
      const pending = takePendingMessage(() => sessionStorage, {
        workspace: workspace.slug,
        thread: activeThreadSlug,
      });
      if (!pending) return;
      const { message, attachments, expired, lostPictures } = pending;
      const { source } = splitAttachments(attachments);
      if (!expired) {
        // digest: a talk with one source
        if (source?.only) asked.attach(source);
        return sendCommand({
          text: message,
          attachments,
          autoSubmit: true,
          keepBox: true,
        });
      }
      sendCommand({ text: message, writeMode: "append" });
      if (source) asked.attach(source);
      if (lostPictures)
        showToast(
          `Your question was not sent. ${lostPictures === 1 ? "Its picture is" : "Its pictures are"} missing. Add ${lostPictures === 1 ? "it" : "them"} again before you send it.`,
          "warning",
          { autoClose: 10_000 }
        );
    }, 100);
    return () => clearTimeout(timer);
  }, [workspace?.slug, switching]);

  // A source asked about somewhere else waits here for its own workspace. Read
  // again when the workspace changes, because this page can stay open.
  useEffect(() => {
    if (!workspace?.slug) return;
    const doc = takePendingAsk(() => sessionStorage, workspace.slug);
    if (doc) handleAskDocument({ ...doc, workspace: workspace.slug });
  }, [workspace?.slug, threadSlug]);

  useEffect(() => {
    async function fetchReply() {
      const promptMessage =
        chatHistory.length > 0 ? chatHistory[chatHistory.length - 1] : null;
      const remHistory = chatHistory.length > 0 ? chatHistory.slice(0, -1) : [];
      var _chatHistory = [...remHistory];

      // Override hook for new messages to now go to agents until the connection closes
      if (!!websocket) {
        if (!promptMessage || !promptMessage?.userMessage) return false;

        // Session start re-triggers this effect (setLoadingResponse(true) in
        // handleWSS) while the socket is still CONNECTING. The server already
        // begins working on the invocation prompt itself on connect, so there
        // is no feedback to relay yet - sending here would both throw
        // (InvalidStateError) and duplicate the opening prompt.
        if (websocket.readyState !== WebSocket.OPEN) return;

        const attachments = promptMessage?.attachments ?? parseAttachments();
        window.dispatchEvent(new CustomEvent(CLEAR_ATTACHMENTS_EVENT));
        websocket.send(
          JSON.stringify({
            type: "awaitingFeedback",
            feedback: promptMessage?.userMessage,
            attachments,
            reasoningEffort: getSessionReasoningEffort(
              workspace.slug,
              activeThreadSlug
            ),
          })
        );

        // /reset during an active agent session should end the session AND
        // clear the chat in a single action. The send above triggers the
        // server to abort the agent and close the socket; fall through to the
        // /reset flow below which resets memory + clears chat history.
        if (promptMessage.userMessage.trim() !== "/reset") return;
      }

      if (!promptMessage || !promptMessage?.userMessage) return false;

      // If running and edit or regeneration, this history will already have attachments
      // so no need to parse the current state.
      const attachments = promptMessage?.attachments ?? parseAttachments();
      // Files that are about to move to a temporary chat are not part of this message.
      if (!isOpeningTemporary()) {
        window.dispatchEvent(new CustomEvent(CLEAR_ATTACHMENTS_EVENT));
        markUsed(activeThreadSlug);
      }

      setProgress([]);
      await Workspace.multiplexStream({
        workspaceSlug: workspace.slug,
        threadSlug: activeThreadSlug,
        prompt: promptMessage.userMessage,
        chatHandler: (chatResult) => {
          if (isProgress(chatResult))
            return setProgress((steps) => [...steps, chatResult]);
          handleChat(
            chatResult,
            setLoadingResponse,
            setChatHistory,
            (chatResult?.type === "abort" && promptMessage.before) ||
              remHistory,
            _chatHistory,
            setSocketId
          );
        },
        attachments: await scope.withScope(attachments),
        reasoningEffort: getSessionReasoningEffort(
          workspace.slug,
          activeThreadSlug
        ),
      });
      // So that they do not flash up with the next question.
      setProgress([]);
      return;
    }
    loadingResponse === true && fetchReply();
  }, [loadingResponse, chatHistory, workspace]);

  // TODO: Simplify this WSS stuff
  useEffect(() => {
    let socket = null;
    let onAbortStream = null;

    function removeAbortListener() {
      if (!onAbortStream) return;
      window.removeEventListener(ABORT_STREAM_EVENT, onAbortStream);
      onAbortStream = null;
    }

    function handleWSS() {
      try {
        if (!socketId || !!websocket) return;
        socket = new WebSocket(
          `${websocketURI()}/api/agent-invocation/${socketId}`
        );
        socket.supportsAgentStreaming = false;

        onAbortStream = () => {
          setAgentSessionActive(false);
          setAgentSessionSocket(null);
          window.dispatchEvent(new CustomEvent(AGENT_SESSION_END));
          socket?.close();
        };
        window.addEventListener(ABORT_STREAM_EVENT, onAbortStream);

        socket.addEventListener("message", (event) => {
          try {
            // Keep the stop generation button visible for the entire
            // execution loop - only swap back to the send button when the
            // agent pauses to wait on the user. Passive bookkeeping events
            // (null) leave the loading state as-is.
            const data = safeJsonParse(event.data, null);
            const loadingState = agentEventLoadingState(data);
            if (loadingState !== null) setLoadingResponse(loadingState);
            handleSocketResponse(socket, event, setChatHistory);
          } catch {
            console.error("Failed to parse data");
            setAgentSessionActive(false);
            window.dispatchEvent(new CustomEvent(AGENT_SESSION_END));
            setLoadingResponse(false);
            socket.close();
          }
        });

        socket.addEventListener("close", (_event) => {
          removeAbortListener();
          setAgentSessionActive(false);
          setAgentSessionSocket(null);
          window.dispatchEvent(new CustomEvent(AGENT_SESSION_END));
          // Session end is stream plumbing, not conversation, so nothing is
          // appended. Still sweep content-less placeholders (e.g. the pending
          // dots from the @agent handoff) in case no agent event replaced them.
          setChatHistory((prev) => prev.filter((msg) => !!msg.content));
          setLoadingResponse(false);
          setWebsocket(null);
          setSocketId(null);
        });
        setWebsocket(socket);
        setAgentSessionActive(true);
        setAgentSessionSocket(socket);
        // The agent immediately begins working on the prompt that opened
        // this session, so restore the loading state that the closing
        // "Swapping over to agent chat" statusResponse cleared.
        setLoadingResponse(true);
        window.dispatchEvent(new CustomEvent(AGENT_SESSION_START));
        window.dispatchEvent(new CustomEvent(CLEAR_ATTACHMENTS_EVENT));
      } catch (e) {
        setChatHistory((prev) => [
          ...prev.filter((msg) => !!msg.content),
          {
            uuid: v4(),
            type: "abort",
            content: e.message,
            role: "assistant",
            sources: [],
            closed: true,
            error: e.message,
            animate: false,
            pending: false,
          },
        ]);
        setLoadingResponse(false);
        setWebsocket(null);
        setSocketId(null);
      }
    }
    handleWSS();

    return () => {
      removeAbortListener();
      if (socket) {
        setAgentSessionActive(false);
        window.dispatchEvent(new CustomEvent(AGENT_SESSION_END));
        socket.close();
      }
    };
  }, [socketId]);

  const { quote, removeQuote, submitWithQuote, sendWithQuote } = useQuote({
    chat: `${workspace?.slug}/${activeThreadSlug ?? ""}`,
    boxId: PROMPT_INPUT_ID,
    submit: handleSubmit,
    sendCommand,
  });

  // What a question that moved here is about.
  useEffect(() => {
    const { source, quote } = aboutIn(activeThreadSlug) ?? {};
    if (source) asked.attach(source);
    if (quote)
      window.dispatchEvent(
        new CustomEvent(ASK_PASSAGE_EVENT, { detail: { text: quote } })
      );
  }, [activeThreadSlug]);

  const promptInput = (
    <PromptInput
      workspace={workspace}
      submit={submitWithQuote}
      // As on the start page: a second question waits, and Send does not look ready.
      isStreaming={loadingResponse || starting}
      sendCommand={sendWithQuote}
      attachments={files}
      source={asked.source}
      onRemoveSource={asked.remove}
      quote={quote}
      onRemoveQuote={removeQuote}
      centered={isEmpty}
      threadSlug={activeThreadSlug}
    />
  );

  return (
    <ChatSidebarProvider>
      <ActiveGenerationGuard isGenerating={loadingResponse} />
      <div
        style={{ height: isMobile ? "100%" : "calc(100% - 32px)" }}
        className="relative flex min-w-0 md:ml-[2px] md:mr-[16px] md:my-[16px] w-full h-full z-[2]"
      >
        <main className="atlas-shell-panel flex-1 min-w-0 relative md:rounded-[16px] bg-zinc-900 light:bg-white text-white light:text-slate-900 h-full overflow-hidden border-none light:border-solid light:border light:border-theme-modal-border flex flex-col">
          {temporary.active && (
            <TemporaryBar
              messageCount={
                chatHistory.filter(({ role }) =>
                  ["user", "assistant"].includes(role)
                ).length
              }
              onEnd={temporary.end}
              ending={temporary.ending}
              error={temporary.error}
            />
          )}
          {isMobile && <SidebarMobileHeader />}
          <ScopeBanner workspace={workspace} />
          <GeneralScopeBar
            scope={scope}
            mapOpen={view === "graph3d"}
            onToggleMap={() =>
              setWorkspaceView(view === "graph3d" ? "chat" : "graph3d")
            }
          />
          <SetupNotice />
          <div className="relative flex-1 min-h-0 w-full overflow-hidden">
            {view === "shelf" ? (
              <div key="view-shelf" className="atlas-view-stage">
                <AtlasVisualShelfSlot
                  workspaceSlug={workspace.slug}
                  onOpenDocument={handleOpenDocument}
                  onAskDocument={handleAskDocument}
                />
              </div>
            ) : view === "meetings" ? (
              <div key="view-meetings" className="atlas-view-stage">
                <MeetingsSlot key={workspace.slug} workspace={workspace} />
              </div>
            ) : view === "graph3d" ? (
              <div key="view-graph3d" className="atlas-view-stage">
                <AtlasMindmap3DSlot
                  workspaceSlug={workspace.slug}
                  onOpenDocument={handleOpenDocument}
                  onAskDocument={handleAskDocument}
                />
              </div>
            ) : (
              <div key="view-chat" className="atlas-view-stage">
                <ChatSettingsMenu
                  history={chatHistory}
                  workspace={workspace}
                  threadSlug={activeThreadSlug}
                />
                <DnDFileUploaderWrapper>
                  {isEmpty ? (
                    <EmptyChat
                      key="empty"
                      workspace={workspace}
                      docsMeta={docsMetaBySlug[workspace.slug]}
                      temporary={temporary.active}
                      readsWorkspaces={scope.enabled}
                      sendCommand={sendCommand}
                    >
                      {promptInput}
                    </EmptyChat>
                  ) : (
                    <div
                      key="chat"
                      className="atlas-chat-column flex flex-col h-full w-full"
                    >
                      <ChatHistory
                        ref={chatHistoryRef}
                        history={chatHistory}
                        progress={progress}
                        workspace={workspace}
                        threadSlug={activeThreadSlug}
                        sendCommand={sendCommand}
                        updateHistory={setChatHistory}
                        regenerateAssistantMessage={regenerateAssistantMessage}
                        websocket={websocket}
                      />
                      {promptInput}
                    </div>
                  )}
                </DnDFileUploaderWrapper>
                <ChatTooltips />
              </div>
            )}
          </div>
        </main>
        <AtlasArtifactPane workspace={workspace} />
        <SourcesSidebar workspace={workspace} />
        <MemoriesSidebar workspace={workspace} />
      </div>
    </ChatSidebarProvider>
  );
}

/**
 * A chat without messages: a heading, the message box and, when the workspace
 * has them, suggested questions. A workspace without sources offers to add one.
 */
function EmptyChat({
  workspace,
  docsMeta,
  temporary,
  readsWorkspaces,
  sendCommand,
  children,
}) {
  const greeting = useGreeting();
  const general = isGeneralChat(workspace);
  const hasSources = docsMeta?.documents?.length > 0;
  // Only once the list has been read, or the button would flash.
  const isKnownEmpty = Boolean(docsMeta?.updatedAt) && !hasSources;
  const suggested = (workspace.suggestedMessages ?? [])
    .filter(({ heading, message }) => heading?.trim() || message?.trim())
    .slice(0, 3);

  const title = general
    ? greeting
    : hasSources
      ? `Ask your sources in ${workspace.name}`
      : isKnownEmpty
        ? `${workspace.name} has no sources yet`
        : workspace.name;

  return (
    <div className="atlas-start flex flex-col h-full w-full items-center">
      <div className="flex flex-col items-center w-full max-w-[750px]">
        <h1 className="atlas-page-title atlas-start-title" dir="auto">
          {title}
        </h1>
        {general && !readsWorkspaces && (
          <p className="atlas-help atlas-start-note">
            This chat does not use your sources.
          </p>
        )}
        {children}
        {!general && isKnownEmpty && !temporary && (
          <button
            type="button"
            className="atlas-btn atlas-btn-primary atlas-start-add"
            onClick={() => requestAddSource("file")}
            data-testid="atlas-start-add-source"
          >
            <Plus size={16} aria-hidden="true" />
            Add a source
          </button>
        )}
      </div>
      {(general || hasSources) && (
        <SuggestedMessages
          suggestedMessages={suggested}
          sendCommand={sendCommand}
        />
      )}
    </div>
  );
}
