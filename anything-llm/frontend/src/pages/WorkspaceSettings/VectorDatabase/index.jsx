import AutosaveForm from "@/components/AutosaveForm";
import More from "../More";
import { saveWorkspaceForm } from "../saveWorkspaceForm";
import MaxContextSnippets from "./MaxContextSnippets";
import DocumentSimilarityThreshold from "./DocumentSimilarityThreshold";
import ResetDatabase from "./ResetDatabase";
import VectorCount from "./VectorCount";
import VectorSearchMode from "./VectorSearchMode";

export default function VectorDatabase({ workspace, settings }) {
  return (
    <AutosaveForm
      onSave={(formEl) => saveWorkspaceForm(workspace.slug, formEl)}
      className="atlas-card"
    >
      <MaxContextSnippets workspace={workspace} />
      <DocumentSimilarityThreshold workspace={workspace} />
      <More>
        <VectorSearchMode workspace={workspace} vectorDB={settings.VectorDB} />
        <VectorCount workspace={workspace} />
        <ResetDatabase workspace={workspace} />
      </More>
    </AutosaveForm>
  );
}
