import Field from "../../Field";

// We dont support all vectorDBs yet for reranking due to complexities of how each provider
// returns information. We need to normalize the response data so Reranker can be used for each provider.
const supportedVectorDBs = ["lancedb"];

export default function VectorSearchMode({ workspace, vectorDB }) {
  if (!supportedVectorDBs.includes(vectorDB)) return null;

  return (
    <Field
      id="atlas-ws-search-mode"
      name="vectorSearchMode"
      label="Way of searching"
      help="Careful compares the passages a second time. It picks better ones, but answers start later."
    >
      <select
        id="atlas-ws-search-mode"
        name="vectorSearchMode"
        defaultValue={workspace?.vectorSearchMode ?? "default"}
        className="atlas-input atlas-ws-short"
        aria-describedby="atlas-ws-search-mode-help"
        required={true}
      >
        <option value="default">Quick (usual choice)</option>
        <option value="rerank">Careful</option>
      </select>
    </Field>
  );
}
