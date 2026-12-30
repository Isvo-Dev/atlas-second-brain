import System from "@/models/system";
import { useEffect, useState } from "react";

export default function VectorCount({ workspace }) {
  const [total, setTotal] = useState(null);

  useEffect(() => {
    System.totalIndexes(workspace.slug).then(setTotal);
  }, [workspace.slug]);

  return (
    <div className="atlas-ws-field">
      <h3 className="atlas-ws-label">Passages Atlas can search here</h3>
      <p className="atlas-help">{total ?? "Counting."}</p>
    </div>
  );
}
