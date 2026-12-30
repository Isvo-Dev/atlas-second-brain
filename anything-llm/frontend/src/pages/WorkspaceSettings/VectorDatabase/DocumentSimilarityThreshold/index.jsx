import Field from "../../Field";

const CHOICES = [
  { value: 0.5, label: "Normal (usual choice)" },
  { value: 0.75, label: "Strict: only very close matches" },
  { value: 0.25, label: "Loose: also weaker matches" },
  { value: 0, label: "Everything: no limit" },
];

export default function DocumentSimilarityThreshold({ workspace }) {
  const current = workspace?.similarityThreshold ?? 0.5;
  return (
    <Field
      id="atlas-ws-similarity"
      name="similarityThreshold"
      label="How well a passage must fit your question"
      help="Choose Loose if Atlas misses things that are in your sources. Choose Strict if answers wander off."
    >
      <select
        id="atlas-ws-similarity"
        name="similarityThreshold"
        defaultValue={current}
        className="atlas-input atlas-ws-short"
        aria-describedby="atlas-ws-similarity-help"
        required={true}
      >
        {CHOICES.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label}
          </option>
        ))}
        {/* Without its own line, a value set elsewhere would be saved as the first choice. */}
        {!CHOICES.some((choice) => choice.value === current) && (
          <option value={current}>Set elsewhere ({current})</option>
        )}
      </select>
    </Field>
  );
}
