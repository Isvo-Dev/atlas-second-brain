import React, { memo, useLayoutEffect, useRef, useState } from "react";
import { Info, Warning } from "@phosphor-icons/react";
import Actions, { AnswerActions } from "./Actions";
import renderMarkdown from "@/utils/chat/markdown";
import Citations from "../Citation";
import { v4 } from "uuid";
import DOMPurify from "@/utils/chat/purify";
import { isOwnAddress } from "@/utils/ownAddress.mjs";
import { EditMessageForm, useEditMessage } from "./Actions/EditMessage";
import { useWatchDeleteMessage } from "./Actions/DeleteMessage";
import {
  THOUGHT_REGEX_CLOSE,
  THOUGHT_REGEX_COMPLETE,
  THOUGHT_REGEX_OPEN,
} from "../ThoughtContainer";
import paths from "@/utils/paths";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { chatQueryRefusalResponse } from "@/utils/chat";
import HistoricalOutputs from "./HistoricalOutputs";
import HistoricalClarifyingQuestions from "./HistoricalClarifyingQuestions";
import { openImageLightbox } from "@/components/ImageLightbox";
import SaveNoteButton from "@/atlas/SaveNoteButton";
import { OpenArtifactButton } from "@/atlas/AtlasArtifactPane";
import { SkillChip, fromMessage, toMessage, useSkills } from "@/atlas/skills";
import { readableMessage } from "@/atlas/draftEdits.mjs";
import { splitAttachments } from "@/atlas/askedSource.mjs";
import SourceChip from "@/atlas/SourceChip";
import AskPassage from "@/atlas/quote/AskPassage";
import { FromPicture, PictureOffer } from "@/atlas/pictures/PictureNotices";

function hasVisibleContent(message) {
  if (!message) return false;
  const stripped = message
    .replace(new RegExp(THOUGHT_REGEX_COMPLETE, "g"), "")
    .trim();
  if (!stripped) return false;
  if (
    stripped.match(THOUGHT_REGEX_OPEN) &&
    !stripped.match(THOUGHT_REGEX_CLOSE)
  )
    return false;
  return true;
}

