import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import "./visuals.css";
import "./library.css";
import { useAtlas } from "../AtlasContext";
import { requestAddSource } from "@/atlas/events";
import { VisualErrorBoundary } from "./VisualErrorBoundary";
import { SourceCover } from "./covers/SourceCover";
import { coverArt } from "./covers/coverArt.mjs";
import {
  countText,
  coverLine,
  filterGroups,
  filterSources,
  groupByAge,
  loadChoice,
  metaLine,
  saveChoice,
  sortSources,
  topicGroups,
} from "./libraryView.mjs";
import {
  atlasFetchHeaders,
  buildDocumentsMetaUrl,
  extractDocList,
  prettyTitle,
} from "./utils";

const VIEWS = [
  { id: "cards", label: "Cards" },
  { id: "list", label: "List" },
];
const VIEW_KEY = "atlas-shelf-view";
const SORTS = [
  { id: "newest", label: "Newest first" },
  { id: "title", label: "Title A to Z" },
];
const SORT_KEY = "atlas-shelf-sort";
// How often the Shelf looks whether topics of a new source are there.
const TOPICS_POLL_MS = 5000;
const browserStorage = () => window.localStorage;

const titleOf = (doc) =>
  prettyTitle(doc.title, doc.originalFilename || doc.filename);

// A changed file is a new source here, so it gets its new picture.
const keyOf = (doc) => `${doc.docId || doc.filename}:${doc.sha256 || ""}`;

// The cover and the title are one button that opens the source. "Ask about
// this" is a second button beside it, laid over the lower edge of the cover.
function ShelfItem({ doc, view, onOpen, onAsk }) {
  const factsId = useId();
  const title = titleOf(doc);
  const art = useMemo(() => coverArt(doc.docType, title), [doc.docType, title]);
  const isRow = view === "list";

  return (
    <li
      className="av-lib-item"
      data-shape={art.shape}
      data-testid={isRow ? "atlas-shelf-row" : "atlas-shelf-card"}
    >
      <button
        type="button"
        className="av-lib-open"
        aria-label={`Open ${title}`}
        aria-describedby={factsId}
        data-testid="atlas-shelf-open"
        onClick={() => onOpen(doc)}
      >
        <SourceCover doc={doc} title={title} art={art} />
        <span
          className="av-lib-title"
          title={doc.originalFilename || doc.filename}
          dir="auto"
        >
          {title}
        </span>
        <span
          id={factsId}
          className="atlas-meta av-lib-facts"
          title={metaLine(doc)}
        >
          {isRow ? metaLine(doc) : coverLine(doc)}
        </span>
      </button>
      <button
        type="button"
        className="atlas-btn av-lib-ask"
        aria-label={`Ask about ${title}`}
        data-testid="atlas-shelf-ask"
        onClick={() => onAsk?.(doc)}
      >
        Ask about this
      </button>
    </li>
  );
}

