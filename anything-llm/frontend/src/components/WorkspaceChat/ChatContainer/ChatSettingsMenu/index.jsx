import { useRef, useState } from "react";
import { SlidersHorizontal } from "@phosphor-icons/react";
import useLoginMode from "@/hooks/useLoginMode";
import AnchoredMenu from "../AnchoredMenu";
import TextSizeRow from "./TextSize";
import MemoriesRow from "./Memories";
import ExportRow from "./Export";

/** How the chat looks, what Atlas remembers, and a copy of the chat. */
export default function ChatSettingsMenu({
  history = [],
  workspace = null,
  threadSlug = null,
}) {
  const hasUserIcon = useLoginMode() !== null;
  const [open, setOpen] = useState(false);
  const buttonRef = useRef(null);
  const close = () => setOpen(false);

  return (
    <div
      className={`absolute top-2 z-30 ${hasUserIcon ? "right-[52px] md:right-[62px]" : "right-3 md:right-4"}`}
      data-testid="atlas-chat-settings-menu"
    >
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen(!open)}
        aria-label="Chat display settings"
        aria-haspopup="dialog"
        aria-expanded={open}
        className="atlas-btn atlas-btn-quiet atlas-icon-btn"
      >
        <SlidersHorizontal size={18} aria-hidden="true" />
      </button>
      {open && (
        <AnchoredMenu
          anchorRef={buttonRef}
          label="Chat display settings"
          onClose={close}
        >
          <TextSizeRow />
          <MemoriesRow onClose={close} />
          <ExportRow
            history={history}
            workspace={workspace}
            threadSlug={threadSlug}
            onClose={close}
          />
        </AnchoredMenu>
      )}
    </div>
  );
}
