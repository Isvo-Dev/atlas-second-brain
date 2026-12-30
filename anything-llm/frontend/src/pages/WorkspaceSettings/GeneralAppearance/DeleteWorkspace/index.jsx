import { useState } from "react";
import Workspace from "@/models/workspace";
import paths from "@/utils/paths";
import showToast from "@/utils/toast";

export default function DeleteWorkspace({ workspace }) {
  const [deleting, setDeleting] = useState(false);

  const deleteWorkspace = async () => {
    if (
      !window.confirm(
        `Delete "${workspace.name}" and all its chats? This cannot be undone.`
      )
    )
      return;

    setDeleting(true);
    const success = await Workspace.delete(workspace.slug);
    if (!success) {
      showToast("The workspace could not be deleted.", "error", {
        clear: true,
      });
      setDeleting(false);
      return;
    }

    window.location = paths.home();
  };

  return (
    <section className="atlas-card atlas-ws-field">
      <h2 className="atlas-ws-label">Delete this workspace</h2>
      <p className="atlas-help">
        Deletes the workspace and its chats for everyone. This cannot be undone.
      </p>
      <div>
        <button
          disabled={deleting}
          onClick={deleteWorkspace}
          type="button"
          className="atlas-btn atlas-ws-danger"
        >
          {deleting ? "Deleting" : "Delete workspace"}
        </button>
      </div>
    </section>
  );
}
