import { useContext, useLayoutEffect, useRef } from "react";
import { useParams } from "react-router-dom";
import { Eraser } from "@phosphor-icons/react";
import { DndUploaderContext } from "@/components/WorkspaceChat/ChatContainer/DnDWrapper";
import { PROMPT_INPUT_ID } from "@/components/WorkspaceChat/ChatContainer/PromptInput";
import { comeBack } from "./opening.mjs";
import { useTemporaryChat } from "./useTemporaryChat";

const NOTHING = { source: null, quote: null, remove() {} };

/** Starts a temporary chat. In one, the bar on top is the way out. */
export default function TemporaryChatButton({
  workspace,
  threadSlug,
  isSending = false,
  about = NOTHING,
}) {
  const params = useParams();
  const { files = [] } = useContext(DndUploaderContext) ?? {};
  // As they are when the temporary chat is there, not at the click.
  const partsRef = useRef({ files, about });
  useLayoutEffect(() => {
    partsRef.current = { files, about };
  });
  const { active, start } = useTemporaryChat({
    workspace,
    threadSlug: threadSlug ?? params.threadSlug ?? null,
    isHome: !params.slug,
  });
  const chat = threadSlug ?? params.threadSlug ?? workspace?.slug;
  useLayoutEffect(() => {
    const box = document.getElementById(PROMPT_INPUT_ID);
    if (box) comeBack(box, chat, () => partsRef.current);
  }, [chat]);

  if (active) return null;
  return (
    <button
      type="button"
      data-testid="atlas-temp-chat-btn"
      className="atlas-btn atlas-btn-quiet"
      onClick={() => start(() => partsRef.current)}
      disabled={isSending}
      aria-label="Temporary chat"
      title="Start a chat that is deleted when you end it"
    >
      <Eraser size={16} aria-hidden="true" />
      <span className="atlas-composer-label">Temporary chat</span>
    </button>
  );
}
