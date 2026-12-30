import React, { useEffect, useRef, useState } from "react";
import {
  ChartBar,
  Table,
  GitDiff,
  TreeStructure,
  ArrowsClockwise,
  BookmarkSimple,
  Copy,
  Check,
  Code,
  CircleNotch,
  X,
} from "@phosphor-icons/react";
import showToast from "@/utils/toast";
import { requestAddSource } from "@/atlas/events";
import AtlasAPI from "./api";
import { useAtlas } from "./AtlasContext";
import {
  canRunAnalyst,
  countText,
  readingText,
  resultText,
  sourceCount,
} from "./visuals/libraryView.mjs";
import "./visuals/library.css";
import "./palette.css";

const TABS = [
  {
    id: "frequency",
    label: "Most mentioned",
    answers: "Shows what comes up most often across your sources.",
    icon: ChartBar,
  },
  {
    id: "extract",
    label: "Full list",
    answers:
      "Lists the offers, techniques or web addresses, and where each is.",
    icon: Table,
  },
  {
    id: "crossref",
    label: "Compare",
    answers: "Shows which terms in one source also appear in others.",
    icon: GitDiff,
  },
  {
    id: "breakdown",
    label: "One source",
    answers: "Shows what a single source says, part by part.",
    icon: TreeStructure,
  },
];

const FOCUSABLE =
  "button:not(:disabled), select:not(:disabled), input:not(:disabled), [tabindex='0']";

const fileOf = (doc) => doc.filename || doc.originalFilename || "";

function SourcePicker({ label, docs, value, onChange }) {
  return (
    <label className="atlas-field-label">
      {label}
      <select
        className="atlas-input"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        data-testid="atlas-analyst-source"
      >
        {docs.length === 0 && <option value="">No sources</option>}
        {docs.map((d) => (
          <option key={fileOf(d)} value={fileOf(d)}>
            {d.title || fileOf(d)}
          </option>
        ))}
      </select>
    </label>
  );
}

function RunButton({ busy, disabled, children }) {
  return (
    <button
      type="submit"
      className="atlas-btn atlas-btn-primary"
      disabled={disabled}
      aria-busy={busy}
      data-testid="atlas-analyst-run"
    >
      {busy && <CircleNotch size={13} className="animate-spin" />}
      <span>{children}</span>
    </button>
  );
}