const HistoricalMessage = ({
  uuid: uuidProp,
  message,
  role,
  workspace,
  sources = [],
  userQuestion = "",
  attachments = [],
  error = false,
  pictureModel = null,
  readPicture = null,
  pictureLabel = null,
  feedbackScore = null,
  chatId = null,
  isLastMessage = false,
  regenerateMessage,
  saveEditedMessage,
  forkThread,
  metrics = {},
  outputs = [],
  clarifyingQuestions = [],
}) => {
  // Freeze uuid on first render. User messages arrive without a uuid and this value
  // is used as the wrapper div's `key` — a default param fallback would regenerate
  // on every render and remount the subtree, wiping TruncatableContent state.
  const [uuid] = useState(() => uuidProp ?? v4());
  const { t } = useTranslation();
  const { skills } = useSkills();
  const { isEditing } = useEditMessage({ chatId, role });
  const { isDeleted, completeDelete, onEndAnimation } = useWatchDeleteMessage({
    chatId,
    role,
  });
  const adjustTextArea = (event) => {
    const element = event.target;
    element.style.height = "auto";
    element.style.height = element.scrollHeight + "px";
  };

  const isRefusalMessage =
    role === "assistant" && message === chatQueryRefusalResponse(workspace);

  // An assistant record with no text (failed or abandoned generation) has nothing to render.
  const isUnanswered =
    role === "assistant" &&
    !message?.trim() &&
    !outputs?.length &&
    !clarifyingQuestions?.length &&
    !attachments?.length;

  if (completeDelete) return null;

  // Only under the last question: an earlier one would take the chat back.
  if (error && pictureModel)
    return (
      <PictureOffer
        reason={error}
        model={pictureModel}
        onRead={isLastMessage ? readPicture : null}
      />
    );

  if (!!error) {
    return (
      <div key={uuid} className="flex justify-start w-full">
        <div className="py-4 pl-0 pr-4 flex flex-col md:max-w-[80%]">
          <div className="p-2 rounded-lg bg-red-50 text-red-500">
            <span className="inline-block">
              <Warning className="h-4 w-4 mb-1 inline-block" /> Could not
              respond to message.
            </span>
            <p className="text-xs font-mono mt-2 border-l-2 border-red-300 pl-2 bg-red-200 p-2 rounded-sm">
              {error}
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (role === "user") {
    // The name of the skill and the question, never the long instruction.
    const sent = fromMessage(message, skills);
    if (isEditing) {
      return (
        <div key={uuid} className="flex justify-end w-full py-4 px-4">
          <EditMessageForm
            role={role}
            chatId={chatId}
            message={sent ? sent.question : message}
            skill={sent?.skill}
            attachments={attachments}
            adjustTextArea={adjustTextArea}
            saveChanges={({ editedMessage, ...edit }) =>
              saveEditedMessage({
                ...edit,
                editedMessage: sent
                  ? toMessage(sent.skill, editedMessage)
                  : editedMessage,
              })
            }
          />
        </div>
      );
    }

    return (
      <div
        key={uuid}
        onAnimationEnd={onEndAnimation}
        className={`${isDeleted ? "animate-remove" : "atlas-chat-msg"} flex justify-end w-full group`}
      >
        <div className="pt-4 px-4 flex flex-col items-end">
          <div className="atlas-user-bubble rounded-[20px] rounded-br-none px-4 py-3.5 max-w-[600px] [&_p]:m-0">
            {/* Measured again once the skills are loaded and the text is short. */}
            <TruncatableContent key={sent?.skill.id}>
              {sent && <SkillChip skill={sent.skill} />}
              {(!sent || sent.question) && (
                <div className={sent ? "mt-2" : undefined}>
                  <RenderChatContent
                    role={role}
                    message={sent ? sent.question : message}
                  />
                </div>
              )}
              <ChatAttachments attachments={attachments} />
            </TruncatableContent>
          </div>
          <Actions
            message={readableMessage(message, skills)}
            chatId={chatId}
            isEditing={isEditing}
            role={role}
          />
        </div>
      </div>
    );
  }

  return (
    <div
      key={uuid}
      onAnimationEnd={onEndAnimation}
      className={`${isDeleted ? "animate-remove" : "atlas-chat-msg"} ${isLastMessage ? "" : "atlas-msg-earlier"} flex justify-start w-full group`}
    >
      <div className="pt-1 pb-4 px-4 md:pl-0 flex flex-col w-full">
        {isEditing ? (
          <EditMessageForm
            role={role}
            chatId={chatId}
            message={message}
            attachments={attachments}
            adjustTextArea={adjustTextArea}
            saveChanges={saveEditedMessage}
          />
        ) : (
          <div className="break-words">
            <HistoricalClarifyingQuestions surveys={clarifyingQuestions} />
            {isUnanswered ? (
              <div className="flex items-center gap-x-1.5 text-xs font-mono text-zinc-400 light:text-slate-500">
                <Warning className="h-4 w-4 shrink-0" />
                <p className="!m-0">{t("chat.no_response")}</p>
              </div>
            ) : (
              <AskPassage>
                <RenderChatContent role={role} message={message} />
              </AskPassage>
            )}
            {isRefusalMessage && (
              <Link
                data-tooltip-id="query-refusal-info"
                data-tooltip-content={`${t("chat.refusal.tooltip-description")}`}
                className="!no-underline group !flex w-fit"
                to={paths.chatModes()}
                target="_blank"
              >
                <div className="flex flex-row items-center gap-x-1 group-hover:opacity-100 opacity-60 w-fit">
                  <Info className="text-theme-text-secondary" />
                  <p className="!m-0 !p-0 text-theme-text-secondary !no-underline text-xs cursor-pointer">
                    {t("chat.refusal.tooltip-title")}
                  </p>
                </div>
              </Link>
            )}
            <ChatAttachments attachments={attachments} />
            <HistoricalOutputs outputs={outputs} />
            {metrics?.truncated && (
              <div className="flex items-center gap-x-1.5 mt-2 text-xs text-amber-400 light:text-amber-600">
                <Warning className="h-4 w-4 shrink-0" />
                <p className="!m-0">{t("chat.token_limit_reached")}</p>
              </div>
            )}
          </div>
        )}
        {pictureLabel && hasVisibleContent(message) && !isRefusalMessage && (
          <FromPicture label={pictureLabel} />
        )}
        {role === "assistant" && (
          <Citations sources={sources} workspaceSlug={workspace?.slug} />
        )}
        {hasVisibleContent(message) && (
          <AnswerActions
            message={message}
            feedbackScore={feedbackScore}
            chatId={chatId}
            slug={workspace?.slug}
            isLastMessage={isLastMessage}
            regenerateMessage={regenerateMessage}
            isEditing={isEditing}
            role={role}
            forkThread={forkThread}
            sources={sources}
            metrics={metrics}
            openBeside={
              role === "assistant" &&
              !isRefusalMessage && (
                <OpenArtifactButton
                  workspaceSlug={workspace?.slug}
                  chatId={chatId}
                  question={readableMessage(userQuestion, skills)}
                  content={message}
                  sources={sources}
                />
              )
            }
          >
            {role === "assistant" && !isRefusalMessage && (
              <SaveNoteButton
                workspace={workspace}
                question={readableMessage(userQuestion, skills)}
                answer={message}
                sources={sources}
              />
            )}
          </AnswerActions>
        )}
      </div>
    </div>
  );
};

export default memo(
  HistoricalMessage,
  // Skip re-render the historical message:
  // - if the content is the exact same
  // - AND (not streaming)
  // - the lastMessage status is the same (regen icon)
  // - the chatID matches between renders. (feedback icons)
  // - the metrics are the same (metrics are updated in real time)
  (prevProps, nextProps) => {
    return (
      prevProps.message === nextProps.message &&
      prevProps.userQuestion === nextProps.userQuestion &&
      prevProps.workspace?.slug === nextProps.workspace?.slug &&
      prevProps.isLastMessage === nextProps.isLastMessage &&
      prevProps.chatId === nextProps.chatId &&
      prevProps.pictureLabel === nextProps.pictureLabel &&
      (!nextProps.pictureModel ||
        prevProps.readPicture === nextProps.readPicture) &&
      JSON.stringify(prevProps.metrics) === JSON.stringify(nextProps.metrics) &&
      JSON.stringify(prevProps.sources) === JSON.stringify(nextProps.sources) &&
      JSON.stringify(prevProps.clarifyingQuestions) ===
        JSON.stringify(nextProps.clarifyingQuestions)
    );
  }
);

/**
 * Renders the attached source as a label, and images as clickable thumbnails that open in the lightbox.
 * Other attachment types may be supported here in the future.
 */
function ChatAttachments({ attachments = [] }) {
  const { images: all, source } = splitAttachments(attachments);
  // Saved through the access-key interface, one can hold a web address.
  const images = all.filter((a) => isOwnAddress(a.contentString));
  if (!images.length && !source) return null;
  return (
    <div className="flex flex-wrap gap-4 mt-4">
      {source && <SourceChip source={source} />}
      {images.map((item, index) => (
        <button
          type="button"
          key={item.name}
          onClick={() => openImageLightbox(images, index)}
          className="p-0 border-none bg-transparent cursor-pointer hover:opacity-80 transition-opacity"
        >
          <img
            alt={`Attachment: ${item.name}`}
            src={item.contentString}
            className="w-[120px] h-[120px] object-cover rounded-lg"
          />
        </button>
      ))}
    </div>
  );
}

function TruncatableContent({ children }) {
  const contentRef = useRef(null);
  const [isExpanded, setIsExpanded] = useState(false);
  const [isOverflowing, setIsOverflowing] = useState(false);
  const { t } = useTranslation();

  // useLayoutEffect (not useEffect) so collapse applies before paint — avoids a
  // one-frame flash of uncollapsed content on mount.
  useLayoutEffect(() => {
    if (contentRef.current) {
      setIsOverflowing(contentRef.current.scrollHeight > 250);
    }
  }, []);

  const showTruncation = !isExpanded && isOverflowing;

  return (
    <>
      <div className="relative">
        <div
          ref={contentRef}
          className={showTruncation ? "max-h-[250px] overflow-hidden" : ""}
        >
          {children}
        </div>
        {showTruncation && (
          <div
            className="absolute bottom-0 left-0 right-0 h-[36px] pointer-events-none"
            style={{
              background: "linear-gradient(transparent, var(--atlas-bubble))",
            }}
          />
        )}
      </div>
      {isOverflowing && (
        <button
          onClick={() => setIsExpanded(!isExpanded)}
          className="text-zinc-300 light:text-slate-700 hover:text-white light:hover:text-slate-900 text-xs font-medium leading-4 mt-2"
        >
          {isExpanded ? t("chat_window.see_less") : t("chat_window.see_more")}
        </button>
      )}
    </>
  );
}

const RenderChatContent = memo(
  ({ role, message }) => {
    // If the message is not from the assistant, we can render it directly
    // as normal since the user cannot think (lol)
    if (role !== "assistant")
      return (
        <span
          dir="auto"
          className="flex flex-col gap-y-1 text-white light:text-slate-900"
          dangerouslySetInnerHTML={{
            __html: DOMPurify.sanitize(renderMarkdown(message)),
          }}
        />
      );
    if (!message) return null;

    // Thought segments are rendered by the activity chain (buildMessages
    // splits them out) - this only renders the visible remainder.
    if (
      message.match(THOUGHT_REGEX_OPEN) &&
      !message.match(THOUGHT_REGEX_CLOSE)
    )
      return null;
    const msgToRender = message.replace(THOUGHT_REGEX_COMPLETE, "");
    if (!msgToRender.trim().length) return null;

    return (
      <span
        dir="auto"
        className="flex flex-col gap-y-1 text-white light:text-slate-900"
        dangerouslySetInnerHTML={{
          __html: DOMPurify.sanitize(renderMarkdown(msgToRender)),
        }}
      />
    );
  },
  (prevProps, nextProps) => {
    return (
      prevProps.role === nextProps.role &&
      prevProps.message === nextProps.message
    );
  }
);
