import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigationType } from "react-router-dom";
import showToast from "@/utils/toast";
import { ABORT_STREAM_EVENT } from "@/utils/chat";
import { AGENT_SESSION_END } from "@/utils/chat/agent";
import { PROMPT_INPUT_ID } from "@/components/WorkspaceChat/ChatContainer/PromptInput";
import { useAtlas } from "./AtlasContext";
import { ANSWER_PART_EVENT } from "./voice/answerParts.mjs";
import { chatBusy } from "./voice/chatBusy.mjs";
import { createConversation } from "./voice/conversation.js";
import { cannotListen } from "./voice/localDictation.js";
import { openMicrophone } from "./voice/microphone.js";
import { createOnlineListener } from "./voice/onlineListener.js";
import {
  browserVoicesReady,
  createPageSender,
  getVoiceStatus,
  hasPiper,
  isOpeningChat,
  makeVoice,
  transcribe,
} from "./voice/parts.js";
import { hasBox, orbRef, showPanel, useHasBox } from "./voice/voicePanel.js";
import useStopWhenHidden from "./voice/useStopWhenHidden.js";
import useStopWhenOnlineOff from "./voice/useStopWhenOnlineOff.js";

const PIPER_AGREED = "atlas-voice-piper-agreed";
const KEEP_LISTENING = "atlas-voice-keep-listening";
const keepsListening = () => localStorage.getItem(KEEP_LISTENING) !== "no";
// A page or another message box may take a moment to appear.
const BOX_WAIT_MS = 1000;
const BOX_GONE_MS = 300;
// The area for dropped files around the whole chat has the role "presentation".
const CONTROLS =
  'input, textarea, select, button, a, [role]:not([role="presentation"])';
const QUIET = { phase: "ready", problem: "", heard: "" };

function hasBrowserVoice() {
  try {
    return !!makeVoice({ voice: "browser" }, () => "en");
  } catch {
    return false;
  }
}

/** The status with the voice that can speak here. Without one, voice is null. */
async function withVoice(status) {
  const { voice } = status;
  if (voice === "browser" && hasBrowserVoice()) return status;
  if (voice !== "browser" && voice !== "piper") return status;
  if (await hasPiper())
    return voice === "piper"
      ? status
      : { ...status, voice: "piper", offered: true };
  return { ...status, voice: hasBrowserVoice() ? "browser" : null };
}

/** What a person has to choose or set up before voice works. */
function setupSteps({
  status,
  online,
  needsPiper,
  retry,
  goOnline,
  agreeToPiper,
}) {
  if (!status) return [];
  if (status.failed)
    return [
      {
        text: "Atlas could not check its voice. Typing still works.",
        label: "Try again",
        onChoose: retry,
      },
    ];
  const steps = [];
  const browserListens =
    status.onlineAi === true &&
    (window.SpeechRecognition || window.webkitSpeechRecognition);
  if (!status.listening && !browserListens)
    steps.push({
      text: !status.onlineAi
        ? `${cannotListen(status.running)} Online AI is off, so Atlas does not use the browser's listening. You can also turn on online AI in Settings. Typing still works.`
        : `${cannotListen(status.running)} Online AI is on, but this browser cannot listen either. Typing still works.`,
      label: "Try again",
      onChoose: retry,
    });
  else if (!status.listening && !online)
    steps.push({
      text: "Listening on this computer is not available. The browser can listen instead, but it normally sends what you say to its maker's online service.",
      label: "Use online listening for now",
      onChoose: goOnline,
    });
  if (status.refused) steps.push({ text: status.refused, settings: true });
  else if (!status.ready)
    steps.push({
      text: `${status.name} is chosen as the voice, but it is not set up yet. Finish it in Voice settings, or choose another voice there.`,
      settings: true,
    });
  if (status.voice === null)
    steps.push({
      text: `This computer has no voice of its own that Atlas can use. Install one in the settings of Windows or macOS, then open Atlas again. ${
        status.listening
          ? "Dictate and typing still work."
          : "Typing still works."
      }`,
    });
  if (needsPiper)
    steps.push({
      text: `${
        status.offered ? "This computer has no voice of its own. " : ""
      }Piper speaks on this computer. The first time, it downloads its program and a voice from the internet (jsDelivr, cdnjs and Hugging Face). What you say and the answers are not sent.`,
      label: "Download and use Piper",
      onChoose: agreeToPiper,
    });
  return steps;
}

