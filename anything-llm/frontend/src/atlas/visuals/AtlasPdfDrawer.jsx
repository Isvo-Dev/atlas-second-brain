import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import "./visuals.css";
import "./library.css";
import { useAtlas } from "../AtlasContext";
import PostCopyNote from "./PostCopyNote";
import Workspace from "@/models/workspace";
import { getPdfJs, markPdfWorkerTermination } from "./pdfWorker";
import { VisualErrorBoundary } from "./VisualErrorBoundary";
import PodcastViewer from "./PodcastViewer";
import { sourceType } from "./libraryView.mjs";
import {
  SourceCheckButton,
  SourceCheckResults,
} from "../sourceCheck/SourceCheck";
import { useSourceCheck } from "../sourceCheck/useSourceCheck";
import { useOpenPassage } from "../sourceCheck/useOpenPassage";
import { markPassage } from "./passageMark.mjs";
import { findDocument } from "./findDocument.mjs";
import { SourceTopics } from "./SourceTopics";
import { useDigest } from "../digest/useDigest";
import { saidAt } from "../digest/digestText.mjs";
import { DigestOffer, SourceDigest, hasDigest } from "../digest/SourceDigest";
import { SavedArticle, dateText, siteOf, useSavedText } from "./SavedArticle";
import {
  atlasFetchHeaders,
  buildDocumentsMetaUrl,
  buildOriginalUrl,
  buildSavedTextUrl,
  classifyFileKind,
  extractDocList,
  extractVisualTimestamps,
  formatSeconds,
  prettyTitle,
} from "./utils";

