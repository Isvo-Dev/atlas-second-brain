import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  SidebarSimple,
  Code,
  Eye,
  Copy,
  Check,
  DownloadSimple,
  BookmarkSimple,
  CircleNotch,
  X,
} from "@phosphor-icons/react";
import Workspace from "@/models/workspace";
import { isGeneralChat, saveTarget, splitWorkspaces } from "./chatScope.mjs";
import showToast from "@/utils/toast";
import { saveNoteAfterWarning } from "./saveNote";
import DOMPurify from "@/utils/chat/purify";
import { hasProgram, ownDrawing, ownPage } from "./ownPage.mjs";
import {
  SourceCheckButton,
  SourceCheckResults,
} from "./sourceCheck/SourceCheck";
import { useSourceCheck } from "./sourceCheck/useSourceCheck";
import { useOpenPassage } from "./sourceCheck/useOpenPassage";
import { useAtlas } from "./AtlasContext";

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Extracts the primary previewable artifact (HTML, SVG, code block, or Markdown)
 * from an assistant reply so Atlas can render it side-by-side without external CDNs.
 */
export function extractArtifactFromMessage(content = "", question = "") {
  const raw = String(content || "").trim();
  const titleFromQuestion = String(question || "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 64);

  // 1. Check fenced code blocks (prefer html / svg first, then longest code block)
  const fenceRe = /```([a-zA-Z0-9_-]*)\r?\n([\s\S]*?)```/g;
  const blocks = [];
  let m;
  while ((m = fenceRe.exec(raw)) !== null) {
    blocks.push({
      lang: (m[1] || "").toLowerCase(),
      code: (m[2] || "").trim(),
    });
  }

  const htmlBlock = blocks.find(
    (b) =>
      b.lang === "html" ||
      b.lang === "htm" ||
      b.code.startsWith("<!DOCTYPE html")
  );
  if (htmlBlock) {
    return {
      kind: "html",
      lang: "html",
      ext: "html",
      title: titleFromQuestion || "Web page",
      body: htmlBlock.code,
      fullMarkdown: raw,
    };
  }

  const svgBlock = blocks.find(
    (b) =>
      b.lang === "svg" ||
      (b.code.startsWith("<svg") && b.code.includes("</svg>"))
  );
  if (svgBlock) {
    return {
      kind: "svg",
      lang: "svg",
      ext: "svg",
      title: titleFromQuestion || "Picture",
      body: svgBlock.code,
      fullMarkdown: raw,
    };
  }

  const headingMatch = raw.match(/^#{1,3}\s+(.+)$/m);
  const derivedTitle = headingMatch
    ? headingMatch[1].trim().slice(0, 72)
    : titleFromQuestion || "Answer";

  if (blocks.length === 1 && blocks[0].code.length > raw.length * 0.55) {
    const lang = blocks[0].lang || "txt";
    return {
      kind: "code",
      lang,
      ext:
        lang === "javascript" ? "js" : lang === "python" ? "py" : lang || "txt",
      title: derivedTitle,
      body: blocks[0].code,
      fullMarkdown: raw,
    };
  }

  return {
    kind: "markdown",
    lang: "markdown",
    ext: "md",
    title: derivedTitle,
    body: raw,
    fullMarkdown: raw,
  };
}

/**
 * Lightweight, zero-dependency, XSS-safe Markdown-to-HTML renderer for Document Artifacts.
 */
function renderSafeMarkdownHtml(md = "") {
  const lines = String(md || "").split(/\r?\n/);
  const out = [];
  let inCode = false;
  let codeBuf = [];
  let inList = false;

  const inline = (txt) =>
    escapeHtml(txt)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\*([^*]+)\*/g, "<em>$1</em>");

  const closeList = () => {
    if (inList) {
      out.push("</ul>");
      inList = false;
    }
  };

  for (const line of lines) {
    if (line.trim().startsWith("```")) {
      closeList();
      if (!inCode) {
        inCode = true;
        codeBuf = [];
      } else {
        out.push(`<pre><code>${escapeHtml(codeBuf.join("\n"))}</code></pre>`);
        inCode = false;
      }
      continue;
    }
    if (inCode) {
      codeBuf.push(line);
      continue;
    }
    const h = line.match(/^(#{1,3})\s+(.+)$/);
    if (h) {
      closeList();
      const lvl = h[1].length;
      out.push(`<h${lvl}>${inline(h[2])}</h${lvl}>`);
      continue;
    }
    const li = line.match(/^\s*[-*]\s+(.+)$/);
    if (li) {
      if (!inList) {
        out.push("<ul>");
        inList = true;
      }
      out.push(`<li>${inline(li[1])}</li>`);
      continue;
    }
    if (!line.trim()) {
      closeList();
      continue;
    }
    closeList();
    out.push(`<p>${inline(line)}</p>`);
  }
  closeList();
  if (inCode && codeBuf.length) {
    out.push(`<pre><code>${escapeHtml(codeBuf.join("\n"))}</code></pre>`);
  }
  return out.join("\n");
}

export function OpenArtifactButton({
  workspaceSlug,
  chatId = null,
  question = "",
  content = "",
  sources = [],
}) {
  const { openArtifact } = useAtlas();
  if (!content || String(content).trim().length < 24) return null;

  return (
    <button
      type="button"
      className="atlas-menu-item"
      data-testid="atlas-open-artifact-btn"
      onClick={() =>
        openArtifact({
          workspaceSlug,
          chatId,
          question,
          content,
          sources,
        })
      }
      title="Read, download or save this answer in a panel beside the chat"
    >
      <SidebarSimple size={18} aria-hidden="true" />
      Open beside chat
    </button>
  );
}

export default function AtlasArtifactPane({ workspace }) {
  const {
    artifact: opened,
    closeArtifact,
    refreshWorkspaceDocsMeta,
    pdfDrawer,
  } = useAtlas();
  // An answer of another workspace is never shown here, not even for a moment.
  const isElsewhere =
    Boolean(opened?.workspaceSlug && workspace?.slug) &&
    opened.workspaceSlug !== workspace.slug;
  const artifact = isElsewhere ? null : opened;
  const [viewMode, setViewMode] = useState("preview");
  const [copied, setCopied] = useState(false);
  const [running, setRunning] = useState(false);
  const [workspaces, setWorkspaces] = useState([]);
  const [targetSlug, setTargetSlug] = useState(workspace?.slug || "");
  const [saving, setSaving] = useState(false);

  const extracted = useMemo(
    () =>
      artifact?.open
        ? extractArtifactFromMessage(artifact.content, artifact.question)
        : null,
    [artifact?.open, artifact?.content, artifact?.question]
  );

  useEffect(() => {
    if (!artifact?.open) return;
    setViewMode(extracted?.kind === "code" ? "source" : "preview");
    setRunning(false);
    const preferred = artifact.workspaceSlug || workspace?.slug || "";
    // A text from a normal chat has no workspace of its own.
    setTargetSlug(isGeneralChat({ slug: preferred }) ? "" : preferred);
    Workspace.all()
      .then((list) => {
        const shown = splitWorkspaces(
          Array.isArray(list) ? list : []
        ).workspaces;
        setWorkspaces(shown);
        setTargetSlug(saveTarget(shown, preferred));
      })
      .catch(() => {});
  }, [
    artifact?.open,
    artifact?.workspaceSlug,
    workspace?.slug,
    extracted?.kind,
    extracted?.body,
  ]);

  // The server finds the answer by its number, in the workspace it was given in.
  const askedIn = artifact?.workspaceSlug || workspace?.slug || "";
  const chatId = artifact?.chatId ?? null;
  const { openPassage } = useOpenPassage(askedIn);
  const check = useSourceCheck({
    key: artifact?.open ? `${askedIn}\n${chatId}\n${artifact.content}` : "",
    getReport: useCallback(
      async () => ({ slug: askedIn, chatId }),
      [askedIn, chatId]
    ),
  });

  const readerIsOpen = Boolean(pdfDrawer?.open);
  useEffect(() => {
    // Escape closes the reader first, when it lies over this panel.
    if (!artifact?.open || readerIsOpen) return;
    function onKeyDown(e) {
      if (e.key === "Escape") {
        e.preventDefault();
        closeArtifact();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [artifact?.open, readerIsOpen, closeArtifact]);

  if (!artifact?.open || !extracted) return null;

  const iframeSrcDoc =
    extracted.kind === "svg"
      ? `<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0f1117;padding:16px;box-sizing:border-box;}svg{max-width:100%;height:auto;}</style></head><body>${extracted.body}</body></html>`
      : extracted.kind === "html"
        ? extracted.body
        : "";
  // With its program off, the frame can neither send nor move anywhere.
  const canRun = hasProgram(iframeSrcDoc);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(extracted.body);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      showToast("The answer could not be copied.", "error");
    }
  }

  function handleDownload() {
    const file = {
      html: () => ownPage(extracted.body),
      svg: () => ownDrawing(extracted.body, DOMPurify.sanitize),
    }[extracted.kind];
    const blob = new Blob([file ? file() : extracted.body], {
      type:
        extracted.kind === "html"
          ? "text/html;charset=utf-8"
          : extracted.kind === "svg"
            ? "image/svg+xml;charset=utf-8"
            : "text/plain;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const safeName =
      extracted.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 48) || "atlas-artifact";
    const a = document.createElement("a");
    a.href = url;
    a.download = `${safeName}.${extracted.ext}`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleGraduateToVault() {
    const slug = targetSlug;
    if (!slug || saving) return;
    setSaving(true);
    try {
      const saved = await saveNoteAfterWarning(slug, {
        title: extracted.title,
        question: artifact.question || extracted.title,
        answer: extracted.fullMarkdown || extracted.body,
        citations: Array.isArray(artifact.sources) ? artifact.sources : [],
      });
      if (!saved) return;
      await refreshWorkspaceDocsMeta(slug);
      const wsName =
        workspaces.find((w) => w.slug === slug)?.name ||
        workspace?.name ||
        slug;
      showToast(`Saved as a note in "${wsName}".`, "success");
    } catch (err) {
      showToast(err?.message || "The note could not be saved.", "error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <aside
      className="atlas-artifact-pane"
      data-testid="atlas-artifact-pane"
      aria-label="Answer beside the chat"
    >
      <div className="atlas-artifact-header">
        <div className="atlas-artifact-title-wrap">
          <span className="atlas-badge">{extracted.kind}</span>
          <h2 className="atlas-artifact-title" title={extracted.title}>
            {extracted.title}
          </h2>
        </div>
        <div className="atlas-artifact-controls">
          <div
            className="atlas-segmented"
            role="tablist"
            aria-label="How to show it"
          >
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "preview"}
              className={`atlas-segmented-btn ${viewMode === "preview" ? "is-active" : ""}`}
              onClick={() => setViewMode("preview")}
            >
              <Eye size={13} />
              <span>Preview</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "source"}
              className={`atlas-segmented-btn ${viewMode === "source" ? "is-active" : ""}`}
              onClick={() => setViewMode("source")}
            >
              <Code size={13} />
              <span>Source</span>
            </button>
          </div>
          <button
            type="button"
            className="atlas-btn"
            onClick={handleCopy}
            title="Copy"
            aria-label="Copy"
          >
            {copied ? <Check size={13} /> : <Copy size={13} />}
          </button>
          <button
            type="button"
            className="atlas-btn"
            onClick={handleDownload}
            title={`Download as .${extracted.ext}`}
            aria-label="Download"
          >
            <DownloadSimple size={13} />
          </button>
          <button
            type="button"
            className="atlas-btn"
            onClick={closeArtifact}
            title="Close (Esc)"
            aria-label="Close"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="atlas-artifact-body">
        {viewMode === "preview" &&
        (extracted.kind === "html" || extracted.kind === "svg") ? (
          <div className="atlas-artifact-page">
            {canRun && !running && (
              <div className="atlas-artifact-program" role="note">
                <span>This page has a program in it. It is switched off.</span>
                <button
                  type="button"
                  className="atlas-btn"
                  onClick={() => setRunning(true)}
                >
                  Run it
                </button>
              </div>
            )}
            <iframe
              key={String(running)}
              title={extracted.title}
              sandbox={running ? "allow-scripts" : ""}
              srcDoc={ownPage(iframeSrcDoc)}
              className="atlas-artifact-iframe"
            />
          </div>
        ) : viewMode === "preview" && extracted.kind === "markdown" ? (
          <div
            className="atlas-artifact-markdown"
            dangerouslySetInnerHTML={{
              __html: renderSafeMarkdownHtml(extracted.body),
            }}
          />
        ) : (
          <pre className="atlas-artifact-code">
            <code>{extracted.body}</code>
          </pre>
        )}
        {extracted.kind === "markdown" && (
          <SourceCheckResults check={check} onOpen={openPassage} />
        )}
      </div>

      <div className="atlas-artifact-footer">
        {extracted.kind === "markdown" && askedIn && chatId && (
          <SourceCheckButton check={check} className="atlas-btn" />
        )}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "8px",
            flex: 1,
            minWidth: 0,
          }}
        >
          <label
            htmlFor="atlas-artifact-target-ws"
            style={{
              fontSize: "var(--atlas-text-label)",
              color: "var(--atlas-ink-muted)",
              whiteSpace: "nowrap",
            }}
          >
            Save to
          </label>
          <select
            id="atlas-artifact-target-ws"
            value={targetSlug}
            onChange={(e) => setTargetSlug(e.target.value)}
            className="atlas-input"
            style={{
              maxWidth: "220px",
              padding: "4px 8px",
              fontSize: "var(--atlas-text-control)",
            }}
          >
            {workspaces.length === 0 &&
              workspace?.slug &&
              !isGeneralChat(workspace) && (
                <option value={workspace.slug}>
                  {workspace.name || workspace.slug}
                </option>
              )}
            {workspaces.map((ws) => (
              <option key={ws.slug} value={ws.slug}>
                {ws.name}
              </option>
            ))}
          </select>
        </div>
        <button
          type="button"
          className="atlas-btn atlas-btn-primary"
          disabled={saving || !targetSlug}
          data-testid="atlas-artifact-save-vault"
          onClick={handleGraduateToVault}
        >
          {saving ? (
            <CircleNotch size={13} className="animate-spin" />
          ) : (
            <BookmarkSimple size={13} weight="bold" />
          )}
          <span>{saving ? "Saving..." : "Save as note"}</span>
        </button>
      </div>
    </aside>
  );
}