/** The spoken conversation while voice is on. The message box shows it: see VoiceStrip and VoiceButton. */
function VoiceMode({ onClose }) {
  const { setWorkspaceView } = useAtlas();
  const { pathname, state: opened } = useLocation();
  // Not when an old page is shown again with Back or Forward.
  const goesOn = useNavigationType() !== "POP" && !!opened?.fromShownPage;
  const [status, setStatus] = useState(null);
  const [online, setOnline] = useState(false);
  const [piperAgreed, setPiperAgreed] = useState(
    () => localStorage.getItem(PIPER_AGREED) === "yes"
  );
  const [keep, setKeep] = useState(keepsListening);
  const [view, setView] = useState(QUIET);
  const conversationRef = useRef(null);
  const boxOpen = useHasBox();
  // Turning voice on, or finishing its setup, starts listening once.
  const startRef = useRef(true);
  const hadBoxRef = useRef(false);
  const listeningRef = useRef(false);
  const statusRef = useRef(0);
  // own: this chat was opened by a first question from the page before it.
  const placeRef = useRef({ pathname, own: false });

  // The start page has a message box too.
  const hasChat = /^\/($|workspace\/[^/]+)/.test(pathname);

  const loadStatus = useCallback(async () => {
    const mine = (statusRef.current += 1);
    // A late reply would end a conversation that has started since.
    const show = (next) => mine === statusRef.current && setStatus(next);
    try {
      const [next] = await Promise.all([
        getVoiceStatus(),
        browserVoicesReady(),
      ]);
      show(await withVoice(next));
      // Online listening is a stopgap, and is chosen anew when it is needed again.
      if (next.listening) setOnline(false);
    } catch {
      show({ failed: true });
    }
  }, []);
  // Read again after a visit to Settings, where another voice can be chosen.
  useEffect(() => {
    if (!hasChat) return;
    loadStatus();
    return () => {
      statusRef.current += 1;
      startRef.current = false;
      setStatus(null);
    };
  }, [hasChat, loadStatus]);

  // The browser can send what you say to its maker, so it only listens while online AI is on.
  const browserMay = online && status?.onlineAi === true;
  const onlineListening = status && !status.listening && browserMay;
  useStopWhenOnlineOff(!!onlineListening, () => {
    setOnline(false);
    // Ends the conversation now. The new status can take a moment.
    setStatus((now) => now && { ...now, onlineAi: false });
    loadStatus();
  });
  const needsPiper = status?.voice === "piper" && !piperAgreed;
  const canTalk =
    !!status &&
    !status.failed &&
    (status.listening || browserMay) &&
    status.ready &&
    status.voice !== null &&
    !status.refused &&
    !needsPiper;

  useEffect(() => {
    if (!hasChat || !canTalk) return;
    let language = "en";
    const sender = createPageSender();
    const conversation = createConversation({
      openMicrophone,
      listener: onlineListening ? createOnlineListener() : null,
      async transcribe(wav) {
        try {
          const result = await transcribe(wav);
          language = result.language || language;
          return result;
        } catch (error) {
          // Atlas then says so and offers the browser's listening.
          if (error.unavailable) {
            const { running } = error;
            setStatus({ ...status, listening: false, running });
          }
          throw error;
        }
      },
      async send(text, options) {
        setWorkspaceView("chat");
        await sender.send(text, options);
      },
      makeVoice: async () => makeVoice(status, () => language),
      onLevel: (level) =>
        orbRef.current?.style.setProperty(
          "--voice-level",
          Math.min(1, level * 4).toFixed(2)
        ),
      onChange: setView,
    });
    const hear = ({ detail }) => conversation.answer(detail);
    const ended = () => conversation.chat(chatBusy.isBusy(), { sure: true });
    const unwatch = chatBusy.watch((busy) => conversation.chat(busy));
    window.addEventListener(ANSWER_PART_EVENT, hear);
    window.addEventListener(AGENT_SESSION_END, ended);
    window.addEventListener(ABORT_STREAM_EVENT, conversation.aborted);
    conversationRef.current = conversation;
    conversation.keep(keepsListening());
    return () => {
      unwatch();
      window.removeEventListener(ANSWER_PART_EVENT, hear);
      window.removeEventListener(AGENT_SESSION_END, ended);
      window.removeEventListener(ABORT_STREAM_EVENT, conversation.aborted);
      conversationRef.current = null;
      conversation.close();
      setView(QUIET);
    };
  }, [hasChat, canTalk, onlineListening, status, setWorkspaceView]);

  // Another chat ends the conversation. The new chat of a first question does not, unless the person left the page that asked it.
  useEffect(() => {
    if (placeRef.current.pathname === pathname) return;
    const own = goesOn && isOpeningChat();
    placeRef.current = { pathname, own };
    if (own) return;
    startRef.current = false;
    conversationRef.current?.stop();
  }, [pathname, goesOn]);

  useEffect(() => {
    if (!boxOpen || !canTalk || !startRef.current) return;
    startRef.current = false;
    conversationRef.current?.talk();
  }, [boxOpen, canTalk]);

  // Nothing on the page would show that Atlas listens or speaks, for example on the Shelf.
  useEffect(() => {
    if (boxOpen) {
      hadBoxRef.current = true;
      return;
    }
    // Again and again: a first question can still be opening its chat now, and the box be missing after that.
    const timer = setInterval(() => {
      const waits = placeRef.current.own && isOpeningChat();
      if (waits && !listeningRef.current) return;
      conversationRef.current?.stop();
      if (hadBoxRef.current) startRef.current = false;
    }, BOX_GONE_MS);
    return () => clearInterval(timer);
  }, [boxOpen]);

  // Turned on where there is no message box: go to the chat, or say what is missing.
  useEffect(() => {
    if (hasBox()) return;
    setWorkspaceView("chat");
    const timer = setTimeout(() => {
      if (hasBox()) return;
      showToast("Open a chat to talk with Atlas.", "info");
      onClose();
    }, BOX_WAIT_MS);
    return () => clearTimeout(timer);
  }, [onClose, setWorkspaceView]);

  // Escape ends voice and closes the microphone. What stands over the page goes first.
  useEffect(() => {
    let covered = false;
    // Looked at before the key arrives, because it may already have closed that part when it gets here.
    function look(e) {
      if (e.key === "Escape")
        covered = !!document.querySelector(
          '[role="dialog"], [role="alertdialog"], [role="menu"], .atlas-artifact-pane'
        );
    }
    function onEscape(e) {
      if (e.key !== "Escape" || e.isComposing) return;
      if (!covered && !e.defaultPrevented) onClose();
    }
    window.addEventListener("keydown", look, true);
    window.addEventListener("keydown", onEscape);
    return () => {
      window.removeEventListener("keydown", look, true);
      window.removeEventListener("keydown", onEscape);
    };
  }, [onClose]);

  const { phase, opening } = view;
  const active = phase !== "ready" || opening;
  const mayTalk = phase === "speaking" || !active;

  const listens = phase === "listening" || !!opening;
  useEffect(() => {
    listeningRef.current = listens;
  }, [listens]);

  // An answer may end while the window is hidden. Only the microphone closes.
  useStopWhenHidden(
    active,
    () =>
      conversationRef.current?.hide(
        "Atlas stopped listening, because its window was hidden. Press Talk to go on."
      ),
    () => conversationRef.current?.hide("")
  );

  useEffect(() => {
    if (!canTalk || !boxOpen) return;
    function onSpace(e) {
      if (e.code !== "Space" || e.ctrlKey || e.metaKey || e.altKey || e.repeat)
        return;
      const at = document.activeElement;
      // The chat puts the cursor in the message box after every answer, where Space would only add an empty start.
      const emptyBox = at?.id === PROMPT_INPUT_ID && !at.value && active;
      // Elsewhere Space already does something: it types, presses or chooses.
      if (!emptyBox && (at?.isContentEditable || at?.closest(CONTROLS))) return;
      e.preventDefault();
      if (mayTalk) conversationRef.current?.talk();
      else conversationRef.current?.stop();
    }
    window.addEventListener("keydown", onSpace);
    return () => window.removeEventListener("keydown", onSpace);
  }, [canTalk, boxOpen, mayTalk, active]);

  useEffect(() => {
    function start(choose) {
      startRef.current = true;
      choose();
    }
    showPanel({
      status,
      view,
      keep,
      online: onlineListening,
      setup: setupSteps({
        status,
        online,
        needsPiper,
        retry: loadStatus,
        goOnline: () => start(() => setOnline(true)),
        agreeToPiper: () =>
          start(() => {
            localStorage.setItem(PIPER_AGREED, "yes");
            setPiperAgreed(true);
          }),
      }),
      actions: {
        talk: () => conversationRef.current?.talk(),
        finish: () => conversationRef.current?.finish(),
        stop: () => conversationRef.current?.stop(),
        keep(on) {
          localStorage.setItem(KEEP_LISTENING, on ? "yes" : "no");
          setKeep(on);
          conversationRef.current?.keep(on);
        },
      },
    });
  }, [status, view, keep, online, onlineListening, needsPiper, loadStatus]);
  useEffect(() => () => showPanel(null), []);

  return null;
}

export default function AtlasVoiceOverlay() {
  const { voiceOffered, voiceModeOpen, setVoiceModeOpen } = useAtlas();

  const close = useCallback(() => setVoiceModeOpen(false), [setVoiceModeOpen]);

  // Ctrl+Shift+V or Cmd+Shift+V turns voice on and off anywhere
  useEffect(() => {
    if (!voiceOffered) return;
    function onGlobalKey(e) {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.shiftKey &&
        e.key.toLowerCase() === "v"
      ) {
        e.preventDefault();
        setVoiceModeOpen((prev) => !prev);
      }
    }
    window.addEventListener("keydown", onGlobalKey);
    return () => window.removeEventListener("keydown", onGlobalKey);
  }, [voiceOffered, setVoiceModeOpen]);

  if (!voiceOffered || !voiceModeOpen) return null;
  return <VoiceMode onClose={close} />;
}
