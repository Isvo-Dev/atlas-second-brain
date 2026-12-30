import AutosaveForm from "@/components/AutosaveForm";
import More from "../More";
import { saveWorkspaceForm } from "../saveWorkspaceForm";
import ChatHistorySettings from "./ChatHistorySettings";
import ChatPromptSettings from "./ChatPromptSettings";
import ChatTemperatureSettings from "./ChatTemperatureSettings";
import ChatModeSelection from "./ChatModeSelection";
import WorkspaceLLMSelection from "./WorkspaceLLMSelection";
import ChatQueryRefusalResponse from "./ChatQueryRefusalResponse";

export default function ChatSettings({ workspace, settings }) {
  return (
    <AutosaveForm
      onSave={(formEl) => saveWorkspaceForm(workspace.slug, formEl)}
      className="atlas-card"
    >
      <ChatModeSelection workspace={workspace} />
      <ChatPromptSettings workspace={workspace} />
      <ChatHistorySettings workspace={workspace} />
      <More>
        <ChatTemperatureSettings workspace={workspace} />
        <ChatQueryRefusalResponse workspace={workspace} />
        <WorkspaceLLMSelection settings={settings} workspace={workspace} />
      </More>
    </AutosaveForm>
  );
}
