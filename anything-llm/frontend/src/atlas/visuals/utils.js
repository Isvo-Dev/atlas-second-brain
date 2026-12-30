import { API_BASE } from "@/utils/constants";
import { baseHeaders } from "@/utils/request";

export const VIDEO_EXTENSIONS = [".mp4", ".webm", ".mov", ".m4v"];
export const AUDIO_EXTENSIONS = [".mp3", ".m4a", ".wav", ".ogg", ".flac"];
export const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp"];
export const TEXT_EXTENSIONS = [
  ".md",
  ".markdown",
  ".txt",
  ".eml",
  ".json",
  ".csv",
  ".log",
];
export const OFFICE_EXTENSIONS = [".docx", ".pptx", ".xlsx", ".html", ".htm"];

export function atlasFetchHeaders() {
  const raw = baseHeaders();
  const clean = {};
  for (const [k, v] of Object.entries(raw || {})) {
    if (v !== null && v !== undefined && v !== "") {
      clean[k] = v;
    }
  }
  return clean;
}

export function resolveApiUrl(urlPath = "") {
  const s = String(urlPath || "").trim();
  if (!s) return "";
  if (s.startsWith("/api/") && API_BASE !== "/api") {
    return `${API_BASE}${s.slice(4)}`;
  }
  return s;
}

export function buildOriginalUrl(workspaceSlug, filename) {
  if (!workspaceSlug || !filename) return "";
  return `${API_BASE}/atlas/originals/${encodeURIComponent(
    workspaceSlug
  )}/${encodeURIComponent(filename)}`;
}

/** `docId` decides when it is given, because two notes can have one file name. */
export function buildSavedTextUrl(workspaceSlug, filename, docId) {
  if (!workspaceSlug || !filename) return "";
  const which = docId ? `?docId=${encodeURIComponent(docId)}` : "";
  return `${API_BASE}/atlas/workspaces/${encodeURIComponent(
    workspaceSlug
  )}/saved-text/${encodeURIComponent(filename)}${which}`;
}

export function buildDocumentsMetaUrl(workspaceSlug) {
  if (!workspaceSlug) return "";
  return `${API_BASE}/atlas/workspaces/${encodeURIComponent(
    workspaceSlug
  )}/documents-meta`;
}

export function buildGraphUrl(workspaceSlug, { threshold = 0.35, scope } = {}) {
  if (!workspaceSlug) return "";
  const params = new URLSearchParams();
  params.set("threshold", Number(threshold).toFixed(2));
  if (scope === "all") {
    params.set("scope", "all");
  } else {
    params.set("scope", "workspace");
  }
  return `${API_BASE}/atlas/workspaces/${encodeURIComponent(
    workspaceSlug
  )}/graph?${params.toString()}`;
}

export function getExtension(filename = "") {
  const clean = String(filename || "")
    .split("?")[0]
    .split("#")[0]
    .trim()
    .toLowerCase();
  const idx = clean.lastIndexOf(".");
  return idx >= 0 ? clean.slice(idx) : "";
}

/**
 * Classifies a file into one of: "pdf" | "video" | "repo" | "podcast" | "screenshot" | "note" | "article" | "office" | "other".
 */
export function classifyFileKind(filename = "", docType = "") {
  const dt = String(docType || "")
    .trim()
    .toLowerCase();
  const ext = getExtension(filename);

  if (dt === "repo" || dt === "github") return "repo";
  if (dt === "article") return "article";
  if (dt === "pdf" || ext === ".pdf") return "pdf";
  if (
    dt === "video" ||
    dt === "reel" ||
    dt === "media" ||
    VIDEO_EXTENSIONS.includes(ext)
  ) {
    return "video";
  }
  if (dt === "podcast" || dt === "audio" || AUDIO_EXTENSIONS.includes(ext)) {
    return "podcast";
  }
  if (dt === "screenshot" || dt === "image" || IMAGE_EXTENSIONS.includes(ext)) {
    return "screenshot";
  }
  if (
    dt === "note" ||
    dt === "markdown" ||
    dt === "text" ||
    TEXT_EXTENSIONS.includes(ext)
  ) {
    return "note";
  }
  if (dt === "office" || OFFICE_EXTENSIONS.includes(ext)) {
    return "office";
  }
  return "other";
}

const TITLE_ACRONYMS = new Set([
  "ai",
  "api",
  "cpu",
  "css",
  "db",
  "gpu",
  "html",
  "http",
  "icm",
  "id",
  "js",
  "json",
  "llm",
  "mcp",
  "nist",
  "ocr",
  "pdf",
  "ram",
  "sicp",
  "sp",
  "sql",
  "ui",
  "url",
  "ux",
]);

const TITLE_SMALL_WORDS = new Set([
  "a",
  "an",
  "and",
  "as",
  "at",
  "by",
  "for",
  "in",
  "of",
  "on",
  "or",
  "the",
  "to",
  "with",
]);

