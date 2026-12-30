import { useState } from "react";
import { PERMISSIONS, permissionsFor } from "@/utils/permissions";
import Admin from "@/models/admin";
import showToast from "@/utils/toast";
import Dialog from "../../Dialog";

/** Render it only when open, so that it starts from the saved members. */
export default function AddMemberModal({ workspace, users, onClose, onSaved }) {
  const [searchTerm, setSearchTerm] = useState("");
  const [selected, setSelected] = useState(workspace.userIds || []);

  const found = users
    .filter((user) =>
      user.username.toLowerCase().includes(searchTerm.toLowerCase())
    )
    // Users who reach every workspace do not need to be added to one.
    .filter(
      (user) => !permissionsFor(user).includes(PERMISSIONS.workspacesViewAll)
    )
    .map(({ id, username }) => ({ id, username }));

  function choose(ids, checked) {
    setSelected((current) => {
      const others = current.filter((id) => !ids.includes(id));
      return checked ? [...others, ...ids] : others;
    });
  }

  async function handleSubmit(e) {
    e.preventDefault();
    const { success, error } = await Admin.updateUsersInWorkspace(
      workspace.id,
      selected
    );
    if (!success) {
      showToast(`The members were not saved. ${error || ""}`, "error");
      return;
    }
    showToast("Members saved.", "success");
    onSaved();
    onClose();
  }

  return (
    <Dialog title="Choose members" onClose={onClose}>
      <form onSubmit={handleSubmit}>
        <div className="atlas-modal-body atlas-ws-scroll">
          <input
            type="search"
            className="atlas-input"
            aria-label="Search for a person"
            placeholder="Search for a person"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
          {found.length === 0 && <p className="atlas-help">Nobody found.</p>}
          {found.length > 1 && (
            <label className="atlas-ws-check">
              <input
                type="checkbox"
                checked={found.every(({ id }) => selected.includes(id))}
                onChange={(e) =>
                  choose(
                    found.map(({ id }) => id),
                    e.target.checked
                  )
                }
              />
              Select all
            </label>
          )}
          {found.map(({ id, username }) => (
            <label key={id} className="atlas-ws-check">
              <input
                type="checkbox"
                checked={selected.includes(id)}
                onChange={(e) => choose([id], e.target.checked)}
              />
              {username}
            </label>
          ))}
        </div>
        <div className="atlas-modal-footer">
          <button type="button" className="atlas-btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="atlas-btn atlas-btn-primary">
            Save
          </button>
        </div>
      </form>
    </Dialog>
  );
}
