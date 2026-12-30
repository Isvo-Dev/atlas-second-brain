import React, { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { CircleNotch, LockSimple, Plus } from "@phosphor-icons/react";
import showToast from "@/utils/toast";
import AtlasAPI from "../api";
import { ATLAS_MODEL_CHANGED_EVENT } from "../events";
import {
  ELSEWHERE,
  MORE,
  WITH_KEY,
  WITHOUT_KEY,
  findServices,
  keyLine,
  keyState,
  switchesWait,
  whatLeaves,
} from "./keyList.mjs";
import "./keys.css";

const LEAVES = "Leaves this computer: ";

/** Where a service is set up. Places without an address are only named. */
function Place({ to, place, name }) {
  if (!to) return <span className="atlas-help">Set up in {place}</span>;
  return (
    <Link
      to={to}
      className="atlas-btn atlas-btn-subtle"
      aria-label={`Open ${place} for ${name}`}
    >
      {place}
    </Link>
  );
}

function KeyForm({ service, replaces, termsId, onSave, onClose }) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef(null);
  const id = useId();
  useEffect(() => input.current?.focus(), []);

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await onSave(typed);
    } catch (problem) {
      setError(problem?.message || "Atlas could not save this key.");
      setBusy(false);
      input.current?.focus();
    }
  }

  return (
    <form className="atlas-key-form" onSubmit={save}>
      <label className="atlas-field-label" htmlFor={id}>
        {replaces ? `New key for ${service.name}` : `Key for ${service.name}`}
      </label>
      <div className="atlas-set-actions">
        <input
          ref={input}
          id={id}
          type="password"
          autoComplete="new-password"
          spellCheck={false}
          className="atlas-input atlas-key-input"
          placeholder={service.starts ? `${service.starts}…` : undefined}
          value={typed}
          aria-describedby={
            [termsId, error && `${id}-error`].filter(Boolean).join(" ") ||
            undefined
          }
          aria-invalid={Boolean(error)}
          onChange={(event) => setTyped(event.target.value)}
          data-testid={`atlas-key-input-${service.id}`}
        />
        <button
          type="submit"
          className="atlas-btn atlas-btn-primary"
          disabled={busy || !typed.trim()}
          data-testid={`atlas-key-save-${service.id}`}
        >
          {busy && <CircleNotch size={14} className="animate-spin" />}
          {busy ? "Locking…" : "Save"}
        </button>
        <button
          type="button"
          className="atlas-btn"
          disabled={busy}
          onClick={onClose}
        >
          Cancel
        </button>
      </div>
      {error && (
        <p id={`${id}-error`} className="atlas-key-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

function Use({ use, on, waits, busy, onChange }) {
  return (
    <div className="atlas-row atlas-key-use">
      <div>
        <div className="atlas-set-row-title">{use.name}</div>
        <div className="atlas-help">
          {use.leaves} {use.note}
        </div>
      </div>
      {use.id ? (
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label={`Use the key for ${use.name}`}
          data-testid={`atlas-key-use-${use.id}`}
          // A use that is on can always be turned off.
          disabled={busy || (waits && !on)}
          onClick={() => onChange(use.id, !on)}
          className={`atlas-switch ${on ? "is-on-amber" : ""}`}
        >
          <span className="atlas-switch-knob" />
        </button>
      ) : (
        <Place {...use} />
      )}
    </div>
  );
}

function KeyRow({ service, status, act }) {
  const [open, setOpen] = useState(false);
  const [typing, setTyping] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const button = useRef(null);
  const saved = Boolean(status?.services?.[service.id]?.saved);
  const state = keyState(service, status);
  const waits = switchesWait(service, status);
  const leaves = whatLeaves(service, status);
  const partId = `atlas-key-part-${service.id}`;
  const termsId = service.terms ? `atlas-key-terms-${service.id}` : undefined;

  function close() {
    setOpen(false);
    setTyping(false);
    setAsking(false);
    button.current?.focus();
  }

  async function run(work, done) {
    setBusy(true);
    try {
      await act(work);
      if (done) showToast(done, "success");
      return true;
    } catch (error) {
      showToast(error?.message || "Atlas could not change this.", "error");
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <li
      className={`atlas-key-service ${service.later ? "is-later" : ""}`}
      data-testid={`atlas-key-card-${service.id}`}
    >
      <div className="atlas-key-line">
        <div className="atlas-key-text">
          <div role="heading" aria-level={2} className="atlas-set-row-title">
            {service.name}
          </div>
          <p className="atlas-help">{keyLine(service, status)}</p>
        </div>
        <div className="atlas-key-side">
          <span className={`atlas-badge ${state.tone}`}>
            {state.tone === "is-emerald" && (
              <LockSimple size={12} weight="bold" />
            )}
            {state.text}
          </span>
          {!service.later && (
            <button
              ref={button}
              type="button"
              className="atlas-btn atlas-btn-subtle"
              disabled={!status || status.store === "closed"}
              aria-expanded={open}
              aria-controls={partId}
              aria-label={`${open ? "Close" : saved ? "Open" : "Enter the key for"} ${service.name}`}
              data-testid={`atlas-key-open-${service.id}`}
              onClick={() => (open ? close() : setOpen(true))}
            >
              {open ? "Close" : saved ? "Open" : "Enter key"}
            </button>
          )}
        </div>
      </div>

      {open && (
        <div id={partId} className="atlas-key-part">
          {leaves && (
            <p
              className="atlas-help"
              data-testid={`atlas-key-leaves-${service.id}`}
            >
              {LEAVES}
              {leaves}
            </p>
          )}
          {service.terms && (
            <p
              id={termsId}
              className="atlas-key-note"
              data-testid={`atlas-key-terms-${service.id}`}
            >
              {service.terms}
            </p>
          )}
          {!saved || typing ? (
            <KeyForm
              service={service}
              replaces={saved}
              termsId={termsId}
              onClose={() => (saved ? setTyping(false) : close())}
              onSave={async (typed) => {
                await act(() => AtlasAPI.saveKey(service.id, typed));
                setTyping(false);
                showToast(
                  `The key for ${service.name} is saved. Nothing was turned on.`,
                  "success"
                );
                button.current?.focus();
              }}
            />
          ) : asking ? (
            <div
              className="atlas-set-actions"
              role="group"
              aria-label={`Remove the key for ${service.name}`}
            >
              <span className="atlas-help">
                Remove the key? To use it again, you have to type it in again.
              </span>
              <button
                type="button"
                className="atlas-btn"
                disabled={busy}
                data-testid={`atlas-key-remove-yes-${service.id}`}
                onClick={async () => {
                  const done = await run(
                    () => AtlasAPI.removeKey(service.id),
                    `The key for ${service.name} is removed.`
                  );
                  if (done) close();
                }}
              >
                Remove key
              </button>
              <button
                type="button"
                className="atlas-btn"
                onClick={() => setAsking(false)}
              >
                Keep it
              </button>
            </div>
          ) : (
            <>
              {service.uses && (
                <div>
                  <div
                    role="heading"
                    aria-level={3}
                    className="atlas-field-label"
                  >
                    Use this key for
                  </div>
                  {waits && (
                    <p className="atlas-help atlas-key-wait">
                      Online AI is off, so the switches wait. You turn it on
                      under{" "}
                      <Link to="/settings/atlas/privacy" className="underline">
                        Privacy and backup
                      </Link>
                      .
                    </p>
                  )}
                  {service.uses.map((use) => (
                    <Use
                      key={use.no}
                      use={use}
                      on={Boolean(status.uses?.[use.id])}
                      waits={waits}
                      busy={busy}
                      onChange={async (id, on) => {
                        const done = await run(() =>
                          AtlasAPI.setKeyUse(id, on)
                        );
                        if (done)
                          window.dispatchEvent(
                            new Event(ATLAS_MODEL_CHANGED_EVENT)
                          );
                      }}
                    />
                  ))}
                </div>
              )}
              {service.choose && (
                <p className="atlas-help">
                  To search with it, choose it in{" "}
                  <Link to={service.choose.to} className="underline">
                    {service.choose.place}
                  </Link>
                  .
                </p>
              )}
              <div className="atlas-set-actions">
                <button
                  type="button"
                  className="atlas-btn"
                  data-testid={`atlas-key-replace-${service.id}`}
                  onClick={() => setTyping(true)}
                >
                  Replace key
                </button>
                <button
                  type="button"
                  className="atlas-btn"
                  data-testid={`atlas-key-remove-${service.id}`}
                  onClick={() => setAsking(true)}
                >
                  Remove key
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </li>
  );
}

function ServiceRow({ service }) {
  return (
    <li className="atlas-key-service atlas-key-line">
      <div className="atlas-key-text">
        <div className="atlas-set-row-title">{service.name}</div>
        <p className="atlas-help">{service.unlocks}</p>
        {service.leaves && (
          <p className="atlas-help">
            {LEAVES}
            {service.leaves}
          </p>
        )}
      </div>
      <div className="atlas-key-side">
        <Place {...service} />
      </div>
    </li>
  );
}

function MoreServices() {
  const [typed, setTyped] = useState("");
  const found = findServices(typed);
  return (
    <details
      className="atlas-card atlas-key-fold"
      data-testid="atlas-keys-more"
    >
      <summary>
        <Plus size={14} /> Add another service
      </summary>
      <p className="atlas-card-desc">
        Atlas needs none of these. Each opens the page where you set it up.
      </p>
      <input
        type="search"
        className="atlas-input"
        placeholder="Search, for example mail or pictures"
        aria-label="Search the services"
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
        data-testid="atlas-keys-search"
      />
      <p className="atlas-help" role="status">
        {found.length === MORE.length
          ? `${MORE.length} services`
          : found.length
            ? `${found.length} of ${MORE.length} services`
            : "No service found. Try another word."}
      </p>
      <ul className="atlas-key-list">
        {found.map((service) => (
          <ServiceRow key={service.no} service={service} />
        ))}
      </ul>
    </details>
  );
}

/** Settings > Keys and logins. A key goes to the server and never comes back. */
export default function AtlasKeysPanel() {
  const [status, setStatus] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let gone = false;
    AtlasAPI.getKeys()
      .then((now) => !gone && setStatus(now))
      .catch(() => !gone && setFailed(true));
    return () => {
      gone = true;
    };
  }, []);

  async function act(work) {
    setStatus(await work());
  }
  const press = (work, done) => () =>
    act(work)
      .then(() => showToast(done, "success"))
      .catch((error) =>
        showToast(error?.message || "Atlas could not do this.", "error")
      );

  return (
    <div className="atlas-keys" data-testid="atlas-keys-panel">
      <p className="atlas-card-desc atlas-key-intro">
        Atlas works without any key. A key that you save here is locked to your
        Windows account, is never shown again, and turns nothing on by itself.
      </p>
      {failed && (
        <div className="atlas-backup-error" role="alert">
          Atlas could not read what is saved. Reload the page to try again.
        </div>
      )}
      {status?.store === "closed" && (
        <div className="atlas-key-note" role="alert">
          <p>
            Atlas cannot open your locked keys. They were locked by another
            Windows account or on another computer, or the file is damaged.
            Atlas works without them.
          </p>
          <button
            type="button"
            className="atlas-btn atlas-btn-subtle"
            onClick={press(
              AtlasAPI.startKeysAgain,
              "You can enter your keys again."
            )}
          >
            Put them aside and enter keys again
          </button>
        </div>
      )}
      {status?.readable && status.store !== "closed" && (
        <div className="atlas-key-note" data-testid="atlas-keys-readable">
          <p>
            Some keys are still readable in a file on this computer. You can
            lock them. After that, an older Atlas cannot read them, so to go
            back you would have to type them in again.
          </p>
          <button
            type="button"
            className="atlas-btn atlas-btn-subtle"
            data-testid="atlas-keys-lock"
            onClick={press(AtlasAPI.lockKeys, "Your keys are locked.")}
          >
            Lock them now
          </button>
        </div>
      )}

      <ul
        className="atlas-card atlas-key-list"
        aria-label="Services with a key"
      >
        {WITH_KEY.map((service) => (
          <KeyRow
            key={service.id}
            service={service}
            status={status}
            act={act}
          />
        ))}
      </ul>

      <MoreServices />

      <section className="atlas-card" aria-labelledby="atlas-keys-elsewhere">
        <h2 id="atlas-keys-elsewhere" className="atlas-card-title">
          Set up on their own page
        </h2>
        <ul className="atlas-key-list">
          {ELSEWHERE.map((service) => (
            <ServiceRow key={service.no} service={service} />
          ))}
        </ul>
      </section>

      <details
        className="atlas-card atlas-key-fold"
        data-testid="atlas-keys-without"
      >
        <summary>Works without a key ({WITHOUT_KEY.length})</summary>
        <ul className="atlas-key-plain">
          {WITHOUT_KEY.map(({ no, name, text }) => (
            <li key={no}>
              <strong>{name}</strong>: {text}
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}