// The name people gave the workspace. Never shows the slug, not even while
// the name loads.
export function useWorkspaceName(slug) {
  const [known, setKnown] = useState({ slug: null, name: "" });
  useEffect(() => {
    if (!slug) return undefined;
    let current = true;
    Workspace.bySlug(slug)
      .then((workspace) => {
        if (current) setKnown({ slug, name: workspace?.name || "" });
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [slug]);
  return (known.slug === slug && known.name) || "This workspace";
}

// What the Shelf knows about this file, with the title it shows there. The list can be older
// than the source, so the title that came with its text helps out.
function useSource(workspaceSlug, filename, docId, savedTitle) {
  const { docsMetaBySlug } = useAtlas();
  const documents = docsMetaBySlug?.[workspaceSlug]?.documents;
  return useMemo(() => {
    if (!filename) return { doc: null, title: "" };
    const doc = findDocument(extractDocList(documents, workspaceSlug), {
      docId,
      filename,
    });
    const title = prettyTitle(
      doc?.title || savedTitle,
      doc?.originalFilename || filename
    );
    return { doc, title };
  }, [documents, workspaceSlug, filename, docId, savedTitle]);
}

function PdfDocumentCanvas({
  originalUrl,
  initialPage,
  pageNumber,
  zoom,
  onPageCount,
  onPageChange,
}) {
  const canvasRef = useRef(null);
  const pdfDocRef = useRef(null);
  const renderTaskRef = useRef(null);

  const [loadingDoc, setLoadingDoc] = useState(true);
  const [renderingPage, setRenderingPage] = useState(false);
  const [error, setError] = useState("");
  const [numPages, setNumPages] = useState(0);

  // Load PDF document when originalUrl changes
  useEffect(() => {
    let cancelled = false;
    let activeLoadingTask = null;
    let loadedDoc = null;

    setLoadingDoc(true);
    setError("");
    setNumPages(0);
    pdfDocRef.current = null;

    if (!originalUrl) {
      setLoadingDoc(false);
      setError("No document URL available.");
      return undefined;
    }

    const load = async () => {
      try {
        const pdfjs = getPdfJs();
        const loadingTask = pdfjs.getDocument({
          url: originalUrl,
          httpHeaders: atlasFetchHeaders(),
          isEvalSupported: false,
          useSystemFonts: true,
        });
        activeLoadingTask = loadingTask;
        loadingTask.promise.catch(() => {});

        const doc = await loadingTask.promise;
        if (cancelled) {
          doc.destroy().catch(() => {});
          return;
        }
        loadedDoc = doc;
        pdfDocRef.current = doc;
        const total = doc.numPages || 1;
        setNumPages(total);
        onPageCount(total);

        const clamped = Math.max(1, Math.min(total, Number(initialPage) || 1));
        onPageChange(clamped);
        setLoadingDoc(false);
      } catch (err) {
        if (cancelled) return;
        setLoadingDoc(false);
        const msg =
          err?.status === 404
            ? "The original PDF was not found in this workspace."
            : err?.message || "Failed to load PDF document.";
        setError(msg);
      }
    };

    load();

    return () => {
      cancelled = true;
      markPdfWorkerTermination();
      if (renderTaskRef.current) {
        try {
          renderTaskRef.current.cancel();
        } catch {}
        renderTaskRef.current = null;
      }
      if (loadedDoc) {
        loadedDoc.destroy().catch(() => {});
      } else if (activeLoadingTask) {
        activeLoadingTask.destroy().catch(() => {});
      }
      pdfDocRef.current = null;
    };
  }, [originalUrl]);

  // Render active page on pageNumber / zoom / load completion
  useEffect(() => {
    const doc = pdfDocRef.current;
    const canvas = canvasRef.current;
    if (!doc || !canvas || loadingDoc || error || numPages < 1)
      return undefined;

    let cancelled = false;
    const targetPage = Math.max(1, Math.min(numPages, Number(pageNumber) || 1));

    const renderPage = async () => {
      if (renderTaskRef.current) {
        try {
          renderTaskRef.current.cancel();
        } catch {}
        renderTaskRef.current = null;
      }

      setRenderingPage(true);
      try {
        const page = await doc.getPage(targetPage);
        if (cancelled) {
          page.cleanup();
          return;
        }

        const baseViewport = page.getViewport({ scale: 1 });
        const desiredCssWidth = Math.max(
          260,
          Math.min(680, baseViewport.width) * zoom
        );
        const cssScale = desiredCssWidth / Math.max(1, baseViewport.width);
        const dpr = Math.min(window.devicePixelRatio || 1, 2);

        const viewport = page.getViewport({ scale: cssScale * dpr });
        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        canvas.style.width = `${Math.round(viewport.width / dpr)}px`;
        // The height follows from visuals.css, also where the page is narrower than this.

        const ctx = canvas.getContext("2d", { alpha: false });
        if (!ctx || cancelled) {
          page.cleanup();
          return;
        }
        ctx.fillStyle = "#FDFCF9";
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        const task = page.render({ canvasContext: ctx, viewport });
        renderTaskRef.current = task;
        task.promise.catch(() => {});
        await task.promise;
        renderTaskRef.current = null;
        page.cleanup();
        if (!cancelled) setRenderingPage(false);
      } catch (err) {
        if (cancelled || err?.name === "RenderingCancelledException") return;
        setRenderingPage(false);
        setError(err?.message || "Unable to render this PDF page.");
      }
    };

    renderPage();

    return () => {
      cancelled = true;
      markPdfWorkerTermination();
      if (renderTaskRef.current) {
        try {
          renderTaskRef.current.cancel();
        } catch {}
        renderTaskRef.current = null;
      }
    };
  }, [loadingDoc, error, numPages, pageNumber, zoom]);

  if (error) {
    return (
      <div className="av-error-box" style={{ maxWidth: 520, width: "100%" }}>
        <div className="av-error-title">Could not open PDF</div>
        <p className="av-error-detail">{error}</p>
        {originalUrl && (
          <a
            href={originalUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="av-btn av-btn-primary"
          >
            Open original file
          </a>
        )}
      </div>
    );
  }

  return (
    <div className="av-pdf-stage">
      {loadingDoc && (
        <div
          className="av-skeleton"
          style={{ width: 460, maxWidth: "100%", height: 580 }}
          aria-label="Loading PDF"
        />
      )}
      <div
        className={`av-pdf-canvas-frame${
          !loadingDoc && renderingPage ? " av-pdf-rendering" : ""
        }`}
        style={{ display: loadingDoc ? "none" : "block" }}
      >
        <canvas ref={canvasRef} />
      </div>
      {!loadingDoc && renderingPage && (
        <div className="av-pdf-rendering-pill" aria-live="polite">
          Loading page {pageNumber}…
        </div>
      )}
    </div>
  );
}

function VideoReelViewer({ originalUrl, workspaceSlug, filename, second }) {
  const videoRef = useRef(null);
  const [cues, setCues] = useState([]);
  const [silentNote, setSilentNote] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [videoError, setVideoError] = useState("");

  // Also when the same video is open already.
  useEffect(() => {
    const el = videoRef.current;
    if (el?.readyState >= 1 && second) el.currentTime = second;
  }, [second]);

  useEffect(() => {
    let cancelled = false;
    setCues([]);
    setSilentNote(false);
    setVideoError("");

    if (!workspaceSlug || !filename) return undefined;

    const loadMeta = async () => {
      try {
        const res = await fetch(buildDocumentsMetaUrl(workspaceSlug), {
          headers: atlasFetchHeaders(),
        });
        if (!res.ok || cancelled) return;
        const payload = await res.json();
        const docs = extractDocList(payload, workspaceSlug);
        const targetLower = String(filename).toLowerCase();
        const match = docs.find(
          (d) =>
            String(d.originalFilename || "").toLowerCase() === targetLower ||
            String(d.filename || "").toLowerCase() === targetLower ||
            String(d.title || "").toLowerCase() === targetLower
        );
        if (!cancelled && match) {
          const parsedCues = extractVisualTimestamps(match);
          setCues(parsedCues);
          const excerptLower = String(match.excerpt || "").toLowerCase();
          if (
            excerptLower.includes("silent") ||
            excerptLower.includes("no audio") ||
            excerptLower.includes("visual-only")
          ) {
            setSilentNote(true);
          }
        }
      } catch {
        // Optional metadata enrichment; video still plays directly.
      }
    };

    loadMeta();
    return () => {
      cancelled = true;
    };
  }, [workspaceSlug, filename]);

  const seekTo = (seconds) => {
    const el = videoRef.current;
    if (!el) return;
    try {
      el.currentTime = Math.max(0, Number(seconds) || 0);
      el.play().catch(() => {});
    } catch {}
  };

  return (
    <div className="av-video-shell">
      {videoError ? (
        <div className="av-error-box">
          <div className="av-error-title">Video playback unavailable</div>
          <p className="av-error-detail">{videoError}</p>
          <a
            href={originalUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="av-btn av-btn-primary"
          >
            Open original video
          </a>
        </div>
      ) : (
        <div className="av-video-frame">
          <video
            ref={videoRef}
            src={originalUrl}
            controls
            preload="metadata"
            playsInline
            className="av-video-el"
            onLoadedMetadata={(e) => {
              if (second) e.currentTarget.currentTime = second;
            }}
            onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
            onError={() =>
              setVideoError(
                "This video could not be played here. The original file may be missing, or your browser may not support it."
              )
            }
          />
        </div>
      )}

      {silentNote && (
        <div className="av-scope-warning">
          This video has no speech. The moments below come from what its
          pictures show.
        </div>
      )}

      <div className="av-cue-panel">
        <div className="av-cue-head">
          <span>Moments in this video</span>
          <span className="av-badge av-badge-mono">
            {formatSeconds(currentTime)}
          </span>
        </div>
        {cues.length > 0 ? (
          <div className="av-cue-list">
            {cues.map((cue, idx) => {
              const nextSec = cues[idx + 1]?.seconds ?? Infinity;
              const isActive =
                currentTime >= cue.seconds - 0.3 && currentTime < nextSec - 0.3;
              return (
                <button
                  key={`${cue.seconds}-${idx}`}
                  type="button"
                  className={`av-cue-chip${
                    isActive ? " av-cue-chip-active" : ""
                  }`}
                  onClick={() => seekTo(cue.seconds)}
                  title={
                    cue.caption
                      ? `Jump to ${cue.label}: ${cue.caption}`
                      : `Jump to ${cue.label}`
                  }
                >
                  <span>{cue.label}</span>
                  {cue.caption && (
                    <span className="av-cue-caption" dir="auto">
                      {cue.caption}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        ) : (
          <p className="atlas-help">
            No moments are marked in this video. Use the bar in the player to
            move through it.
          </p>
        )}
      </div>
    </div>
  );
}

/** `savedText` is the text of exactly this document, when its id is known. */
function TextSourceViewer({
  originalUrl,
  workspaceSlug,
  filename,
  docId,
  savedText,
  passage,
}) {
  const textRef = useRef(null);
  const [content, setContent] = useState("");
  const [noteMeta, setNoteMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setContent("");
    setNoteMeta(null);

    const loadMeta = async () => {
      const res = await fetch(buildDocumentsMetaUrl(workspaceSlug), {
        headers: atlasFetchHeaders(),
        signal: controller.signal,
      });
      return res.ok ? extractDocList(await res.json(), workspaceSlug) : [];
    };

    const load = async () => {
      if (savedText) {
        setContent(savedText);
        setLoading(false);
        const docs = await loadMeta().catch(() => []);
        if (!controller.signal.aborted)
          setNoteMeta(findDocument(docs, { docId, filename }));
        return;
      }
      try {
        const res = await fetch(originalUrl, {
          headers: atlasFetchHeaders(),
          signal: controller.signal,
        });
        if (res.ok) {
          const text = await res.text();
          setContent(text);
          setLoading(false);
          return;
        }
        // Cited notes stored in 03-notes/ may not exist in 01-originals/;
        // fall back cleanly to workspace documents-meta preview.
        if (res.status === 404 && workspaceSlug) {
          const docs = await loadMeta();
          if (docs.length) {
            const target = String(filename || "").toLowerCase();
            const match =
              findDocument(docs, { docId, filename }) ??
              docs.find(
                (d) =>
                  String(d.filename || "").toLowerCase() === target ||
                  String(d.originalFilename || "").toLowerCase() === target ||
                  String(d.noteId || "").toLowerCase() ===
                    target.replace(/\.md$/i, "")
              );
            if (match && (match.excerpt || match.title)) {
              // The preview holds only the first words. The whole note is saved
              // under the name Atlas gave its file.
              const file = String(match.docpath || "")
                .split("/")
                .pop();
              const saved = file
                ? await fetch(buildSavedTextUrl(workspaceSlug, file), {
                    headers: atlasFetchHeaders(),
                    signal: controller.signal,
                  })
                : null;
              const whole = saved?.ok ? (await saved.json()).text : "";
              setNoteMeta(match);
              setContent(whole || match.excerpt || "");
              setLoading(false);
              return;
            }
          }
        }
        throw new Error(
          res.status === 404
            ? "The original text was not found in this workspace."
            : `The source could not be loaded (error ${res.status}).`
        );
      } catch (err) {
        if (err?.name === "AbortError") return;
        setError(err?.message || "Failed to load source text.");
        setLoading(false);
      }
    };

    load();
    return () => controller.abort();
  }, [originalUrl, workspaceSlug, filename, docId, savedText]);

  useEffect(() => markPassage(textRef.current, passage), [content, passage]);

  const handleCopy = () => {
    if (!content) return;
    navigator.clipboard
      ?.writeText(content)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1600);
      })
      .catch(() => {});
  };

  if (loading) {
    return (
      <div
        className="av-skeleton"
        style={{ width: "100%", maxWidth: 680, height: 340 }}
      />
    );
  }

  if (error) {
    return (
      <div className="av-error-box" style={{ maxWidth: 520, width: "100%" }}>
        <div className="av-error-title">Could not load text source</div>
        <p className="av-error-detail">{error}</p>
      </div>
    );
  }

  const lines = content.split(/\r?\n/);

  return (
    <div style={{ width: "100%", maxWidth: 680 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          marginBottom: 8,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          {noteMeta?.provenanceLabel && (
            <span className="av-badge av-badge-emerald">
              {noteMeta.provenanceLabel}
            </span>
          )}
          {noteMeta?.relativeNotePath && (
            <span className="av-badge av-badge-mono">
              {noteMeta.relativeNotePath}
            </span>
          )}
        </div>
        <button type="button" className="av-btn" onClick={handleCopy}>
          {copied ? "Copied" : "Copy text"}
        </button>
      </div>
      <div ref={textRef} className="av-text-preview" dir="auto">
        {lines.map((line, i) => {
          const pageMatch = line.match(/^<!--\s*page:\s*(\d+)\s*-->$/i);
          if (pageMatch) {
            return (
              <div key={i}>
                <span className="av-text-line-marker">Page {pageMatch[1]}</span>
              </div>
            );
          }
          if (/^#{1,6}\s+/.test(line)) {
            return (
              <span key={i} className="av-text-line-heading">
                {line}
              </span>
            );
          }
          return (
            <React.Fragment key={i}>
              {line}
              {"\n"}
            </React.Fragment>
          );
        })}
      </div>
    </div>
  );
}

export function AtlasPdfDrawer({
  open,
  workspaceSlug,
  filename,
  initialPage = 1,
  at = {},
  onOpen,
  onClose,
  onAsk,
}) {
  const closeBtnRef = useRef(null);
  const [pageNumber, setPageNumber] = useState(
    Math.max(1, Number(initialPage) || 1)
  );
  const [pageInput, setPageInput] = useState(
    String(Math.max(1, Number(initialPage) || 1))
  );
  const [numPages, setNumPages] = useState(0);
  const [zoom, setZoom] = useState(1.0);
  const workspaceName = useWorkspaceName(open ? workspaceSlug : null);
  const docId = at.docId ?? null;

  const fileKind = useMemo(() => classifyFileKind(filename, ""), [filename]);
  const saved = useSavedText(
    workspaceSlug,
    filename,
    open && fileKind === "note",
    docId
  );
  const { doc, title } = useSource(
    workspaceSlug,
    filename,
    docId,
    saved.source?.title
  );
  // Asked by its id, a note gives its text too. Only a source that is saved under this very name is shown as a page.
  const isPage =
    Boolean(saved.source) && (!docId || saved.source.filename === filename);
  const fileUrl = useMemo(
    () => buildOriginalUrl(workspaceSlug, filename),
    [workspaceSlug, filename]
  );
  const originalUrl = isPage ? saved.source.webAddress : fileUrl;

  // A web page is a source. Any other saved text can be a report to check.
  const canCheck =
    open &&
    fileKind === "note" &&
    !saved.loading &&
    saved.source?.docType !== "article";
  const { getDocs, openPassage } = useOpenPassage(
    workspaceSlug,
    useMemo(() => ({ docId, filename }), [docId, filename])
  );
  const check = useSourceCheck({
    key: JSON.stringify([workspaceSlug, docId, filename]),
    restore: Boolean(at.showCheck),
    getReport: useCallback(async () => {
      const doc = findDocument(await getDocs(), { docId, filename });
      if (!doc)
        throw Object.assign(
          new Error(
            "Atlas cannot tell which file this is. Open it from the Shelf, then check again."
          ),
          { status: 404 }
        );
      return { slug: workspaceSlug, docId: doc.docId };
    }, [getDocs, workspaceSlug, docId, filename]),
  });

  // digest: the summary beside the source
  const digest = useDigest(open ? workspaceSlug : null, filename, docId);
  const showsDigest = hasDigest(digest.digest);

  // Closing puts the focus back where it was.
  useEffect(() => {
    if (!open) return undefined;
    const opener = document.activeElement;
    return () => opener?.focus?.();
  }, [open]);

  // Move focus cleanly to Close button on open for keyboard accessibility (EXP-UX-01/03)
  useEffect(() => {
    if (!open) return undefined;
    const raf = requestAnimationFrame(() => {
      closeBtnRef.current?.focus?.();
    });
    return () => cancelAnimationFrame(raf);
  }, [open, filename, docId]);

  // Sync page when initialPage or filename changes
  useEffect(() => {
    const next = Math.max(1, Number(initialPage) || 1);
    setPageNumber(next);
    setPageInput(String(next));
  }, [initialPage, filename, docId, open]);

  // Reset zoom when switching files
  useEffect(() => {
    setZoom(1.0);
    setNumPages(0);
  }, [filename, workspaceSlug]);

  const goToPage = useCallback(
    (target) => {
      const parsed = parseInt(target, 10);
      if (!Number.isFinite(parsed)) {
        setPageInput(String(pageNumber));
        return;
      }
      const upper = numPages > 0 ? numPages : parsed;
      const clamped = Math.max(1, Math.min(upper, parsed));
      setPageNumber(clamped);
      setPageInput(String(clamped));
    },
    [numPages, pageNumber]
  );

  // Keyboard shortcuts (Esc to close, Left/Right for PDF pages)
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        onClose?.();
        return;
      }
      const tag = e.target?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea") return;
      if (fileKind === "pdf" && numPages > 1) {
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          goToPage(pageNumber - 1);
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          goToPage(pageNumber + 1);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose, fileKind, numPages, pageNumber, goToPage]);

  if (!open) return null;

  const ask = (more = {}) =>
    onAsk({
      title,
      filename,
      originalFilename: filename,
      docType: fileKind,
      ...(docId && { docId }),
      ...more,
    });
  // The same page can be asked for again after the person turned some pages.
  const goToPlace = ({ page, at: place }) => {
    onOpen(workspaceSlug, filename, page, { ...at, ...place });
    if (fileKind === "pdf") goToPage(page);
  };

  const type = sourceType(saved.source?.docType || fileKind);

  return (
    <div
      className="atlas-vis av-drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`Source viewer: ${title || "document"}`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div className={`av-drawer-panel${showsDigest ? " has-digest" : ""}`}>
        <header className="av-drawer-header">
          <div className="av-drawer-title-wrap">
            <span className={`av-badge ${type.cls}`}>{type.label}</span>
            <div className="av-drawer-names">
              <h2
                className="atlas-section-title av-drawer-title"
                title={title}
                dir="auto"
              >
                {title || "No file selected"}
              </h2>
              <p className="atlas-meta">
                {filename && (
                  <bdi>{siteOf(saved.source?.webAddress) || filename}</bdi>
                )}
                {saved.source?.webAddress &&
                  saved.source.keyRemoved &&
                  " · The key in the address was taken out, so the site may ask you to sign in"}
                {saved.source?.published &&
                  ` · Published ${dateText(saved.source.published)}`}
                {filename && workspaceSlug && " · "}
                {workspaceSlug && <bdi>{workspaceName}</bdi>}
              </p>
              <PostCopyNote doc={doc} />
            </div>
          </div>
          <div className="av-drawer-actions">
            {at.report && (
              <button
                type="button"
                className="av-btn"
                onClick={() =>
                  onOpen(workspaceSlug, at.report.filename, 1, {
                    docId: at.report.docId,
                    showCheck: true,
                  })
                }
                data-testid="atlas-reader-back"
              >
                Back to the report
              </button>
            )}
            {canCheck && !at.report && (
              <SourceCheckButton check={check} className="av-btn" />
            )}
            {workspaceSlug && filename && onAsk && (
              <button
                type="button"
                className="av-btn av-btn-primary"
                onClick={() => ask()}
                data-testid="atlas-reader-ask"
              >
                Ask about this
              </button>
            )}
            {originalUrl && (
              <a
                href={originalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="av-btn"
                title="Open original file in a new tab"
              >
                Open original
              </a>
            )}
            <button
              ref={closeBtnRef}
              type="button"
              className="av-btn av-btn-icon"
              onClick={onClose}
              aria-label="Close source viewer"
              title="Close (Esc)"
            >
              ✕
            </button>
          </div>
        </header>

        {workspaceSlug && filename && (
          <SourceTopics
            key={`${workspaceSlug}:${filename}`}
            workspaceSlug={workspaceSlug}
            filename={filename}
          />
        )}

        {fileKind === "pdf" && (
          <div className="av-drawer-toolbar">
            <div className="av-toolbar-group">
              <button
                type="button"
                className="av-btn"
                disabled={pageNumber <= 1}
                onClick={() => goToPage(pageNumber - 1)}
                title="Previous page (Left arrow)"
              >
                Prev
              </button>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  goToPage(pageInput);
                }}
                style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
              >
                <input
                  type="text"
                  inputMode="numeric"
                  className="av-input av-page-input"
                  value={pageInput}
                  onChange={(e) => setPageInput(e.target.value)}
                  onBlur={() => goToPage(pageInput)}
                  aria-label="Page number"
                />
                <span className="atlas-meta">/ {numPages || "—"}</span>
              </form>
              <button
                type="button"
                className="av-btn"
                disabled={numPages > 0 && pageNumber >= numPages}
                onClick={() => goToPage(pageNumber + 1)}
                title="Next page (Right arrow)"
              >
                Next
              </button>
              <span className="av-kbd-hint" aria-hidden="true">
                ← → Pages · Esc Close
              </span>
            </div>

            <div className="av-toolbar-group">
              <button
                type="button"
                className="av-btn av-btn-icon"
                disabled={zoom <= 0.5}
                onClick={() =>
                  setZoom((z) => Math.max(0.5, Number((z - 0.15).toFixed(2))))
                }
                title="Zoom out"
              >
                −
              </button>
              <button
                type="button"
                className="av-btn av-badge-mono"
                onClick={() => setZoom(1.0)}
                title="Reset zoom to 100%"
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                className="av-btn av-btn-icon"
                disabled={zoom >= 2.5}
                onClick={() =>
                  setZoom((z) => Math.min(2.5, Number((z + 0.15).toFixed(2))))
                }
                title="Zoom in"
              >
                +
              </button>
            </div>
          </div>
        )}

        {at.passage && fileKind === "pdf" && (
          <p className="av-drawer-passage atlas-help" dir="auto">
            Look on this page for: “{at.passage}”
          </p>
        )}

        {!showsDigest && (
          <DigestOffer
            digest={digest.digest}
            error={digest.error}
            onStart={digest.start}
          />
        )}

        <div className="av-digest-split">
          {showsDigest && (
            <SourceDigest
              {...digest}
              key={`${workspaceSlug}:${docId ?? filename}`}
              onGo={goToPlace}
              onAsk={onAsk && ((question) => ask({ question, only: true }))}
              webAddress={saved.source?.webAddress}
            />
          )}
          <div className="av-drawer-body">
            <VisualErrorBoundary
              resetKey={`${workspaceSlug}:${docId ?? filename}`}
              title="Source viewer encountered an error"
            >
              {!workspaceSlug || !filename ? (
                <div className="av-empty-state">
                  <div className="av-empty-title">No document selected</div>
                  <p className="av-empty-sub">
                    Choose a source on the Shelf, or a source named in an
                    answer, to read it here.
                  </p>
                </div>
              ) : fileKind === "pdf" ? (
                <PdfDocumentCanvas
                  originalUrl={originalUrl}
                  initialPage={initialPage}
                  pageNumber={pageNumber}
                  zoom={zoom}
                  onPageCount={(n) => setNumPages(n)}
                  onPageChange={(p) => {
                    setPageNumber(p);
                    setPageInput(String(p));
                  }}
                />
              ) : fileKind === "video" ? (
                <VideoReelViewer
                  second={at.second}
                  originalUrl={originalUrl}
                  workspaceSlug={workspaceSlug}
                  filename={filename}
                />
              ) : fileKind === "podcast" ? (
                <PodcastViewer
                  originalUrl={originalUrl}
                  workspaceSlug={workspaceSlug}
                  filename={filename}
                  moment={at.second ?? null}
                />
              ) : saved.loading ? (
                <div
                  className="av-skeleton"
                  style={{ width: "100%", maxWidth: 680, height: 340 }}
                />
              ) : isPage ? (
                <SavedArticle
                  text={saved.source.text}
                  passage={at.passage || saidAt(saved.source.text, at.second)}
                />
              ) : fileKind === "note" ? (
                <TextSourceViewer
                  passage={at.passage}
                  docId={docId}
                  savedText={saved.source?.text}
                  originalUrl={originalUrl}
                  workspaceSlug={workspaceSlug}
                  filename={filename}
                />
              ) : (
                <div className="av-empty-state">
                  <div className="av-empty-title">{title}</div>
                  <p className="av-empty-sub">
                    Atlas cannot show this kind of file here. Download the
                    original and open it in its own app.
                  </p>
                  {originalUrl && (
                    <a
                      href={originalUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      download={filename}
                      className="av-btn av-btn-primary"
                    >
                      Download original
                    </a>
                  )}
                </div>
              )}
            </VisualErrorBoundary>
            {canCheck && !at.report && (
              <SourceCheckResults check={check} onOpen={openPassage} />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default AtlasPdfDrawer;