export default function AtlasAnalystDrawer({ workspace, open, onClose }) {
  const { docsMetaBySlug, refreshWorkspaceDocsMeta } = useAtlas();
  const slug = workspace?.slug;
  const name = workspace?.name || slug;
  const meta = docsMetaBySlug?.[slug];
  const docs = meta?.documents || [];
  const visible = Boolean(open && slug);

  const dialogRef = useRef(null);
  // Goes up when the tab or workspace changes, so a late answer is dropped.
  const runRef = useRef(0);
  const [tab, setTab] = useState("frequency");
  const [busy, setBusy] = useState(false);
  const [reindexing, setReindexing] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [copied, setCopied] = useState(false);
  const [showRawJson, setShowRawJson] = useState(false);
  const [savingNote, setSavingNote] = useState(false);

  // Form fields
  const [factKind, setFactKind] = useState("technique");
  const [tableKind, setTableKind] = useState("offer");
  const [rankBy, setRankBy] = useState("client");
  const [keyword, setKeyword] = useState("");
  const [selectedFile, setSelectedFile] = useState("");
  const [queryTerms, setQueryTerms] = useState("");

  // A choice made in another workspace falls back to one that exists here.
  const file = docs.some((d) => fileOf(d) === selectedFile)
    ? selectedFile
    : fileOf(docs[0] || {});

  const sources = sourceCount(meta);
  const canRun = canRunAnalyst(tab, sources, file);
  const needsSources =
    visible && !meta?.updatedAt && !meta?.loading && !meta?.error;

  function clearResult() {
    runRef.current += 1;
    setBusy(false);
    setResult(null);
    setError(null);
  }

  useEffect(() => {
    clearResult();
  }, [slug]);

  useEffect(() => {
    if (needsSources) refreshWorkspaceDocsMeta(slug);
  }, [needsSources, slug, refreshWorkspaceDocsMeta]);

  useEffect(() => {
    if (!visible) return undefined;
    const opener = document.activeElement;
    dialogRef.current?.focus();
    return () => opener?.focus?.();
  }, [visible]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e) {
      if (e.key === "Escape") onClose?.();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!visible) return null;

  function keepFocusInside(e) {
    if (e.key !== "Tab") return;
    const items = [...dialogRef.current.querySelectorAll(FOCUSABLE)];
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === first || active === dialogRef.current)) {
      e.preventDefault();
      last?.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first?.focus();
    }
  }

  function handleAddSource() {
    onClose?.();
    // Wait until focus is back on the opener, so it does not leave the menu.
    setTimeout(() => requestAddSource("menu"), 0);
  }

  async function handleReindex() {
    if (reindexing) return;
    setReindexing(true);
    try {
      const res = await AtlasAPI.reindexAnalyst({ workspace: slug });
      showToast(
        `Read ${countText(0, res?.docs_indexed ?? 0, false)} in ${name} again.`,
        "success"
      );
    } catch (err) {
      showToast(
        err?.message || "The sources could not be read again.",
        "error"
      );
    } finally {
      setReindexing(false);
    }
  }

  async function handleRun(e) {
    e?.preventDefault?.();
    if (busy || !canRun) return;
    clearResult();
    const run = runRef.current;
    setBusy(true);
    try {
      let data;
      if (tab === "frequency") {
        data = await AtlasAPI.queryAnalystFrequency({
          workspace: slug,
          kind: factKind,
          rank_by: rankBy,
        });
      } else if (tab === "extract") {
        data = await AtlasAPI.extractAnalystTable({
          workspace: slug,
          kind: tableKind,
          keyword: keyword.trim() || undefined,
        });
      } else if (tab === "crossref") {
        const terms = queryTerms
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean);
        data = await AtlasAPI.crossReferenceAnalyst({
          source_workspace: slug,
          source_filename: file,
          target_workspace: slug,
          query_terms: terms.length ? terms : undefined,
        });
      } else {
        data = await AtlasAPI.breakdownAnalystSource({
          workspace: slug,
          filename: file,
        });
      }
      if (run !== runRef.current) return;
      setResult({
        data,
        report: data.markdown,
        // The server checks this again when the report is saved.
        canSave: data.report_workspaces.every((used) => used === slug),
      });
    } catch (err) {
      if (run !== runRef.current) return;
      setError(err?.message || "The search for patterns could not finish.");
    } finally {
      if (run === runRef.current) setBusy(false);
    }
  }

  async function handleCopy() {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(
        showRawJson ? JSON.stringify(result.data, null, 2) : result.report
      );
      setCopied(true);
      showToast("Report copied.", "success");
      setTimeout(() => setCopied(false), 2000);
    } catch {
      showToast("The report could not be copied.", "error");
    }
  }

  async function handleSaveReportNote() {
    if (!result || savingNote) return;
    setSavingNote(true);
    try {
      const label = TABS.find((t) => t.id === tab)?.label || "Patterns";
      await AtlasAPI.saveNote(slug, {
        title: `${label} — ${name}`,
        answer: result.report,
        question: `Find patterns (${label})`,
      });
      showToast("Report saved as a note in this workspace.", "success");
    } catch (err) {
      showToast(err?.message || "The report could not be saved.", "error");
    } finally {
      setSavingNote(false);
    }
  }

  const data = result?.data;
  const canSave = Boolean(result?.canSave);
  const readCount = data?.docs_checked ?? data?.target_docs_checked;

  return (
    <div
      ref={dialogRef}
      className="atlas-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`Find patterns in ${name}`}
      data-testid="atlas-analyst-drawer"
      tabIndex={-1}
      onClick={onClose}
      onKeyDown={keepFocusInside}
    >
      <div
        className="atlas-modal-dialog atlas-analyst-dialog"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="atlas-modal-header">
          <div className="atlas-analyst-heading">
            <ChartBar size={16} style={{ color: "var(--atlas-citation)" }} />
            <h2 className="atlas-section-title">Find patterns in {name}</h2>
          </div>
          <div className="atlas-analyst-heading">
            {sources.state !== "empty" && (
              <button
                type="button"
                className="atlas-btn atlas-btn-subtle"
                aria-busy={reindexing}
                onClick={handleReindex}
                title="Use this if a source changed or is missing from a report"
                data-testid="atlas-analyst-reindex"
              >
                {reindexing ? (
                  <CircleNotch size={13} className="animate-spin" />
                ) : (
                  <ArrowsClockwise size={13} />
                )}
                <span>{reindexing ? "Reading..." : "Read sources again"}</span>
              </button>
            )}
            <button
              type="button"
              className="atlas-btn"
              onClick={onClose}
              aria-label="Close Find patterns"
              data-testid="atlas-analyst-close"
            >
              <X size={14} />
            </button>
          </div>
        </div>

        <div
          className="atlas-modal-body"
          style={{ maxHeight: "74vh", overflowY: "auto" }}
        >
          <div
            className="atlas-analyst-choices"
            role="group"
            aria-label="Questions"
          >
            {TABS.map((t) => {
              const Icon = t.icon;
              const active = tab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  aria-pressed={active}
                  aria-labelledby={`atlas-analyst-name-${t.id}`}
                  aria-describedby={`atlas-analyst-answers-${t.id}`}
                  className="atlas-menu-item atlas-analyst-choice"
                  data-testid={`atlas-analyst-tool-${t.id}`}
                  onClick={() => {
                    if (active) return;
                    setTab(t.id);
                    clearResult();
                  }}
                >
                  <Icon size={16} weight={active ? "fill" : "regular"} />
                  <span>
                    <span
                      id={`atlas-analyst-name-${t.id}`}
                      className="atlas-analyst-choice-name"
                    >
                      {t.label}
                    </span>
                    <span
                      id={`atlas-analyst-answers-${t.id}`}
                      className="atlas-meta atlas-analyst-choice-answer"
                    >
                      {t.answers}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>

          <div className="atlas-analyst-scope">
            <p
              className="atlas-help"
              role="status"
              data-testid="atlas-analyst-reading"
            >
              {readingText(tab, sources, name)}
            </p>
            <p className="atlas-help" data-testid="atlas-analyst-returns">
              {resultText(tab, tableKind)}
            </p>
            {sources.state === "empty" && (
              <button
                type="button"
                className="atlas-btn atlas-btn-primary"
                onClick={handleAddSource}
                data-testid="atlas-analyst-add-source"
              >
                Add source
              </button>
            )}
            {sources.state === "failed" && (
              <button
                type="button"
                className="atlas-btn"
                onClick={() => refreshWorkspaceDocsMeta(slug)}
                data-testid="atlas-analyst-count-retry"
              >
                Count again
              </button>
            )}
          </div>

          <form onSubmit={handleRun} className="atlas-analyst-form">
            {tab === "frequency" && (
              <div className="atlas-analyst-fields">
                <label className="atlas-field-label">
                  What to rank
                  <select
                    className="atlas-input"
                    value={factKind}
                    onChange={(e) => setFactKind(e.target.value)}
                    data-testid="atlas-analyst-rank-kind"
                  >
                    <option value="technique">Techniques</option>
                    <option value="offer">Offers and prices</option>
                    <option value="domain">Web addresses</option>
                    <option value="control_gap">Failed controls</option>
                  </select>
                </label>
                <label className="atlas-field-label">
                  Rank by
                  <select
                    className="atlas-input"
                    value={rankBy}
                    onChange={(e) => setRankBy(e.target.value)}
                    data-testid="atlas-analyst-rank-by"
                  >
                    <option value="client">Number of clients</option>
                    <option value="doc">Number of sources</option>
                    <option value="mention">Number of mentions</option>
                  </select>
                </label>
                <RunButton busy={busy} disabled={!canRun}>
                  Rank
                </RunButton>
              </div>
            )}

            {tab === "extract" && (
              <div className="atlas-analyst-fields">
                <label className="atlas-field-label">
                  What to list
                  <select
                    className="atlas-input"
                    value={tableKind}
                    onChange={(e) => setTableKind(e.target.value)}
                    data-testid="atlas-analyst-table-kind"
                  >
                    <option value="offer">Offers</option>
                    <option value="technique">Techniques</option>
                    <option value="domain">Web addresses</option>
                    <option value="control_gap">Failed controls</option>
                  </select>
                </label>
                <label className="atlas-field-label">
                  Only rows with this word (optional)
                  <input
                    type="text"
                    className="atlas-input"
                    placeholder="For example: phishing"
                    value={keyword}
                    onChange={(e) => setKeyword(e.target.value)}
                    data-testid="atlas-analyst-keyword"
                  />
                </label>
                <RunButton busy={busy} disabled={!canRun}>
                  Make table
                </RunButton>
              </div>
            )}

            {tab === "crossref" && (
              <div className="atlas-analyst-fields">
                <SourcePicker
                  label={`Source in ${name}`}
                  docs={docs}
                  value={file}
                  onChange={setSelectedFile}
                />
                <label className="atlas-field-label">
                  Words to look for, with commas (optional)
                  <input
                    type="text"
                    className="atlas-input"
                    placeholder="For example: SIM swap, phishing"
                    value={queryTerms}
                    onChange={(e) => setQueryTerms(e.target.value)}
                    data-testid="atlas-analyst-terms"
                  />
                </label>
                <RunButton busy={busy} disabled={!canRun}>
                  Compare
                </RunButton>
              </div>
            )}

            {tab === "breakdown" && (
              <div className="atlas-analyst-fields">
                <SourcePicker
                  label="Source to break down"
                  docs={docs}
                  value={file}
                  onChange={setSelectedFile}
                />
                <RunButton busy={busy} disabled={!canRun}>
                  Break down
                </RunButton>
              </div>
            )}
          </form>

          {error && (
            <div className="atlas-backup-error" role="alert">
              {error}
            </div>
          )}

          <p
            className="atlas-help atlas-analyst-progress"
            role="status"
            data-testid="atlas-analyst-progress"
          >
            {busy ? "Reading the sources..." : result ? "Report ready." : ""}
          </p>

          {result && (
            <div className="atlas-analyst-results">
              <div className="atlas-analyst-result-bar">
                <div className="atlas-analyst-heading">
                  {readCount !== undefined && (
                    <span className="atlas-badge is-emerald">
                      {readCount} read
                      {data.unread_docs > 0 && `, ${data.unread_docs} not read`}
                    </span>
                  )}
                  {Array.isArray(data.items) && (
                    <span className="atlas-badge is-indigo">
                      {data.items.length} ranked
                    </span>
                  )}
                  {Array.isArray(data.rows) && (
                    <span className="atlas-badge is-indigo">
                      {data.rows.length} rows
                    </span>
                  )}
                  {Array.isArray(data.matches) && (
                    <span className="atlas-badge is-emerald">
                      {data.matches.filter((m) => m.in_source !== false).length}{" "}
                      found in both
                    </span>
                  )}
                  {data.gaps?.length > 0 && (
                    <span className="atlas-badge is-amber">
                      {data.gaps.length} not found
                    </span>
                  )}
                </div>
                <div className="atlas-analyst-heading">
                  <button
                    type="button"
                    className="atlas-btn"
                    aria-pressed={showRawJson}
                    onClick={() => setShowRawJson((v) => !v)}
                    data-testid="atlas-analyst-raw"
                  >
                    <Code size={13} />
                    <span>Raw data</span>
                  </button>
                  <button
                    type="button"
                    className="atlas-btn atlas-btn-subtle"
                    onClick={handleCopy}
                    data-testid="atlas-analyst-copy"
                  >
                    {copied ? <Check size={13} /> : <Copy size={13} />}
                    <span>{copied ? "Copied" : "Copy report"}</span>
                  </button>
                  {canSave && (
                    <button
                      type="button"
                      className="atlas-btn atlas-btn-primary"
                      aria-busy={savingNote}
                      onClick={handleSaveReportNote}
                      data-testid="atlas-analyst-save"
                    >
                      {savingNote ? (
                        <CircleNotch size={13} className="animate-spin" />
                      ) : (
                        <BookmarkSimple size={13} />
                      )}
                      <span>{savingNote ? "Saving..." : "Save as note"}</span>
                    </button>
                  )}
                </div>
              </div>
              {!canSave && (
                <p className="atlas-help" data-testid="atlas-analyst-no-save">
                  This report uses sources of another workspace, so it cannot be
                  saved as a note here. You can still copy it.
                </p>
              )}

              <pre
                className="atlas-code-block atlas-analyst-report"
                tabIndex={0}
                role="region"
                aria-label="Report"
                data-testid="atlas-analyst-report"
              >
                {showRawJson ? JSON.stringify(data, null, 2) : result.report}
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
