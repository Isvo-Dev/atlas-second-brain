import React, { useEffect, useState } from "react";
import AtlasAPI from "./api";

const isWorking = (work) => ["running", "stopping"].includes(work?.state);

function Names({ title, sources }) {
  if (!sources?.length) return null;
  return (
    <div className="atlas-card-desc">
      {title}
      <ul className="atlas-set-list">
        {sources.map((source, index) => (
          <li key={index}>
            {source.title} in {source.workspace}: {source.reason}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** After a restore the sources are there, but search does not know them yet. */
export default function SearchAgainCard() {
  const [work, setWork] = useState(null);
  const [error, setError] = useState("");
  const working = isWorking(work);

  async function ask(request) {
    try {
      setWork(await request());
      setError("");
    } catch {
      setError("Atlas did not answer. Try again.");
    }
  }

  useEffect(() => {
    ask(() => AtlasAPI.getSearchAgain());
  }, []);

  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => ask(() => AtlasAPI.getSearchAgain()), 1000);
    return () => clearInterval(timer);
  }, [working]);

  const ended = work && !working && work.state !== "idle";
  const searchable = (work?.added ?? 0) + (work?.already ?? 0);

  return (
    <div className="atlas-card" data-testid="atlas-search-again-card">
      <h2 className="atlas-card-title">Search after a restore</h2>
      <div className="atlas-set-stack">
        <p className="atlas-card-desc">
          A backup holds your sources, but not the search index. After a
          restore, press this once so that chat finds them again. No source is
          deleted, and each one stays in its own workspace.
          {work?.model && ` Atlas uses the search model ${work.model}.`}
        </p>
        <button
          type="button"
          id="atlas-search-again"
          className={`atlas-btn ${working ? "" : "atlas-btn-primary"}`}
          style={{ justifySelf: "start" }}
          disabled={work?.state === "stopping"}
          onClick={() =>
            ask(() =>
              working ? AtlasAPI.stopSearchAgain() : AtlasAPI.startSearchAgain()
            )
          }
          data-testid="atlas-search-again-button"
        >
          {work?.state === "stopping"
            ? "Stopping after this source..."
            : working
              ? "Stop"
              : "Make all sources searchable"}
        </button>
        <div role="status">
          {working && (
            <p className="atlas-card-desc">
              {work.total
                ? `${work.done} of ${work.total} sources`
                : "Looking for your sources..."}
            </p>
          )}
          {ended && (
            <p className="atlas-card-desc">
              {work.error}
              {work.state === "stopped" &&
                `Stopped after ${work.done} of ${work.total} sources. Press the button again to go on.`}
              {work.state === "done" &&
                `${searchable} ${searchable === 1 ? "source" : "sources"} can be searched again.`}
            </p>
          )}
        </div>
        {ended && (
          <>
            <Names title="These did not work:" sources={work.failed} />
            <Names title="These were left out:" sources={work.skipped} />
          </>
        )}
        {error && (
          <div className="atlas-backup-error" role="alert">
            {error}
          </div>
        )}
      </div>
    </div>
  );
}
