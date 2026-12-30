import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, Sparkle } from "@phosphor-icons/react";
import StopGenerationButton from "./StopGenerationButton";
import SpeechToText from "./SpeechToText";
import { Tooltip } from "react-tooltip";
import AttachmentManager from "./Attachments";
import AtlasChatBar from "@/atlas/AtlasChatBar";
import { EnterHint } from "@/atlas/temporary/TemporaryNotice";
import {
  forgetRefusal,
  isOpeningTemporary,
  openForFiles,
  refuseEnter,
} from "@/atlas/temporary/opening.mjs";
import { moveLateWords } from "@/atlas/temporary/lateWords";
import VoiceButton from "@/atlas/voice/VoiceButton";
import VoiceStrip from "@/atlas/voice/VoiceStrip";
import { useAtlas } from "@/atlas/AtlasContext";
import { isGeneralChat } from "@/atlas/chatScope.mjs";
import SourceChip from "@/atlas/SourceChip";
import QuoteChip from "@/atlas/quote/QuoteChip";
import { dictatedAfter, joinSkill, splitSkill } from "@/atlas/draftEdits.mjs";
import {
  SkillChip,
  SkillsMenu,
  isTypingCommand,
  needsQuestion,
  toMessage,
  useSkills,
} from "@/atlas/skills";
import ResearchOffer from "@/atlas/find/ResearchOffer";
import AttachItem from "./AttachItem";
import {
  ATTACHMENTS_PROCESSED_EVENT,
  ATTACHMENTS_PROCESSING_EVENT,
  PASTE_ATTACHMENT_EVENT,
} from "../DnDWrapper";
import useTextSize from "@/hooks/useTextSize";
import showToast from "@/utils/toast";
import { useTranslation } from "react-i18next";
import Appearance from "@/models/appearance";
import usePromptInputStorage, {
  clearPromptInputDraft,
  movePromptInputDraft,
  readPromptInputDraft,
} from "@/hooks/usePromptInputStorage";
import { useParams, useSearchParams } from "react-router-dom";
import { ABORT_STREAM_EVENT } from "@/utils/chat";
import { useIsAgentSessionActive } from "@/utils/chat/agent";
import { isMobile } from "react-device-detect";
import {
  forgetUnsent,
  moveUnsent,
  rememberUnsent,
  unsentAt,
  unsentIsShown,
} from "@/atlas/unsentFiles.mjs";

export const PROMPT_INPUT_ID = "primary-prompt-input";
export const PROMPT_INPUT_EVENT = "set_prompt_input";
const MAX_EDIT_STACK_SIZE = 100;

/** The unsent message, with its skill, to move it to another chat. */
export function readDraft() {
  const box = document.getElementById(PROMPT_INPUT_ID);
  if (!box) return "";
  const { command } = box.dataset;
  return joinSkill(command ? { command } : null, box.value);
}

// New chats whose files arrive just after their message box, and whether a message already waits for these files.
const chatsForFiles = new Map();

/** The message box is about to be replaced by the one of this new chat. A message that waits goes on waiting there, and late words follow. */
export function announceFiles(threadSlug, { fromThisBox = true } = {}) {
  const box = document.getElementById(PROMPT_INPUT_ID);
  chatsForFiles.set(threadSlug, {
    from: fromThisBox ? box : null,
    waiting: fromThisBox && Boolean(box?.dataset.waiting),
  });
  if (fromThisBox) moveUnsent(threadSlug);
}

/** The same for a chat that is only made to hold the files. */
export function announceChatForFiles(threadSlug, { fromThisBox = true } = {}) {
  announceFiles(threadSlug, { fromThisBox });
  openForFiles(
    fromThisBox ? document.getElementById(PROMPT_INPUT_ID) : null,
    threadSlug
  );
}

/** The chat has these already. All others are gone when the page is loaded again. */
const isInChat = ({ document }) => Boolean(document?.id || document?.location);

