import Admin from "@/models/admin";
import { useEffect, useState } from "react";
import AddMemberModal from "./AddMemberModal";
import WorkspaceMemberRow from "./WorkspaceMemberRow";

async function readMembers(workspaceId) {
  const [users, members, workspaces] = await Promise.all([
    Admin.users(),
    Admin.workspaceUsers(workspaceId),
    Admin.workspaces(),
  ]);
  // This one also has `userIds`, the people who can open the workspace.
  const adminWorkspace = workspaces.find(({ id }) => id === workspaceId);
  return { users, members, adminWorkspace };
}

export default function Members({ workspace }) {
  const [data, setData] = useState(null);
  const [choosing, setChoosing] = useState(false);

  useEffect(() => {
    readMembers(workspace.id).then(setData);
  }, [workspace.id]);

  if (!data) return <p className="atlas-help">Loading.</p>;
  const { users, members, adminWorkspace } = data;

  return (
    <section className="atlas-card">
      <div className="atlas-card-header">
        <div>
          <h2 className="atlas-card-title">Members</h2>
          <p className="atlas-card-desc">People who can open this workspace.</p>
        </div>
        <button
          type="button"
          className="atlas-btn"
          disabled={!adminWorkspace}
          onClick={() => setChoosing(true)}
        >
          Choose members
        </button>
      </div>
      {members.length > 0 ? (
        <table className="atlas-ws-table">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Role</th>
              <th scope="col">Added</th>
            </tr>
          </thead>
          <tbody>
            {members.map((user, index) => (
              <WorkspaceMemberRow key={index} user={user} />
            ))}
          </tbody>
        </table>
      ) : (
        <p className="atlas-help">Nobody was added yet.</p>
      )}
      {choosing && (
        <AddMemberModal
          users={users}
          workspace={adminWorkspace}
          onClose={() => setChoosing(false)}
          onSaved={() => readMembers(workspace.id).then(setData)}
        />
      )}
    </section>
  );
}
