import { useEffect, useState } from "react";
import PromptHistory from "@/models/promptHistory";
import showToast from "@/utils/toast";
import Dialog from "../../../Dialog";
import PromptHistoryItem from "./PromptHistoryItem";

/** Earlier instructions of a workspace. Render it only when open. */
export default function ChatPromptHistory({
  workspaceSlug,
  onRestore,
  onClose,
}) {
  const [history, setHistory] = useState(null);

  useEffect(() => {
    PromptHistory.forWorkspace(workspaceSlug).then(setHistory);
  }, [workspaceSlug]);

  async function remove(question, request, left) {
    if (!window.confirm(question)) return;
    const { success } = await request();
    if (success) setHistory(left);
    else showToast("This could not be deleted. Try again.", "error");
  }

  return (
    <Dialog title="Earlier versions" onClose={onClose}>
      <div className="atlas-modal-body atlas-ws-scroll">
        {history === null && <p className="atlas-help">Loading.</p>}
        {history?.length === 0 && (
          <p className="atlas-help">
            There are none yet. Atlas keeps the old text each time you change
            the instructions.
          </p>
        )}
        {history?.map((item) => (
          <PromptHistoryItem
            key={item.id}
            {...item}
            onRestore={() => onRestore(item.prompt)}
            onDelete={() =>
              remove(
                "Delete this version?",
                () => PromptHistory.delete(workspaceSlug, item.id),
                (items) => items.filter(({ id }) => id !== item.id)
              )
            }
          />
        ))}
      </div>
      {history?.length > 0 && (
        <div className="atlas-modal-footer">
          <button
            type="button"
            className="atlas-btn atlas-ws-danger"
            onClick={() =>
              remove(
                "Delete all earlier versions?",
                () => PromptHistory.clearAll(workspaceSlug),
                []
              )
            }
          >
            Delete all
          </button>
        </div>
      )}
    </Dialog>
  );
}
