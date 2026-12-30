import Field from "../../Field";

export default function MaxContextSnippets({ workspace }) {
  return (
    <Field
      id="atlas-ws-passages"
      name="topN"
      label="How many passages Atlas reads for one answer"
      help="A passage is a short piece of a source. 6 is the usual choice. More passages can make an answer fuller, but also slower."
    >
      <input
        id="atlas-ws-passages"
        name="topN"
        type="number"
        min={1}
        max={200}
        step={1}
        onWheel={(e) => e.target.blur()}
        defaultValue={workspace?.topN ?? 6}
        className="atlas-input atlas-ws-number"
        aria-describedby="atlas-ws-passages-help"
        required={true}
        autoComplete="off"
      />
    </Field>
  );
}
