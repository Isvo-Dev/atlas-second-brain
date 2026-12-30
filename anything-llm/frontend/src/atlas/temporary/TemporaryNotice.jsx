import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import { useLocation, useNavigate, useNavigation } from "react-router-dom";
import { Eraser, X } from "@phosphor-icons/react";
import paths from "@/utils/paths";
import { readPromptInputDraft } from "@/hooks/usePromptInputStorage";
import {
  enterHint,
  getVersion,
  getWaiting,
  setLoading,
  subscribe,
} from "./opening.mjs";
import { fileStays } from "./copies";
import "./temporary.css";

const useWay = () => useSyncExternalStore(subscribe, getVersion);

/** Lies over every page. Says where the question is when its temporary chat was not waited for. */
export default function TemporaryNotice() {
  useWay();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const loading = useNavigation().location?.pathname ?? null;
  useLayoutEffect(() => setLoading(loading), [loading]);
  // Only until the next page: nothing else leads to the temporary chat.
  const [hiddenOn, setHiddenOn] = useState(null);
  useLayoutEffect(() => setHiddenOn(null), [pathname]);

  const chat = getWaiting().find(({ workspace, thread, files, about }) => {
    const path = paths.workspace.thread(workspace, thread);
    if ([pathname, loading].includes(path)) return false;
    if (about.source || about.quote || files.length > 0) return true;
    return Boolean(readPromptInputDraft(thread));
  });
  if (!chat || hiddenOn === pathname) return null;
  return (
    <div
      className="atlas-notice atlas-temporary-notice"
      role="status"
      data-testid="atlas-temporary-notice"
    >
      <Eraser size={18} aria-hidden="true" />
      <p>
        Your question is still in the temporary chat. It was not sent.
        {chat.copyIn && ` ${fileStays(chat.copyIn)}`}
      </p>
      <button
        type="button"
        className="atlas-btn"
        onClick={() =>
          navigate(paths.workspace.thread(chat.workspace, chat.thread))
        }
      >
        Open the temporary chat
      </button>
      <button
        type="button"
        className="atlas-btn atlas-btn-quiet"
        aria-label="Hide this message"
        onClick={() => setHiddenOn(pathname)}
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}

/** Above a message box where Enter was pressed before the temporary chat was there. */
export function EnterHint({ chat }) {
  useWay();
  const hint = enterHint(chat);
  if (!hint) return null;
  return (
    <div
      className="atlas-notice atlas-draft-notice"
      role="status"
      data-testid="atlas-temporary-hint"
    >
      <p className="atlas-draft-notice-text">{hint}</p>
    </div>
  );
}
