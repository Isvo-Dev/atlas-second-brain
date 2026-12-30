import { useEffect, useState } from "react";
import System from "@/models/system";
import showToast from "@/utils/toast";
import Dialog from "../Dialog";

/**
 * Asks for what a provider needs before a workspace can use it, such as a key.
 * Render it only when open.
 * @param {object} props.llm - the provider, with its `options` form fields
 * @param {() => void} props.onSaved - runs once the details are saved
 */
export default function ProviderSetup({ llm, onClose, onSaved }) {
  const [settings, setSettings] = useState(null);

  useEffect(() => {
    System.keys().then((keys) => setSettings(keys ?? {}));
  }, []);

  async function handleSubmit(e) {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.target).entries());
    const { error } = await System.updateSystem(data);
    if (error) {
      showToast(`${llm.name} was not saved. ${error}`, "error");
      return;
    }
    onClose();
    onSaved();
  }

  return (
    <Dialog title={`Connect ${llm.name}`} onClose={onClose}>
      <form onSubmit={handleSubmit}>
        <div className="atlas-modal-body atlas-ws-scroll">
          <p className="atlas-help">
            Atlas needs these details once. They are used in all of Atlas.
          </p>
          {settings && llm.options(settings, { credentialsOnly: true })}
        </div>
        <div className="atlas-modal-footer">
          <button type="button" className="atlas-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="atlas-btn atlas-btn-primary"
            disabled={!settings}
          >
            Save
          </button>
        </div>
      </form>
    </Dialog>
  );
}
