import AutosaveForm from "@/components/AutosaveForm";
import More from "../More";
import { saveWorkspaceForm } from "../saveWorkspaceForm";
import WorkspaceName from "./WorkspaceName";
import SuggestedChatMessages from "./SuggestedChatMessages";
import DeleteWorkspace from "./DeleteWorkspace";

export default function GeneralInfo({ workspace, settings, onRename }) {
  async function handleUpdate(formEl) {
    const saved = await saveWorkspaceForm(workspace.slug, formEl);
    if (saved) onRename(formEl.elements.namedItem("name").value);
    return saved;
  }

  return (
    <>
      <AutosaveForm onSave={handleUpdate} className="atlas-card">
        <WorkspaceName workspace={workspace} />
      </AutosaveForm>
      <section className="atlas-card">
        <More>
          <SuggestedChatMessages slug={workspace.slug} />
        </More>
      </section>
      {settings.WorkspaceDeletionProtection !== true && (
        <DeleteWorkspace workspace={workspace} />
      )}
    </>
  );
}
