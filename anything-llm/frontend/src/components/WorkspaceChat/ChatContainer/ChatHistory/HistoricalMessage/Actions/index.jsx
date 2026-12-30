import React, { memo, useState } from "react";
import useCopyText from "@/hooks/useCopyText";
import { Check, Copy } from "@phosphor-icons/react";
import Workspace from "@/models/workspace";
import { EditMessageAction } from "./EditMessage";
import ActionMenu from "./ActionMenu";
import TTSMessage from "./TTSButton";
import { useTranslation } from "react-i18next";

/** The row under a question: shown on hover and on keyboard focus. */
const Actions = ({ message, chatId, isEditing, role }) => {
  return (
    <div className="flex w-full flex-wrap items-center gap-y-1 justify-end">
      <div className="md:group-hover:opacity-100 md:group-focus-within:opacity-100 transition-all duration-300 md:opacity-0 flex flex-row-reverse items-center">
        <CopyMessage message={message} />
        <EditMessageAction chatId={chatId} role={role} isEditing={isEditing} />
      </div>
    </div>
  );
};

/**
 * The one quiet row under an answer: Copy, then `children` (Save as note), then
 * More, where Listen, `openBeside` and everything else waits.
 */
export function AnswerActions({
  message,
  feedbackScore,
  chatId,
  slug,
  isLastMessage,
  regenerateMessage,
  forkThread,
  isEditing,
  role,
  sources,
  metrics,
  openBeside,
  children,
}) {
  const [selectedFeedback, setSelectedFeedback] = useState(feedbackScore);
  const handleFeedback = async (newFeedback) => {
    const updatedFeedback =
      selectedFeedback === newFeedback ? null : newFeedback;
    await Workspace.updateChatFeedback(chatId, slug, updatedFeedback);
    setSelectedFeedback(updatedFeedback);
  };

  return (
    <div
      className="atlas-answer-actions"
      role="group"
      aria-label="Answer actions"
      data-testid="answer-actions"
    >
      <CopyAnswer message={message} />
      {children}
      {!isEditing && (
        <ActionMenu
          chatId={chatId}
          role={role}
          forkThread={forkThread}
          regenerateMessage={regenerateMessage}
          isLastMessage={isLastMessage}
          isLiked={selectedFeedback === true}
          onLike={() => handleFeedback(true)}
          sources={sources}
          metrics={metrics}
          listen={<TTSMessage slug={slug} chatId={chatId} message={message} />}
          openBeside={openBeside}
        />
      )}
    </div>
  );
}

function CopyAnswer({ message }) {
  const { copied, copyText } = useCopyText();
  const { t } = useTranslation();
  const Icon = copied ? Check : Copy;

  return (
    <button
      type="button"
      onClick={() => copyText(message)}
      className="atlas-btn atlas-btn-quiet"
    >
      <Icon size={16} aria-hidden="true" />
      {copied ? "Copied" : t("chat_window.copy")}
    </button>
  );
}

function CopyMessage({ message }) {
  const { copied, copyText } = useCopyText();
  const { t } = useTranslation();

  return (
    <button
      type="button"
      onClick={() => copyText(message)}
      data-tooltip-id="copy-assistant-text"
      data-tooltip-content={t("chat_window.copy")}
      className="atlas-btn atlas-btn-quiet atlas-icon-btn"
      aria-label={t("chat_window.copy")}
    >
      {copied ? <Check size={16} /> : <Copy size={16} />}
    </button>
  );
}

export default memo(Actions);