function ShelfControls({
  groups,
  type,
  onType,
  topics,
  topic,
  onTopic,
  query,
  onQuery,
  searchRef,
  order,
  onOrder,
}) {
  return (
    <>
      <div className="av-lib-search">
        <input
          ref={searchRef}
          type="search"
          className="av-input"
          placeholder="Search titles"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          aria-label="Search titles"
          data-testid="atlas-shelf-search"
        />
        {query && (
          <button
            type="button"
            className="av-lib-clear"
            onClick={() => {
              onQuery("");
              searchRef.current?.focus();
            }}
            title="Clear search"
            aria-label="Clear search"
            data-testid="atlas-shelf-clear-search"
          >
            ✕
          </button>
        )}
      </div>
      <select
        className="av-input"
        value={type}
        onChange={(e) => onType(e.target.value)}
        aria-label="Type"
        data-testid="atlas-shelf-type"
      >
        {groups.map((g) => (
          <option key={g.id} value={g.id}>
            {g.id === "all" ? "All types" : `${g.label} (${g.count})`}
          </option>
        ))}
      </select>
      {topics.length > 0 && (
        <select
          className="av-input av-lib-topics"
          value={topic}
          onChange={(e) => onTopic(e.target.value)}
          aria-label="Topic"
          data-testid="atlas-shelf-topic"
        >
          <option value="">All topics</option>
          {topics.map((t) => (
            <option key={t.topic} value={t.topic}>
              {`${t.topic} (${t.count})`}
            </option>
          ))}
        </select>
      )}
      <select
        className="av-input"
        value={order}
        onChange={(e) => onOrder(e.target.value)}
        aria-label="Sort"
        data-testid="atlas-shelf-sort"
      >
        {SORTS.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
    </>
  );
}

export function AtlasVisualShelf({
  workspaceSlug,
  onOpenDocument,
  onAskDocument,
}) {
  const { docsMetaBySlug } = useAtlas();
  // Changes after an upload or a removal, so the Shelf loads its list again.
  const docsStamp = docsMetaBySlug?.[workspaceSlug]?.updatedAt;
  const searchRef = useRef(null);
  // `now` is when the list came in, so "This week" does not depend on a render.
  const [shelf, setShelf] = useState({ slug: null, docs: [], now: 0 });
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("all");
  const [topic, setTopic] = useState("");
  const [query, setQuery] = useState("");
  const [retryTick, setRetryTick] = useState(0);
  const [view, setView] = useState(() =>
    loadChoice(
      browserStorage,
      VIEW_KEY,
      VIEWS.map((v) => v.id)
    )
  );
  const [order, setOrder] = useState(() =>
    loadChoice(
      browserStorage,
      SORT_KEY,
      SORTS.map((o) => o.id)
    )
  );
  // Never show the sources of the workspace that was open before this one.
  const loaded = shelf.slug === workspaceSlug;
  const docs = useMemo(() => (loaded ? shelf.docs : []), [loaded, shelf]);

  useEffect(() => {
    setError("");
    if (!workspaceSlug) {
      setShelf({ slug: workspaceSlug, docs: [], now: 0 });
      return undefined;
    }

    const controller = new AbortController();
    fetch(buildDocumentsMetaUrl(workspaceSlug), {
      headers: atlasFetchHeaders(),
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`Atlas answered with error ${res.status}.`);
        }
        return res.json();
      })
      .then((payload) => {
        setShelf({
          slug: workspaceSlug,
          docs: extractDocList(payload, workspaceSlug),
          now: Date.now(),
        });
      })
      .catch((err) => {
        if (err?.name === "AbortError") return;
        setError(
          /^Atlas /.test(err?.message) ? err.message : "Atlas did not answer."
        );
      });
    return () => controller.abort();
  }, [workspaceSlug, docsStamp, retryTick]);

  const findingTopics = docs.some((doc) => doc.topicsState === "reading");
  useEffect(() => {
    if (!findingTopics) return undefined;
    const timer = setTimeout(() => setRetryTick((n) => n + 1), TOPICS_POLL_MS);
    return () => clearTimeout(timer);
  }, [findingTopics, shelf]);

  const groups = useMemo(() => filterGroups(docs), [docs]);
  const topics = useMemo(() => topicGroups(docs), [docs]);
  const activeTopic = topics.some((t) => t.topic === topic) ? topic : "";
  // The last source of a type can go away while its filter is on.
  const activeFilter = groups.some((g) => g.id === filter) ? filter : "all";
  const shownDocs = useMemo(
    () =>
      sortSources(
        filterSources(docs, {
          type: activeFilter,
          topic: activeTopic,
          query,
          titleOf,
        }),
        order,
        titleOf
      ),
    [docs, activeFilter, activeTopic, query, order]
  );
  const shelves = useMemo(
    () =>
      order === "newest"
        ? groupByAge(shownDocs, shelf.now)
        : [{ label: "", docs: shownDocs }],
    [shownDocs, order, shelf.now]
  );
  const filtering =
    activeFilter !== "all" || Boolean(activeTopic) || Boolean(query.trim());
  const hasDocs = docs.length > 0;

  const retry = () => setRetryTick((n) => n + 1);
  const chooseView = (next) => {
    setView(next);
    saveChoice(browserStorage, VIEW_KEY, next);
  };
  const chooseOrder = (next) => {
    setOrder(next);
    saveChoice(browserStorage, SORT_KEY, next);
  };
  const openDoc = (doc) => {
    const filename = doc.filename || doc.originalFilename;
    if (typeof onOpenDocument === "function" && filename) {
      onOpenDocument(filename, 1, workspaceSlug, doc.docId);
    }
  };

  return (
    <VisualErrorBoundary
      resetKey={workspaceSlug}
      title="The Shelf could not be shown"
    >
      <section className="atlas-vis av-shelf-root" aria-label="Shelf">
        <div className={hasDocs ? "av-lib-bar" : undefined}>
          {hasDocs && (
            <ShelfControls
              groups={groups}
              type={activeFilter}
              onType={setFilter}
              topics={topics}
              topic={activeTopic}
              onTopic={setTopic}
              query={query}
              onQuery={setQuery}
              searchRef={searchRef}
              order={order}
              onOrder={chooseOrder}
            />
          )}
          {/* The status stays in the page, so a new count is read out. */}
          <span
            role="status"
            className="atlas-meta"
            data-testid="atlas-shelf-count"
          >
            {hasDocs ? countText(shownDocs.length, docs.length, filtering) : ""}
          </span>
          {hasDocs && (
            <div
              className="atlas-segmented av-lib-views"
              role="group"
              aria-label="Show sources as"
            >
              {VIEWS.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  aria-pressed={view === v.id}
                  className={`atlas-segmented-btn${
                    view === v.id ? " is-active" : ""
                  }`}
                  data-testid={`atlas-shelf-view-${v.id}`}
                  onClick={() => chooseView(v.id)}
                >
                  {v.label}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="av-shelf-scroll av-lib-room">
          {error && loaded && (
            <div className="atlas-notice" role="alert">
              <span>The list could not be refreshed. {error}</span>
              <button
                type="button"
                className="av-btn"
                onClick={retry}
                data-testid="atlas-shelf-refresh-retry"
              >
                Retry
              </button>
            </div>
          )}

          {error && !loaded ? (
            <div className="atlas-empty" role="alert">
              <h2 className="atlas-section-title">
                The Shelf could not be loaded
              </h2>
              <p className="atlas-help">{error}</p>
              <button
                type="button"
                className="atlas-btn atlas-btn-primary"
                onClick={retry}
                data-testid="atlas-shelf-retry"
              >
                Retry
              </button>
            </div>
          ) : !loaded ? (
            <div
              className={`av-lib-${view}`}
              role="group"
              aria-label="Loading sources"
            >
              {Array.from({ length: 8 }).map((_, i) => (
                <div key={i} className="av-lib-item" data-shape="page">
                  <div className="av-cover av-skeleton" />
                </div>
              ))}
            </div>
          ) : !hasDocs ? (
            <div className="atlas-empty" data-testid="atlas-shelf-empty">
              <h2 className="atlas-section-title">No sources yet</h2>
              <p className="atlas-help">
                Add a source, such as a PDF, a note or a video. Atlas reads it
                and shows it here. Then you can ask about it and see where each
                answer came from.
              </p>
              <button
                type="button"
                className="atlas-btn atlas-btn-primary"
                onClick={() => requestAddSource("menu")}
                data-testid="atlas-shelf-add-source"
              >
                Add source
              </button>
            </div>
          ) : shownDocs.length === 0 ? (
            <div className="atlas-empty" data-testid="atlas-shelf-no-match">
              <h2 className="atlas-section-title">No source matches</h2>
              <p className="atlas-help">
                Search looks at titles, not contents. To look inside your
                sources, ask a question in the chat.
              </p>
              <button
                type="button"
                className="atlas-btn"
                onClick={() => {
                  setFilter("all");
                  setTopic("");
                  setQuery("");
                  searchRef.current?.focus();
                }}
                data-testid="atlas-shelf-show-all"
              >
                Show all sources
              </button>
            </div>
          ) : (
            shelves.map(({ label, docs: standing }) => (
              <div key={label} className="av-lib-group">
                {label && <h2 className="av-lib-heading">{label}</h2>}
                <ul
                  className={`av-lib-${view}`}
                  aria-label={label ? `Sources, ${label}` : "Sources"}
                >
                  {standing.map((doc) => (
                    <ShelfItem
                      key={keyOf(doc)}
                      doc={doc}
                      view={view}
                      onOpen={openDoc}
                      onAsk={onAskDocument}
                    />
                  ))}
                </ul>
              </div>
            ))
          )}
        </div>
      </section>
    </VisualErrorBoundary>
  );
}

export default AtlasVisualShelf;