/** The question of a page that was loaded again becomes the draft of this box. */
function takeUnsent(storageKey) {
  const unsent = unsentAt(window.location.pathname);
  if (!unsent) return null;
  if (unsent.thread && unsent.thread !== storageKey)
    clearPromptInputDraft(unsent.thread);
  movePromptInputDraft({ to: storageKey, value: unsent.text });
  return unsent;
}

/**
 * @param {Workspace} props.workspace - workspace object
 * @param {function} props.submit - form submit handler
 * @param {boolean} props.isStreaming - disables input while streaming response
 * @param {function} props.sendCommand - handler for slash commands and agent mentions
 * @param {Array} [props.attachments] - file attachments array
 * @param {object|null} [props.source] - the source attached with "Ask about this"
 * @param {function} [props.onRemoveSource]
 * @param {string|null} [props.quote] - the passage of an answer that the question is about
 * @param {function} [props.onRemoveQuote]
 * @param {boolean} [props.centered] - renders in centered layout mode (for home page)
 * @param {string} [props.workspaceSlug] - workspace slug for home page context
 * @param {string} [props.threadSlug] - thread slug for home page context
 * @param {string} [props.reasoningSessionSlug] - session the reasoning effort picker reads and writes, when it differs from threadSlug
 * @param {string} [props.placeholder] - replaces the usual text of the empty box
 */
