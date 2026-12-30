import { chatQueryRefusalResponse } from "@/utils/chat";
import { answerRule } from "@/atlas/answerRule.mjs";
import Field from "../../Field";

export default function ChatQueryRefusalResponse({ workspace }) {
  return (
    <Field
      id="atlas-ws-refusal"
      name="queryRefusalResponse"
      label="What Atlas says when it finds nothing"
      help={`Used with "${answerRule("query").label}", when your sources have no answer.`}
    >
      <textarea
        id="atlas-ws-refusal"
        name="queryRefusalResponse"
        rows={2}
        defaultValue={chatQueryRefusalResponse(workspace)}
        className="atlas-input atlas-ws-text"
        aria-describedby="atlas-ws-refusal-help"
        required={true}
        autoComplete="off"
      />
    </Field>
  );
}
