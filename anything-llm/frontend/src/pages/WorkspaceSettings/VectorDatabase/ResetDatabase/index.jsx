import { useState } from "react";
import Workspace from "@/models/workspace";
import showToast from "@/utils/toast";

export default function ResetDatabase({ workspace }) {
  const [resetting, setResetting] = useState(false);

  const resetVectorDatabase = async () => {
    if (
      !window.confirm(
        `Remove all sources from "${workspace.name}"? To use them here again, you must add them again.`
      )
    )
      return;

    setResetting(true);
    const success = await Workspace.wipeVectorDb(workspace.slug);
    showToast(
      success
        ? "All sources were removed from this workspace."
        : "The sources could not be removed. Try again.",
      success ? "success" : "error",
      { clear: true }
    );
    setResetting(false);
  };

  return (
    <div className="atlas-ws-field">
      <h3 className="atlas-ws-label">Start again without sources</h3>
      <p className="atlas-help">
        Removes all sources from this workspace. The chats stay. You can add
        sources again afterwards.
      </p>
      <div>
        <button
          disabled={resetting}
          onClick={resetVectorDatabase}
          type="button"
          className="atlas-btn atlas-ws-danger"
        >
          {resetting ? "Removing" : "Remove all sources"}
        </button>
      </div>
    </div>
  );
}
