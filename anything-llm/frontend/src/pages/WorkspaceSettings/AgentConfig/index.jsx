import { Link } from "react-router-dom";
import { PERMISSIONS, userCan } from "@/utils/permissions";
import AutosaveForm from "@/components/AutosaveForm";
import paths from "@/utils/paths";
import useUser from "@/hooks/useUser";
import { saveWorkspaceForm } from "../saveWorkspaceForm";
import AgentLLMSelection from "./AgentLLMSelection";
import WebAccessCard from "./WebAccessCard";

export default function WorkspaceAgentConfiguration({ workspace, settings }) {
  const { user } = useUser();

  return (
    <>
      <AutosaveForm
        onSave={(formEl) => saveWorkspaceForm(workspace.slug, formEl)}
        className="atlas-card"
      >
        <AgentLLMSelection settings={settings} workspace={workspace} />
      </AutosaveForm>
      {userCan(user, PERMISSIONS.aiProvidersManage) && (
        <WebAccessCard key={workspace.slug} workspace={workspace} />
      )}
      {userCan(user, PERMISSIONS.agentSkillsManage) && (
        <section className="atlas-card atlas-ws-field">
          <h2 className="atlas-ws-label">Which skills Atlas has</h2>
          <p className="atlas-help">
            Turn skills on or off. This counts for all workspaces.
          </p>
          <div>
            <Link to={paths.settings.agentSkills()} className="atlas-btn">
              Choose skills
            </Link>
          </div>
        </section>
      )}
    </>
  );
}