export function prettyTitle(title, filename) {
  const raw = String(title || filename || "Untitled").trim();
  if (!raw) return "Untitled";
  // In a sentence, only the ending of a file is one: "Node.js" is a word.
  const isFile = !/\s/.test(raw) || classifyFileKind(raw) !== "other";
  const withoutExt = isFile ? raw.replace(/\.[^.\s]{1,6}$/, "").trim() : raw;

  // If title already reads like human prose (contains spaces or non-ASCII text), preserve cleanly.
  if (/\s/.test(withoutExt) || /[^\x20-\x7E]/.test(withoutExt)) {
    return withoutExt.replace(/[_]+/g, " ").replace(/\s+/g, " ").trim();
  }

  // Humanize slug-like filenames (e.g. "04-nist-sp-800-207-zero-trust-architecture")
  const strippedOrder = withoutExt.replace(/^\d{2,3}[-_](?=[a-zA-Z])/, "");
  // Keep hyphen inside numeric standard codes like "800-207"
  const tokens = strippedOrder
    .replace(/(\d)-(\d)/g, "$1\u2011$2")
    .split(/[-_]+/)
    .filter(Boolean);

  if (tokens.length === 0) return withoutExt;

  return tokens
    .map((tok, idx) => {
      const normalized = tok.replace(/\u2011/g, "-");
      const lower = normalized.toLowerCase();
      if (TITLE_ACRONYMS.has(lower)) return lower.toUpperCase();
      if (/^\d+[a-z]?$/i.test(normalized) || /^\d+-\d+$/.test(normalized)) {
        return normalized;
      }
      if (idx > 0 && TITLE_SMALL_WORDS.has(lower)) return lower;
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(" ");
}

/**
 * Strips raw Markdown syntax noise (# headings, bold/italic markers, backticks,
 * blockquotes, HTML comments) so shelf cards and 3D node excerpts read cleanly.
 */
export function cleanPreviewSnippet(raw = "", maxLen = 220) {
  const cleaned = String(raw || "")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(^|\s)[>#*]+(?=\s)/g, " ")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (!maxLen || cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1).trimEnd()}…`;
}

export function truncateLabel(text = "", maxChars = 26) {
  const s = String(text || "").trim();
  if (s.length <= maxChars) return s;
  return `${s.slice(0, maxChars - 1).trimEnd()}…`;
}

export function prefersReducedMotion() {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

export function shortSha(sha256) {
  const s = String(sha256 || "").trim();
  return s ? s.slice(0, 8) : "";
}

export function formatParserBadge(parserUsed) {
  const raw = String(parserUsed || "")
    .trim()
    .toLowerCase();
  if (!raw) return "";
  if (raw.includes("indra")) return "Indra OCR";
  if (raw.includes("docling")) return "Docling";
  if (raw.includes("qwen") || raw.includes("vision") || raw.includes("vl")) {
    return "Qwen-VL";
  }
  if (raw.includes("ffmpeg") || raw.includes("media")) return "FFmpeg";
  if (raw.includes("note") || raw.includes("cited")) return "Cited Note";
  if (raw.includes("stdlib") || raw.includes("plain") || raw.includes("text")) {
    return "Text";
  }
  return String(parserUsed).trim();
}

export function formatSeconds(sec) {
  const s = Math.max(0, Number(sec) || 0);
  if (s >= 60) {
    const mins = Math.floor(s / 60);
    const rem = (s % 60).toFixed(1).padStart(4, "0");
    return `${mins}:${rem}`;
  }
  return `${s.toFixed(1)}s`;
}

/**
 * Extracts clickable [visual X.Xs] cues from either structured metadata arrays
 * or parsed markdown/excerpt text.
 */
export function extractVisualTimestamps(metaOrText) {
  const cues = [];
  const seen = new Set();

  const pushCue = (seconds, caption = "") => {
    const val = Number(seconds);
    if (!Number.isFinite(val) || val < 0) return;
    const key = val.toFixed(1);
    if (seen.has(key)) return;
    seen.add(key);
    cues.push({
      seconds: val,
      label: `[visual ${key}s]`,
      caption: String(caption || "").trim(),
    });
  };

  if (metaOrText && typeof metaOrText === "object") {
    const rawList =
      metaOrText.visualTimestamps ||
      metaOrText.visual_timestamps ||
      metaOrText.timestamps ||
      metaOrText.cues ||
      metaOrText.segments ||
      [];
    if (Array.isArray(rawList)) {
      for (const item of rawList) {
        if (typeof item === "number") {
          pushCue(item, "");
        } else if (item && typeof item === "object") {
          const sec =
            item.seconds ??
            item.timestamp ??
            item.time ??
            item.t ??
            item.start_sec;
          const cap =
            item.caption ?? item.description ?? item.text ?? item.label ?? "";
          if (sec !== undefined) pushCue(sec, cap);
        }
      }
    }

    if (Array.isArray(metaOrText.locators)) {
      for (const loc of metaOrText.locators) {
        if (typeof loc === "string") {
          const m = loc.match(/visual\s+(\d+(?:\.\d+)?)s?/i);
          if (m) pushCue(parseFloat(m[1]), "");
        } else if (loc && typeof loc === "object") {
          const sec = loc.seconds ?? loc.timestamp ?? loc.time ?? loc.start_sec;
          if (sec !== undefined) {
            pushCue(sec, loc.caption || loc.description || loc.text || "");
          } else if (typeof loc.locator === "string") {
            const m = loc.locator.match(/visual\s+(\d+(?:\.\d+)?)s?/i);
            if (m) pushCue(parseFloat(m[1]), loc.text || loc.caption || "");
          }
        }
      }
    }
  }

  const textCandidates = [];
  if (typeof metaOrText === "string") {
    textCandidates.push(metaOrText);
  } else if (metaOrText && typeof metaOrText === "object") {
    if (typeof metaOrText.parsedMarkdown === "string") {
      textCandidates.push(metaOrText.parsedMarkdown);
    }
    if (typeof metaOrText.parsed_markdown === "string") {
      textCandidates.push(metaOrText.parsed_markdown);
    }
    if (typeof metaOrText.excerpt === "string") {
      textCandidates.push(metaOrText.excerpt);
    }
    if (typeof metaOrText.content === "string") {
      textCandidates.push(metaOrText.content);
    }
  }

  const cueRegex = /\[visual\s+(\d+(?:\.\d+)?)s?\]([^\n\[]*)/gi;
  for (const text of textCandidates) {
    let match;
    while ((match = cueRegex.exec(text)) !== null) {
      const sec = parseFloat(match[1]);
      const cap = (match[2] || "").replace(/^[\s:\-–—]+/, "").trim();
      pushCue(sec, cap);
    }
  }

  cues.sort((a, b) => a.seconds - b.seconds);
  return cues;
}

/**
 * Normalizes a document metadata entry returned by
 * GET /api/atlas/workspaces/:slug/documents-meta.
 */
import { reelTitle } from "./reelTopics.mjs";

export function normalizeDocMeta(raw, workspaceSlug) {
  if (!raw || typeof raw !== "object") return null;
  const storedFilename = raw.filename || raw.stored_filename || "";
  const originalFilename =
    raw.originalFilename ||
    raw.original_filename ||
    storedFilename ||
    raw.name ||
    "";
  const filename =
    storedFilename || originalFilename || raw.docId || raw.id || "";
  const docType = classifyFileKind(
    originalFilename || filename,
    raw.docType || raw.doc_type || raw.type || raw.group
  );
  const rawUrl = raw.originalUrl || raw.original_url || "";
  const resolvedOriginalUrl = rawUrl
    ? resolveApiUrl(rawUrl)
    : filename && docType !== "note" && docType !== "article"
      ? buildOriginalUrl(workspaceSlug, filename)
      : "";

  const pageCountRaw = raw.pageCount ?? raw.page_count ?? raw.pages ?? null;
  const pageCount =
    pageCountRaw !== null && Number.isFinite(Number(pageCountRaw))
      ? Number(pageCountRaw)
      : null;

  const visualCues = extractVisualTimestamps(raw);

  return {
    ...raw,
    workspace: workspaceSlug,
    docId: raw.docId || raw.doc_id || raw.id || filename,
    title:
      (docType === "video" ? reelTitle(raw) : raw.title) ||
      prettyTitle("", originalFilename || filename),
    filename,
    originalFilename: originalFilename || filename,
    originalUrl: resolvedOriginalUrl,
    thumbnailUrl: localPoster({ ...raw, workspace: workspaceSlug }),
    docType,
    parserUsed: raw.parserUsed || raw.parser_used || raw.parser || "",
    pageCount,
    sha256: raw.sha256 || raw.hash || "",
    excerpt: raw.excerpt || raw.snippet || raw.preview || "",
    createdAt: raw.createdAt || raw.created_at || null,
    visualCues,
  };
}

export function extractDocList(payload, workspaceSlug) {
  const list = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.documents)
      ? payload.documents
      : Array.isArray(payload?.items)
        ? payload.items
        : Array.isArray(payload?.data)
          ? payload.data
          : [];
  return list
    .map((item) => normalizeDocMeta(item, workspaceSlug))
    .filter(Boolean);
}

export function detectWebGLSupport() {
  try {
    const canvas = document.createElement("canvas");
    const gl =
      canvas.getContext("webgl2") ||
      canvas.getContext("webgl") ||
      canvas.getContext("experimental-webgl");
    return Boolean(gl);
  } catch {
    return false;
  }
}

export function localPoster(node, source = node.thumbnailUrl) {
  if (!source || !node.workspace) return null;
  try {
    const url = new URL(source, window.location.origin);
    const prefix =
      "/api/atlas/originals/" + encodeURIComponent(node.workspace) + "/";
    return url.origin === window.location.origin &&
      url.pathname.startsWith(prefix)
      ? url.pathname
      : null;
  } catch {
    return null;
  }
}
