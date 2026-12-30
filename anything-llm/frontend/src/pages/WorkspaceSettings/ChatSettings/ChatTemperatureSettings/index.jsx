import Field from "../../Field";

export default function ChatTemperatureSettings({ workspace }) {
  return (
    <Field
      id="atlas-ws-temperature"
      name="openAiTemp"
      label="How freely Atlas writes (temperature)"
      help="Leave it empty for the model's normal setting. 0 keeps answers steady, 1 makes them more varied."
    >
      <input
        id="atlas-ws-temperature"
        name="openAiTemp"
        type="number"
        min={0.0}
        step={0.1}
        onWheel={(e) => e.target.blur()}
        defaultValue={workspace?.openAiTemp ?? ""}
        className="atlas-input atlas-ws-number"
        aria-describedby="atlas-ws-temperature-help"
        placeholder="Normal"
        autoComplete="off"
      />
    </Field>
  );
}