export default function PromptInput({
  workspace = {},
  submit,
  isStreaming,
  sendCommand,
  attachments = [],
  source = null,
  onRemoveSource,
  quote = null,
  onRemoveQuote,
  centered = false,
  workspaceSlug = null,
  threadSlug = null,
  reasoningSessionSlug = null,
  placeholder = null,
}) {
  const { t } = useTranslation();
  const params = useParams();
  const { setAnalystOpen, voiceModeOpen } = useAtlas();
  const slug = workspaceSlug ?? workspace?.slug ?? null;
  const { isDisabled: isProcessing } = useIsDisabled(threadSlug);
  const isDisabled =
    isProcessing || attachments.some(({ status }) => status === "in_progress");
  // Enter was pressed before the files were read.
  const [waiting, setWaiting] = useState(
    () => chatsForFiles.get(threadSlug)?.waiting ?? false
  );
  const agentSessionActive = useIsAgentSessionActive();
  const [unsent, setUnsent] = useState(() => takeUnsent(threadSlug ?? slug));
  // Not empty first: what is typed or sent in that moment would be lost.
  const [promptInput, setPromptInput] = useState(() =>
    readPromptInputDraft(threadSlug ?? slug)
  );
  const { skills, loading: skillsLoading } = useSkills();
  // The chosen skill stands beside the text, not in it.
  const [skill, setSkill] = useState(null);
  // Closed, opened with the button, or following a command that is typed.
  const [skillsMenu, setSkillsMenu] = useState(null);
  const typingCommand = skillsMenu === "typed" && isTypingCommand(promptInput);
  const skillsOpen = skillsMenu === "button" || typingCommand;
  // A stored draft whose skill can only be told once the skills are loaded.
  const [storedDraft, setStoredDraft] = useState(null);
  const skillsButtonRef = useRef(null);
  const textareaRef = useRef(null);
  const undoStack = useRef([]);
  const redoStack = useRef([]);
  // The draft for code that outlives a render, like the event listener below.
  const draftRef = useRef({ value: "", skill: null });
  useLayoutEffect(() => {
    draftRef.current = { value: promptInput, skill };
  }, [promptInput, skill]);
  const { textSize, textSizeClass } = useTextSize();
  // iOS Safari zooms into inputs under 16px on focus, so mobile devices get at least 16px.
  const inputTextSizeClass =
    isMobile && textSize !== "large" ? "text-[16px]" : textSizeClass;
  const [searchParams] = useSearchParams();

  // Synchronizes prompt input value with localStorage, scoped to the current thread.
  usePromptInputStorage({
    promptInput: joinSkill(skill, promptInput),
    setPromptInput: (draft) => {
      setSkill(null);
      setPromptInput(draft);
      setStoredDraft(draft);
    },
    addText: (text) =>
      setPromptInput((prev) => prev + dictatedAfter(prev, text)),
    workspaceSlug: slug,
    threadSlug,
  });

  useEffect(() => {
    if (storedDraft === null || skillsLoading) return;
    setStoredDraft(null);
    // The person may have gone on typing meanwhile.
    if (skill || promptInput !== storedDraft) return;
    const stored = splitSkill(storedDraft, skills);
    if (!stored.skill) return;
    setSkill(stored.skill);
    setPromptInput(stored.text);
  }, [storedDraft, skillsLoading]);

  /*
   * @checklist-item
   * If the URL has the agent param, open the agent menu for the user
   * automatically when the component mounts.
   */
  useEffect(() => {
    if (searchParams.get("action") === "set-agent-chat") {
      sendCommand({ text: "@agent " });
      textareaRef.current?.focus();
    }
  }, [textareaRef.current]);

  /**
   * To prevent too many re-renders we remotely listen for updates from the parent
   * via an event cycle. Otherwise, using message as a prop leads to a re-render every
   * change on the input.
   * @param {{detail: {messageContent: string, writeMode: 'replace' | 'append' | 'prepend'}}} e
   */
  function handlePromptUpdate(e) {
    const { messageContent, writeMode = "replace" } = e?.detail ?? {};
    if (writeMode === "replace") {
      const { value, skill } = draftRef.current;
      if (value || skill) saveCurrentState();
      setSkill(null);
    }
    if (writeMode === "append") setPromptInput((prev) => prev + messageContent);
    else if (writeMode === "prepend")
      setPromptInput((prev) => messageContent + " " + prev);
    else setPromptInput(messageContent ?? "");
  }

  useEffect(() => {
    if (!!window)
      window.addEventListener(PROMPT_INPUT_EVENT, handlePromptUpdate);
    return () =>
      window?.removeEventListener(PROMPT_INPUT_EVENT, handlePromptUpdate);
  }, [slug]);

  useEffect(() => {
    if (!isStreaming && textareaRef.current) textareaRef.current.focus();
    resetTextAreaHeight();
  }, [isStreaming]);

  /**
   * The draft and the cursor as they are now
   * @param {number} adjustment
   */
  function currentState(adjustment = 0) {
    const { selectionStart = 0, selectionEnd = 0 } = textareaRef.current ?? {};
    return {
      ...draftRef.current,
      cursorPositionStart: Math.max(0, selectionStart + adjustment),
      cursorPositionEnd: Math.max(0, selectionEnd + adjustment),
    };
  }

  /**
   * Save the current state before changes. Not delayed: a late save would land
   * on top of a question or skill that was put in meanwhile.
   * @param {number} adjustment
   */
  function saveCurrentState(adjustment = 0) {
    if (undoStack.current.length >= MAX_EDIT_STACK_SIZE)
      undoStack.current.shift();
    undoStack.current.push(currentState(adjustment));
  }

  /** Focus the message box and set the cursor once the new text is in it. */
  function focusDraft(start, end = start) {
    setTimeout(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      textarea.focus();
      textarea.setSelectionRange(start, end);
      adjustTextArea({ target: textarea });
    }, 0);
  }

  /**
   * Step back or forward through the edits
   * @returns {boolean} false when there was nothing to step to
   */
  function stepThroughEdits(from, to) {
    const state = from.current.pop();
    if (!state) return false;
    to.current.push(currentState());
    setPromptInput(state.value);
    setSkill(state.skill);
    focusDraft(state.cursorPositionStart, state.cursorPositionEnd);
    return true;
  }
  const undo = () => stepThroughEdits(undoStack, redoStack);
  const redo = () => stepThroughEdits(redoStack, undoStack);

  /** Puts the skill on the message; a command that was being typed goes. */
  function chooseSkill(chosen) {
    const { value } = draftRef.current;
    const text = skillsMenu === "typed" && isTypingCommand(value) ? "" : value;
    if (chosen.opens === "analyst") {
      setPromptInput(text);
      setAnalystOpen(true);
      return;
    }
    saveCurrentState();
    setPromptInput(text);
    setSkill(chosen);
    focusDraft(text.length);
  }

  function removeSkill() {
    saveCurrentState();
    setSkill(null);
    const { selectionStart, selectionEnd } = textareaRef.current;
    focusDraft(selectionStart, selectionEnd);
  }

  function removeSource() {
    onRemoveSource();
    const { selectionStart, selectionEnd } = textareaRef.current;
    focusDraft(selectionStart, selectionEnd);
  }

  // An attached source waits for the question. The delay lets a closing window
  // give the focus back first.
  useEffect(() => {
    if (!source) return;
    const timer = setTimeout(() => {
      const { value } = draftRef.current;
      focusDraft(value.length);
    }, 60);
    return () => clearTimeout(timer);
  }, [source?.id]);

  const canSend =
    source?.status !== "failed" &&
    (promptInput.trim().length > 0 || Boolean(skill && !needsQuestion(skill)));

  /**
   * The page takes the message from the box itself, so the skill is put in
   * front for that moment. Pages read it before they wait for anything.
   */
  function send(e) {
    if (!canSend) return e.preventDefault();
    forgetRefusal();
    const box = textareaRef.current;
    if (skill) box.value = toMessage(skill, promptInput);
    submit(e);
    if (skill) box.value = promptInput;
  }

  useEffect(() => {
    chatsForFiles.delete(threadSlug);
    unsentIsShown();
  }, []);
  useEffect(() => {
    const text = joinSkill(skill, promptInput);
    if (!attachments.length || !text.trim()) return;
    setUnsent(null);
    const box = textareaRef.current;
    const path = window.location.pathname;
    // Home keeps its address when its files get a chat, so a new page does not find that chat.
    const findsChat = threadSlug && path.endsWith(`/t/${threadSlug}`);
    rememberUnsent({
      path,
      thread: threadSlug,
      text,
      files: attachments
        .filter((one) => !findsChat || !isInChat(one))
        .map(({ file }) => file.name),
    });
    return () => {
      // The box of the new chat takes over.
      const moves = [...chatsForFiles.values()].some(
        ({ from }) => from === box
      );
      if (!moves) forgetUnsent();
    };
  }, [attachments, promptInput, skill, threadSlug]);
  useEffect(() => {
    if (!waiting || isDisabled) return;
    setWaiting(false);
    // When the files were taken away again, the message is no longer complete.
    if (attachments.length) sendWhenReady({ preventDefault() {} });
  }, [waiting, isDisabled, attachments]);

  function handleSubmit(e) {
    // Ignore submits from forms in a menu or dialog, which are drawn elsewhere.
    if (e.target !== e.currentTarget) return;
    sendWhenReady(e);
  }

  const failed = attachments.find(({ status }) => status === "failed");

  /** A message never goes out without a file that stands in its box. */
  function sendWhenReady(e) {
    // The text and the files are about to move to the temporary chat.
    if (isOpeningTemporary()) {
      refuseEnter();
      return e.preventDefault();
    }
    if (!isDisabled && !failed) return send(e);
    e.preventDefault();
    if (isDisabled) {
      setWaiting(canSend);
      // This box can still be on the page while the new chat opens.
      for (const next of chatsForFiles.values())
        if (next.from === textareaRef.current) next.waiting = canSend;
      return;
    }
    if (canSend)
      showToast(
        `Your message was not sent. ${failed.file.name}: ${failed.error ?? "This could not be read"}. Remove the file to go on.`,
        "error",
        { clear: true }
      );
  }

  // Still known after this box has left the page.
  const boxRef = useRef(null);
  useLayoutEffect(() => {
    boxRef.current = textareaRef.current;
  });
  // For speech, which can call back from an earlier render.
  const hasFilesRef = useRef(false);
  hasFilesRef.current = isDisabled || attachments.length > 0;

  /**
   * Speech that is sent straight away takes the chosen skill along, and the files in the box.
   * With `continues` the text goes on where the last piece ended, maybe inside a word.
   */
  function sendSpeech({ continues = false, ...command }) {
    const { value, skill } = draftRef.current;
    if (command.writeMode === "append" && !continues)
      command.text = dictatedAfter(value, command.text);
    const box = boxRef.current;
    if (box && !box.isConnected && moveLateWords(box, command.text)) return;
    if (command.autoSubmit && isOpeningTemporary()) {
      refuseEnter();
      return setPromptInput(value + command.text);
    }
    if (command.autoSubmit && hasFilesRef.current && textareaRef.current) {
      const text = value + command.text;
      setPromptInput(text);
      setWaiting(Boolean(text.trim() || (skill && !needsQuestion(skill))));
      return;
    }
    if (!command.autoSubmit || !skill) return sendCommand(command);
    const text = value + command.text;
    if (!text.trim() && needsQuestion(skill)) return;
    return sendCommand({
      ...command,
      text: toMessage(skill, text),
      spoken: command.text,
      writeMode: "replace",
    });
  }

  function resetTextAreaHeight() {
    if (!textareaRef.current) return;
    textareaRef.current.style.height = "auto";
  }

  /**
   * Capture enter key press to handle submission, redo, or undo
   * via keyboard shortcuts
   * @param {KeyboardEvent} event
   */
  function captureEnterOrUndo(event) {
    // Is simple enter key press w/o shift key
    if (event.keyCode === 13 && !event.shiftKey) {
      event.preventDefault();
      if (isStreaming) return;
      return sendWhenReady(event);
    }

    // Is undo with Ctrl+Z or Cmd+Z + Shift key = Redo
    if (
      (event.ctrlKey || event.metaKey) &&
      event.key.toLowerCase() === "z" &&
      event.shiftKey
    ) {
      event.preventDefault();
      redo();
      return;
    }

    // Undo with Ctrl+Z or Cmd+Z
    if (
      (event.ctrlKey || event.metaKey) &&
      event.key.toLowerCase() === "z" &&
      !event.shiftKey
    ) {
      // The browser must not undo on top of this.
      if (undo()) event.preventDefault();
    }
  }

  function adjustTextArea(event) {
    const element = event.target;
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight}px`;
  }

  function handlePasteEvent(e) {
    e.preventDefault();
    if (e.clipboardData.items.length === 0) return false;

    // paste any clipboard items that are images.
    for (const item of e.clipboardData.items) {
      if (item.type.startsWith("image/")) {
        const file = item.getAsFile();
        window.dispatchEvent(
          new CustomEvent(PASTE_ATTACHMENT_EVENT, {
            detail: { files: [file] },
          })
        );
        continue;
      }

      // handle files specifically that are not images as uploads
      if (item.kind === "file") {
        const file = item.getAsFile();
        window.dispatchEvent(
          new CustomEvent(PASTE_ATTACHMENT_EVENT, {
            detail: { files: [file] },
          })
        );
        continue;
      }
    }

    const pasteText = e.clipboardData.getData("text/plain");
    if (pasteText) {
      const textarea = textareaRef.current;
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const newPromptInput =
        promptInput.substring(0, start) +
        pasteText +
        promptInput.substring(end);
      setPromptInput(newPromptInput);

      // Set the cursor position after the pasted text
      // we need to use setTimeout to prevent the cursor from being set to the end of the text
      setTimeout(() => {
        textarea.selectionStart = textarea.selectionEnd =
          start + pasteText.length;
        adjustTextArea({ target: textarea });
      }, 0);
    }
    return;
  }

  function handleChange(e) {
    saveCurrentState(-1);
    adjustTextArea(e);
    // "/" in an empty box opens the skills beside it. Typing goes on in the box.
    if (e.target.value === "/" && !promptInput.trim()) setSkillsMenu("typed");
    else if (!e.target.value.startsWith("/") && skillsMenu === "typed")
      setSkillsMenu(null);
    setPromptInput(e.target.value);
  }

  return (
    <div
      id="prompt-input-wrapper"
      className={
        centered
          ? "w-full relative flex justify-center items-center"
          : "w-full relative shrink-0 z-10 flex justify-center items-center pwa:pb-5"
      }
    >
      <form
        onSubmit={handleSubmit}
        className={
          centered
            ? "flex flex-col gap-y-1 rounded-t-lg w-full items-center"
            : "flex flex-col gap-y-1 rounded-t-lg md:w-full w-full mx-auto max-w-[750px] items-center"
        }
      >
        {agentSessionActive && (
          <div
            className="atlas-notice atlas-draft-notice"
            role="status"
            data-testid="atlas-agent-session"
          >
            <p className="atlas-draft-notice-text">
              Atlas is working on this in steps. What you send now goes to the
              same task.
            </p>
            <button
              type="button"
              className="atlas-btn"
              onClick={() =>
                window.dispatchEvent(new CustomEvent(ABORT_STREAM_EVENT))
              }
              data-testid="atlas-agent-session-end"
            >
              End task
            </button>
          </div>
        )}
        {unsent?.files.length > 0 && promptInput && !waiting && (
          <div
            className="atlas-notice atlas-draft-notice"
            role="status"
            data-testid="atlas-files-are-gone"
          >
            <p className="atlas-draft-notice-text">
              The page was loaded again, so {unsent.files.join(", ")}{" "}
              {unsent.files.length === 1
                ? "is no longer attached. Add it"
                : "are no longer attached. Add them"}{" "}
              again before you send your question.
            </p>
          </div>
        )}
        {waiting && (
          <div
            className="atlas-notice atlas-draft-notice"
            role="status"
            data-testid="atlas-waiting-for-files"
          >
            <p className="atlas-draft-notice-text">
              Your message is sent as soon as the files are ready.
            </p>
          </div>
        )}
        {canSend && !waiting && <EnterHint chat={threadSlug ?? slug} />}
        <ResearchOffer text={promptInput} slug={slug} />
        <div
          className={`flex items-center rounded-lg md:w-full ${centered ? "mb-0" : "mb-4"}`}
        >
          <div className="relative w-[95vw] max-w-full md:w-[750px]">
            <div className="atlas-composer bg-zinc-800 light:bg-white light:border light:border-slate-300 rounded-[20px] pwa:rounded-3xl flex flex-col px-5 overflow-hidden">
              <VoiceStrip />
              <AttachmentManager attachments={attachments} />
              {(skill || source || quote) && (
                <div className="atlas-composer-skill">
                  {skill && <SkillChip skill={skill} onRemove={removeSkill} />}
                  {source && (
                    <SourceChip source={source} onRemove={removeSource} />
                  )}
                  {quote && (
                    <QuoteChip quote={quote} onRemove={onRemoveQuote} />
                  )}
                </div>
              )}
              <div className="flex items-center">
                <textarea
                  id={PROMPT_INPUT_ID}
                  ref={textareaRef}
                  dir="auto"
                  onChange={handleChange}
                  onKeyDown={captureEnterOrUndo}
                  onPaste={(e) => {
                    saveCurrentState();
                    handlePasteEvent(e);
                  }}
                  data-command={skill?.command}
                  data-waiting={waiting || undefined}
                  data-files-missing={isDisabled || !!failed || undefined}
                  required={needsQuestion(skill)}
                  onBlur={adjustTextArea}
                  value={promptInput}
                  spellCheck={Appearance.get("enableSpellCheck")}
                  className={`border-none cursor-text max-h-[50vh] md:max-h-[350px] md:min-h-[40px] pt-[20px] w-full leading-5 text-white light:text-slate-600 bg-transparent placeholder:text-white/60 light:placeholder:text-slate-400 resize-none active:outline-none focus:outline-none flex-grow pwa:!text-[16px] ${inputTextSizeClass}`}
                  placeholder={
                    skill
                      ? needsQuestion(skill)
                        ? "Type your question"
                        : "Add a question, or send it like this"
                      : source
                        ? "Ask about this source"
                        : (placeholder ?? t("chat_window.send_message"))
                  }
                />
              </div>
              <div className="atlas-composer-row">
                <AtlasChatBar
                  workspace={workspace}
                  threadSlug={threadSlug}
                  hasTalk={!centered}
                  isSending={centered && isStreaming}
                  about={{
                    source,
                    quote,
                    remove() {
                      if (source) onRemoveSource();
                      if (quote) onRemoveQuote();
                    },
                  }}
                  effortSession={
                    reasoningSessionSlug ??
                    threadSlug ??
                    params.threadSlug ??
                    null
                  }
                >
                  <AttachItem
                    workspaceSlug={workspaceSlug}
                    workspaceThreadSlug={threadSlug}
                    canAddSources={!isGeneralChat(workspace)}
                  />
                  <button
                    ref={skillsButtonRef}
                    type="button"
                    className="atlas-btn atlas-btn-quiet"
                    aria-haspopup="dialog"
                    aria-expanded={skillsOpen}
                    title="Choose a ready-made way of working"
                    onClick={() => setSkillsMenu(skillsOpen ? null : "button")}
                    data-testid="atlas-skills-btn"
                  >
                    <Sparkle size={16} aria-hidden="true" />
                    Skills
                  </button>
                  <SkillsMenu
                    open={skillsOpen}
                    anchorRef={skillsButtonRef}
                    onClose={() => setSkillsMenu(null)}
                    typed={
                      typingCommand
                        ? { box: textareaRef, text: promptInput }
                        : null
                    }
                    onChoose={chooseSkill}
                    workspaceSlug={isGeneralChat(workspace) ? null : slug}
                  />
                </AtlasChatBar>
                <div className="flex gap-x-1 items-center shrink-0">
                  {/* One at a time uses the microphone. */}
                  {!voiceModeOpen && <SpeechToText sendCommand={sendSpeech} />}
                  <VoiceButton />
                  {isStreaming ? (
                    <StopGenerationButton />
                  ) : (
                    <SendPromptButton canSend={canSend} isDisabled={waiting} />
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </form>
    </div>
  );
}

function SendPromptButton({ canSend, isDisabled }) {
  const { t } = useTranslation();

  return (
    <>
      <button
        type="submit"
        disabled={isDisabled || !canSend}
        className={`border-none flex justify-center items-center rounded-full w-8 h-8 transition-all ${
          canSend && !isDisabled
            ? "cursor-pointer bg-white hover:bg-zinc-200 light:bg-slate-800 light:hover:bg-slate-600"
            : "cursor-not-allowed bg-zinc-600 light:bg-slate-400"
        }`}
        data-tooltip-id="send-prompt"
        data-tooltip-content={
          isDisabled
            ? t("chat_window.attachments_processing")
            : t("chat_window.send")
        }
        aria-label={t("chat_window.send")}
      >
        <ArrowUp
          className={`w-[18px] h-[18px] pointer-events-none light:text-white ${canSend && !isDisabled ? "text-zinc-800" : "text-zinc-300"}`}
          weight="bold"
        />
        <span className="sr-only">{t("chat_window.send")}</span>
      </button>
      <Tooltip
        id="send-prompt"
        place="bottom"
        delayShow={300}
        className="tooltip !text-xs z-99"
      />
    </>
  );
}

/**
 * Handle event listeners to prevent the send button from being used
 * for whatever reason that may we may want to prevent the user from sending a message.
 */
function useIsDisabled(threadSlug) {
  // The files of a new chat arrive just after its message box.
  const [isDisabled, setIsDisabled] = useState(() =>
    chatsForFiles.has(threadSlug)
  );

  /**
   * Handle attachments processing and processed events
   * to prevent the send button from being clicked when attachments are processing
   * or else the query may not have relevant context since RAG is not yet ready.
   */
  useEffect(() => {
    if (!window) return;
    const onProcessing = () => setIsDisabled(true);
    const onProcessed = () => setIsDisabled(false);

    window.addEventListener(ATTACHMENTS_PROCESSING_EVENT, onProcessing);
    window.addEventListener(ATTACHMENTS_PROCESSED_EVENT, onProcessed);

    return () => {
      window.removeEventListener(ATTACHMENTS_PROCESSING_EVENT, onProcessing);
      window.removeEventListener(ATTACHMENTS_PROCESSED_EVENT, onProcessed);
    };
  }, []);

  return { isDisabled };
}
