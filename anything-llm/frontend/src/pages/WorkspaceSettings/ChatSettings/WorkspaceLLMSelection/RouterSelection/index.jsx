import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import paths from "@/utils/paths";
import ModelRouter from "@/models/modelRouter";
import { useAutosaveForm } from "@/components/AutosaveForm";
import Field from "../../../Field";

export default function RouterSelection({ workspace }) {
  const [routers, setRouters] = useState([]);
  const [loading, setLoading] = useState(true);
  const { save } = useAutosaveForm();

  useEffect(() => {
    async function fetchRouters() {
      const results = await ModelRouter.getAll();
      setRouters(results);
      setLoading(false);
    }
    fetchRouters();
  }, []);

  // Save only after list is ready
  useEffect(() => {
    if (!loading) save();
  }, [loading]);

  if (loading) return <p className="atlas-help">Loading.</p>;

  if (routers.length === 0) {
    return (
      <p className="atlas-help">
        There are no rules for choosing a model yet.{" "}
        <Link to={paths.settings.modelRouters()} className="underline">
          Make one first
        </Link>
        .
      </p>
    );
  }

  return (
    <Field
      id="atlas-ws-router"
      name="router_id"
      label="Rules for choosing a model"
      help="Atlas picks the model for each question with these rules."
    >
      <select
        id="atlas-ws-router"
        name="router_id"
        defaultValue={workspace?.router_id || ""}
        className="atlas-input"
        aria-describedby="atlas-ws-router-help"
        required
      >
        <option value="">Choose</option>
        {routers.map((router) => (
          <option key={router.id} value={router.id}>
            {router.name}
            {router.description ? `: ${router.description}` : ""}
          </option>
        ))}
      </select>
    </Field>
  );
}
