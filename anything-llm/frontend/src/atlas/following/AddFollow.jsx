import { useId, useRef, useState } from "react";
import { CircleNotch } from "@phosphor-icons/react";
import Workspace from "@/models/workspace";
import showToast from "@/utils/toast";
import FollowApi from "./followApi";
import { keepDraft, placeFor, readDraft } from "./addressDraft.mjs";
import { KINDS, dayOf, lengthOf, piecesOf } from "./followText.mjs";

/**
 * Two steps: paste an address and see what is there, then choose the workspace
 * and agree. Nothing is followed before the second step.
 */
export default function AddFollow({
  workspaces,
  preferred,
  mayCreate,
  draftKey,
  onCreated,
  onFollowed,
}) {
  const id = useId();
  const addressRef = useRef(null);
  const [address, setAddress] = useState(() => readDraft(draftKey));
  const [newName, setNewName] = useState("");
  const [found, setFound] = useState(null);
  const [slug, setSlug] = useState("");
  const [auto, setAuto] = useState(true);
  const [latest, setLatest] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  const { chosen, mayName } = placeFor(
    workspaces,
    slug || preferred,
    mayCreate
  );

  function changeAddress(text) {
    setAddress(text);
    keepDraft(draftKey, text);
  }

  async function createWorkspace() {
    const { workspace, message } = await Workspace.new({
      name: newName.trim(),
    });
    if (!workspace) throw new Error("No workspace.");
    if (message) showToast(message, "info", { autoClose: false });
    onCreated(workspace);
    return workspace;
  }

  async function run(action) {
    if (busy) return;
    setBusy(true);
    setProblem("");
    try {
      await action();
    } catch (error) {
      setProblem(error.data?.error || "Atlas could not do this. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const look = (e) => {
    e.preventDefault();
    setFound(null);
    run(async () => setFound(await FollowApi.preview(address)));
  };

  const follow = (e) => {
    e.preventDefault();
    run(async () => {
      const into = chosen ?? (await createWorkspace());
      await FollowApi.start(into.slug, {
        address: found.address,
        auto,
        latest,
      });
      const { name } = found;
      cancel();
      changeAddress("");
      setAuto(true);
      setLatest(false);
      await onFollowed(name, into.name);
    });
  };

  function cancel() {
    setFound(null);
    setProblem("");
    addressRef.current?.focus();
  }

  return (
    <section className="atlas-card" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} className="atlas-card-title">
        Follow something new
      </h2>
      <form onSubmit={look} className="atlas-follow-form">
        <label className="atlas-field-label" htmlFor={`${id}-address`}>
          Address of a YouTube channel, podcast, Substack or blog
        </label>
        <div className="atlas-follow-line">
          <input
            id={`${id}-address`}
            ref={addressRef}
            type="text"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            className="atlas-input"
            placeholder="https://..."
            aria-describedby={`${id}-help`}
            value={address}
            onChange={(e) => {
              changeAddress(e.target.value);
              setFound(null);
              setProblem("");
            }}
            data-testid="atlas-follow-address"
          />
          <button
            type="submit"
            className={`atlas-btn ${found ? "" : "atlas-btn-primary"}`}
            disabled={busy || !address.trim()}
            data-testid="atlas-follow-look"
          >
            {busy && !found && (
              <CircleNotch size={14} className="animate-spin" />
            )}
            {busy && !found ? "Looking" : "Preview"}
          </button>
        </div>
        <p id={`${id}-help`} className="atlas-help">
          You see its newest pieces before you follow. For a podcast, paste its
          page in Apple Podcasts or its website.
        </p>
      </form>

      {problem && (
        <p
          className="atlas-notice"
          role="alert"
          data-testid="atlas-follow-problem"
        >
          {problem}
        </p>
      )}

      {found && (
        <form
          onSubmit={follow}
          className="atlas-follow-found"
          data-testid="atlas-follow-found"
        >
          <div role="status">
            <h3 className="atlas-section-title" dir="auto">
              {found.name}
            </h3>
            <p className="atlas-meta">
              {[KINDS[found.kind].label, found.site]
                .filter(Boolean)
                .join(" · ")}
            </p>
          </div>
          {found.pieces.length ? (
            <>
              <p className="atlas-field-label">Newest {piecesOf(found.kind)}</p>
              <ul className="atlas-follow-newest">
                {found.pieces.map(
                  ({ title, published, seconds, partial }, i) => (
                    <li key={i}>
                      <span dir="auto">{title}</span>
                      <span className="atlas-meta">
                        {[
                          dayOf(published),
                          lengthOf(seconds),
                          partial && "only the beginning is public",
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </li>
                  )
                )}
              </ul>
            </>
          ) : (
            <p className="atlas-help">
              {found.later
                ? "YouTube does not give the list of videos at the moment. You can follow the channel now, and Atlas asks again in a few minutes."
                : "Nothing has been published here yet."}
            </p>
          )}

          {chosen ? (
            <label className="atlas-field-label">
              Add to workspace
              <select
                className="atlas-input"
                value={chosen?.slug ?? ""}
                onChange={(e) => setSlug(e.target.value)}
                data-testid="atlas-follow-workspace"
              >
                {workspaces.map((one) => (
                  <option key={one.slug} value={one.slug}>
                    {one.name}
                  </option>
                ))}
              </select>
            </label>
          ) : mayName ? (
            <label className="atlas-field-label">
              Name of a new workspace for it
              <input
                type="text"
                autoComplete="off"
                maxLength={255}
                className="atlas-input atlas-follow-new"
                placeholder="For example: Purchasing"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                data-testid="atlas-follow-new-workspace"
              />
            </label>
          ) : (
            <p className="atlas-help">
              You are not in a workspace yet. Ask an administrator to add you to
              one.
            </p>
          )}
          <label className="atlas-follow-check">
            <input
              type="checkbox"
              checked={auto}
              onChange={(e) => setAuto(e.target.checked)}
              data-testid="atlas-follow-auto"
            />
            <span>
              Add new pieces by itself
              <span className="atlas-meta">
                Atlas looks about once an hour while it is open. Older pieces
                are not added.
              </span>
            </span>
          </label>
          {found.pieces.length > 0 && (
            <label className="atlas-follow-check">
              <input
                type="checkbox"
                checked={latest}
                onChange={(e) => setLatest(e.target.checked)}
                data-testid="atlas-follow-latest"
              />
              <span>
                Add the latest {KINDS[found.kind].one} now
                {found.kind === "podcast" && (
                  <span className="atlas-meta">
                    Atlas listens to the whole episode on this computer. That
                    can take some minutes.
                  </span>
                )}
              </span>
            </label>
          )}
          <div className="atlas-follow-actions">
            <button
              type="submit"
              className="atlas-btn atlas-btn-primary"
              disabled={busy || !(chosen || (mayName && newName.trim()))}
              data-testid="atlas-follow-start"
            >
              {busy && <CircleNotch size={14} className="animate-spin" />}
              {!mayName ? "Follow" : "Create workspace and follow"}
            </button>
            <button type="button" className="atlas-btn" onClick={cancel}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
