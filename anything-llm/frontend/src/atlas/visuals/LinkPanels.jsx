import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { API_BASE } from "@/utils/constants";
import { atlasFetchHeaders } from "./utils";
import {
  MODES,
  markName,
  namesIn,
  openLabel,
  reasonType,
  typeLabel,
} from "./mapReasons.mjs";

// A large library takes longer to load, so it is asked for less often.
const againAfter = (tookMs) => Math.max(4_000, tookMs * 12);
const NOTHING = { links: [], everywhere: [], state: null, error: "" };

/** The links of a workspace, loaded again while Atlas is still reading. */
export function useReasons(slug, enabled, refreshTick) {
  const [answer, setAnswer] = useState(NOTHING);
  const [tick, setTick] = useState(0);
  const url = `${API_BASE}/atlas/workspaces/${encodeURIComponent(slug)}/links`;

  // Never the links of the workspace that the person just left.
  useEffect(() => setAnswer(NOTHING), [slug]);

  useEffect(() => {
    if (!enabled || !slug) return undefined;
    const controller = new AbortController();
    let timer;
    async function load() {
      const began = Date.now();
      try {
        const response = await fetch(url, {
          headers: atlasFetchHeaders(),
          signal: controller.signal,
        });
        if (!response.ok) throw new Error();
        const { links, everywhere, state } = await response.json();
        const print = JSON.stringify(links);
        // The same links keep their identity, so the picture does not move for nothing.
        setAnswer((now) => ({
          links: now.print === print ? now.links : links,
          print,
          everywhere,
          state,
          error: "",
        }));
        if (state.reading)
          timer = setTimeout(load, againAfter(Date.now() - began));
      } catch {
        if (controller.signal.aborted) return;
        setAnswer((now) => ({ ...now, error: "failed" }));
      }
    }
    load();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [slug, enabled, url, refreshTick, tick]);

  const send = useCallback(
    async (path, body) => {
      const response = await fetch(url + path, {
        method: "POST",
        headers: { ...atlasFetchHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }).catch(() => null);
      const data = await response?.json().catch(() => null);
      if (!response?.ok)
        throw new Error(data?.error || "Atlas did not answer. Try again.");
      setTick((n) => n + 1);
      return data;
    },
    [url]
  );
  return { ...answer, send };
}

export function ModeSwitch({ mode, onChange }) {
  const { help } = MODES.find((one) => one.id === mode);
  return (
    <div className="av-reason-modes">
      <div role="group" aria-label="What links the items">
        {MODES.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            className={`av-btn ${mode === id ? "av-btn-primary" : ""}`}
            aria-pressed={mode === id}
            data-testid={`atlas-map-by-${id}`}
            onClick={() => onChange(id)}
          >
            {label}
          </button>
        ))}
      </div>
      <p className="atlas-help">{help}</p>
    </div>
  );
}

/** A panel at the right. It takes the focus when it opens and gives it back when it closes. */
function Panel({ title, onClose, children, foot, testId }) {
  const heading = useRef(null);
  useEffect(() => {
    const before = document.activeElement;
    heading.current?.focus({ preventScroll: true });
    return () => {
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []);
  return (
    <aside
      className="av-node-card av-reason-card"
      aria-label={title}
      data-testid={testId}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        onClose();
      }}
    >
      <div className="av-node-card-head">
        <h2 className="av-node-card-title" ref={heading} tabIndex={-1}>
          {title}
        </h2>
        <button
          type="button"
          className="av-btn av-btn-icon"
          onClick={onClose}
          aria-label="Close"
          title="Close (Esc)"
        >
          ✕
        </button>
      </div>
      <div className="av-node-card-body">{children}</div>
      {foot && <div className="av-node-card-foot">{foot}</div>}
    </aside>
  );
}

export const TypeBadge = ({ kind, color }) => (
  <span className="av-reason-kind" style={{ "--dot": color }}>
    {typeLabel(kind)}
  </span>
);

function Side({ node, side, link, color, onOpen }) {
  const [before, name, after] =
    link.kind === "entity" && side.text
      ? markName(side.shown, link.name)
      : [side.shown, "", ""];
  return (
    <figure className="av-reason-side">
      <figcaption>
        <TypeBadge kind={node.kind} color={color} />
        <span dir="auto">{node.label}</span>
      </figcaption>
      {side.text && (
        <blockquote dir="auto">
          {before}
          {name && <mark>{name}</mark>}
          {after}
        </blockquote>
      )}
      <button
        type="button"
        className="av-btn"
        aria-label={`${openLabel(side)}: ${node.label}`}
        onClick={() => onOpen(node, side)}
      >
        {openLabel(side)}
      </button>
    </figure>
  );
}

