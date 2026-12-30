import React, { useEffect, useMemo, useState } from "react";

const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const descriptions = {
  Topics: "Shared concepts",
  Format: "PDFs / Reels / Notes",
  Projects: "Flight / Publishing / UX / Astronomy",
  Recency: "Earlier saves on the left",
  Bridges: "Links across subjects",
};
const id = (x) => x?.id ?? x;

export function useDiscovery(data, enabled) {
  const [month, setMonth] = useState(12);
  const [mode, setMode] = useState("Topics");
  const bridges = mode === "Bridges";
  const graph = useMemo(() => {
    if (!enabled) return data;
    const byId = new Map(
      data.nodes.filter((n) => n.savedMonth <= month).map((n) => [n.id, n])
    );
    const connected = new Set();
    const links = [];
    for (const link of data.links) {
      const source = id(link.source),
        target = id(link.target);
      const a = byId.get(source),
        b = byId.get(target);
      if (!a || !b || (bridges && a.topic === b.topic)) continue;
      links.push({ ...link, source, target });
      connected.add(source);
      connected.add(target);
    }
    const nodes = Array.from(byId.values()).filter(
      (n) => !bridges || connected.has(n.id)
    );
    return { ...data, nodes, links };
  }, [data, month, enabled, bridges]);
  return { graph, month, mode, setMonth, setMode };
}

export function DiscoveryBar({ view, reduced, onChange }) {
  const { mode, month, setMode, setMonth, graph } = view;
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (reduced) {
      setPlaying(false);
      return;
    }
    if (!playing || month === 12) return;
    const timer = setTimeout(() => {
      setMonth(month + 1);
      if (month === 11) setPlaying(false);
    }, 1900);
    return () => clearTimeout(timer);
  }, [playing, month, setMonth, reduced]);
  const stamp = months[month - 1] + " 2026";
  return (
    <>
      <div className="av-lenses">
        <label>
          Lens{" "}
          <select
            aria-label="Discovery lens"
            value={mode}
            onChange={(e) => {
              onChange();
              setMode(e.target.value);
            }}
          >
            {Object.keys(descriptions).map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
        </label>
        <small>{descriptions[mode]}</small>
      </div>
      <div className="av-history" role="group" aria-label="Sample save history">
        {!reduced && (
          <button
            type="button"
            aria-label={playing ? "Pause history" : "Play history"}
            onClick={() => {
              if (!playing && month === 12) setMonth(1);
              setPlaying((v) => !v);
              onChange();
            }}
          >
            {playing ? "Pause" : "Play"}
          </button>
        )}
        <div>
          <small>Sample history</small>
          <strong>{stamp}</strong>
        </div>
        <input
          type="range"
          min="1"
          max="12"
          value={month}
          aria-label="Saved through"
          aria-valuetext={stamp}
          onChange={(e) => {
            setPlaying(false);
            setMonth(Number(e.target.value));
            onChange();
          }}
        />
        <div>
          <strong>{graph.nodes.length} items</strong>
          <small>{graph.links.length} links</small>
        </div>
        <button
          type="button"
          disabled={month === 12}
          onClick={() => {
            setPlaying(false);
            setMonth(12);
            onChange();
          }}
        >
          Latest
        </button>
      </div>
    </>
  );
}
