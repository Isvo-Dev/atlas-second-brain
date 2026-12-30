import { useAutosaveForm } from "@/components/AutosaveForm";
import { answerRule } from "@/atlas/answerRule.mjs";
import Field from "../../Field";

// New workspaces start with the first one.
const RULES = ["automatic", "query", "chat"];

export default function ChatModeSelection({ workspace }) {
  const { save } = useAutosaveForm();
  const current = workspace?.chatMode || "chat";

  return (
    <Field
      group
      id="atlas-ws-rule"
      name="chatMode"
      label="What answers are based on"
    >
      <div className="atlas-ws-choices">
        {RULES.map((id) => {
          const { label, text } = answerRule(id);
          return (
            <label key={id} className="atlas-ws-choice">
              <input
                type="radio"
                name="chatMode"
                value={id}
                defaultChecked={current === id}
                onChange={save}
              />
              <span>
                <span className="atlas-ws-label">
                  {label}
                  {id === RULES[0] && " (usual choice)"}
                </span>
                <span className="atlas-help">{text}</span>
              </span>
            </label>
          );
        })}
      </div>
    </Field>
  );
}