/** Why two items are linked: every reason, with the passage of both. */
export function LinkCard({ pair, nodeOf, colorOf, onOpen, onRemove, onClose }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function remove(link) {
    setBusy(true);
    setError("");
    try {
      await onRemove(link);
    } catch (e) {
      setError(e.message);
    }
    setBusy(false);
  }
  return (
    <Panel
      title="Why these are linked"
      onClose={onClose}
      testId="atlas-map-link-card"
    >
      {pair.reasons.map((link) => (
        <section key={link.id} className="av-reason">
          <span className="atlas-meta">{reasonType(link)}</span>
          <h3 dir="auto">{link.name}</h3>
          {[link.a, link.b].map((side) => {
            const node = nodeOf(side.docId);
            return (
              node && (
                <Side
                  key={side.docId}
                  {...{ node, side, link, onOpen }}
                  color={colorOf(node)}
                />
              )
            );
          })}
          <button
            type="button"
            className="av-btn av-reason-remove"
            disabled={busy}
            data-testid="atlas-map-link-remove"
            aria-label={`Remove this link: ${link.name}`}
            onClick={() => remove(link)}
          >
            Remove this link
          </button>
        </section>
      ))}
      {error && <p role="alert">{error}</p>}
    </Panel>
  );
}

/** All links as a list, for the keyboard and for a large library. */
export function LinksList({
  links,
  everywhere,
  mode,
  only,
  nodeOf,
  onOnly,
  onPick,
  onMake,
  onClose,
}) {
  const [search, setSearch] = useState("");
  const names = namesIn(links, mode, search);
  return (
    <Panel
      title={mode === "entity" ? "Links by entity" : "Links by idea"}
      onClose={onClose}
      testId="atlas-map-links-list"
      foot={
        <button type="button" className="av-btn" onClick={onMake}>
          Make a link
        </button>
      }
    >
      <input
        type="search"
        className="av-input"
        placeholder={mode === "entity" ? "Find a name" : "Find an idea"}
        aria-label={mode === "entity" ? "Find a name" : "Find an idea"}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      {!names.length && <p className="atlas-help">No links here.</p>}
      {names.map(({ key, name, type, links: its, items }) => (
        <section key={key} className="av-reason">
          <div className="av-reason-name">
            <div>
              <span className="atlas-meta">
                {type} · {items.size} items
              </span>
              <h3 dir="auto">{name}</h3>
            </div>
            <button
              type="button"
              className={`av-btn ${only === key ? "av-btn-primary" : ""}`}
              aria-pressed={only === key}
              aria-label={`Show only ${name} on the Map`}
              onClick={() => onOnly(only === key ? null : { key, name })}
            >
              Show only
            </button>
          </div>
          <ul>
            {its.map((link) => {
              const [a, b] = [nodeOf(link.a.docId), nodeOf(link.b.docId)];
              return (
                a &&
                b && (
                  <li key={link.id}>
                    <button
                      type="button"
                      className="av-neighbor-btn"
                      onClick={() => onPick(a, b)}
                    >
                      <span dir="auto">{a.label}</span>
                      <span aria-label="and"> ↔ </span>
                      <span dir="auto">{b.label}</span>
                    </button>
                  </li>
                )
              );
            })}
          </ul>
        </section>
      ))}
      {mode === "entity" && everywhere.length > 0 && !search && (
        <p className="atlas-help">
          In too many items to tell them apart, so not linked:{" "}
          {everywhere.join(", ")}.
        </p>
      )}
    </Panel>
  );
}

/** A person links two items and says why. */
export function LinkMaker({ nodes, from, mode, onSave, onClose }) {
  const id = useId();
  const sorted = [...nodes].sort((a, b) => a.label.localeCompare(b.label));
  const [a, setA] = useState(from ?? "");
  const [b, setB] = useState("");
  const [about, setAbout] = useState(mode === "entity" ? "entity" : "idea");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await onSave({ a, b, about, reason });
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }
  const choice = (label, value, set, other) => (
    <label>
      {label}
      <select
        className="av-input"
        required
        value={value}
        onChange={(e) => set(e.target.value)}
      >
        <option value="">Choose an item</option>
        {sorted
          .filter((n) => n.docId !== other)
          .map((n) => (
            <option key={n.id} value={n.docId}>
              {typeLabel(n.kind)}: {n.label}
            </option>
          ))}
      </select>
    </label>
  );
  return (
    <Panel title="Make a link" onClose={onClose} testId="atlas-map-link-maker">
      <form className="av-reason-form" onSubmit={save}>
        {choice("First item", a, setA, b)}
        {choice("Second item", b, setB, a)}
        <fieldset>
          <legend>What connects them?</legend>
          {[
            ["entity", "A person, an organisation or a product"],
            ["idea", "An idea"],
          ].map(([value, label]) => (
            <label key={value}>
              <input
                type="radio"
                name={`${id}-about`}
                checked={about === value}
                onChange={() => setAbout(value)}
              />
              {label}
            </label>
          ))}
        </fieldset>
        <label>
          Why do they belong together?
          <textarea
            className="av-input"
            required
            rows={3}
            maxLength={300}
            dir="auto"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        {error && <p role="alert">{error}</p>}
        <button type="submit" className="av-btn av-btn-primary" disabled={busy}>
          Save the link
        </button>
      </form>
    </Panel>
  );
}
