import Field from "../../Field";

export default function ChatHistorySettings({ workspace }) {
  return (
    <Field
      id="atlas-ws-history"
      name="openAiHistory"
      label="How many earlier messages Atlas remembers in a chat"
      help="20 is the usual choice. With more, Atlas looks further back, but answers can be slower."
    >
      <input
        id="atlas-ws-history"
        name="openAiHistory"
        type="number"
        min={0}
        step={1}
        onWheel={(e) => e.target.blur()}
        defaultValue={workspace?.openAiHistory ?? 20}
        className="atlas-input atlas-ws-number"
        aria-describedby="atlas-ws-history-help"
        required={true}
        autoComplete="off"
      />
    </Field>
  );
}
