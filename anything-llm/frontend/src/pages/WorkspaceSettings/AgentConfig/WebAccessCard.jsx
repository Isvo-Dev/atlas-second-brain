import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";
import AtlasAPI from "@/atlas/api";
import { isGeneralChat } from "@/atlas/chatScope.mjs";
import { newestOnly, whenLookedAt } from "@/atlas/whenLookedAt.mjs";
import paths from "@/utils/paths";

const SKILLS = {
  "web-browsing": "Web Search",
  "web-scraping": "Scrape websites",
};

/** Whether the agent may use the web in this workspace, or in normal chats. Off until a person allows it. */
export default function WebAccessCard({ workspace }) {
  const id = useId();
  const normalChats = isGeneralChat(workspace);
  const [allowed, setAllowed] = useState(null);
  const [skillsOff, setSkillsOff] = useState([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  // Answers can arrive out of order: only the newest request may show, and nothing is read while a change is saved.
  const requests = useRef(null);
  const busy = useRef(false);

  const show = (policy) => {
    setAllowed(policy.webSearch);
    setSkillsOff(policy.skillsOff ?? []);
  };
  const load = useCallback(() => {
    if (busy.current) return;
    requests.current ??= newestOnly();
    const newest = requests.current.begin();
    setError(null);
    AtlasAPI.getWorkspacePolicy(workspace.slug).then(
      (policy) => newest() && show(policy),
      (err) => newest() && setError(err.message)
    );
  }, [workspace.slug]);
  useEffect(load, [load]);
  // A second window may have changed the switch: read it again when this one is looked at.
  useEffect(() => whenLookedAt(window, document, load), [load]);

  // The box stays enabled while saving, because disabling drops the focus.
  async function change(webSearch) {
    if (saving) return;
    setSaving(true);
    setError(null);
    busy.current = true;
    requests.current ??= newestOnly();
    requests.current.begin(); // an earlier read that is still on its way no longer counts
    try {
      const policy = await AtlasAPI.changeWorkspacePolicy(workspace.slug, {
        webSearch,
      });
      show(policy);
    } catch (err) {
      setError(err.message);
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  return (
    <section
      className="atlas-card atlas-ws-field"
      data-testid="atlas-web-access"
      aria-busy={saving}
    >
      <h2 className={normalChats ? "atlas-card-title" : "atlas-ws-label"}>
        {normalChats ? "Using the web in normal chats" : "Using the web"}
      </h2>
      {allowed !== null && (
        <label className="atlas-ws-check">
          <input
            type="checkbox"
            checked={allowed}
            aria-describedby={`${id}-help`}
            onChange={(e) => change(e.target.checked)}
          />
          Atlas may ask to search the web and to read web pages
        </label>
      )}
      <p id={`${id}-help`} className="atlas-help">
        Before each search you see the exact words and the service that gets
        them, and before each page its full address. Nothing is sent until you
        say yes.{" "}
        {normalChats
          ? "The words can come from anything you write or add in the chat. Each workspace has its own switch, in its settings under Skills."
          : "The words can come from your question or your sources, so leave this off in a workspace with client data."}
      </p>
      {allowed && skillsOff.length > 0 && (
        <p className="atlas-help" role="status">
          {skillsOff.map((skill) => SKILLS[skill]).join(" and ")}{" "}
          {skillsOff.length > 1
            ? "are switched off for all of Atlas, so they do not work here."
            : "is switched off for all of Atlas, so it does not work here."}{" "}
          <Link to={paths.settings.agentSkills()} className="underline">
            Choose skills
          </Link>
        </p>
      )}
      {error && (
        <div className="atlas-backup-error" role="alert">
          {error}{" "}
          {allowed === null && (
            <button type="button" className="atlas-btn" onClick={load}>
              Try again
            </button>
          )}
        </div>
      )}
    </section>
  );
}
