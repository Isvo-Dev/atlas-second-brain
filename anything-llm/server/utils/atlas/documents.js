const fs = require("fs");
const path = require("path");
const { v4: uuidv4 } = require("uuid");
const { Workspace } = require("../../models/workspace");
const { Document } = require("../../models/documents");
const { multiUserMode, userFromSession, safeJsonParse } = require("../http");
const { documentsPath, isWithin, sanitizeFileName } = require("../files");
const { inTurns } = require("./chatFirst");
const { checkReading } = require("./readableText");
const {
  getVaultRoot,
  validateSlug,
  sidecarJson,
  confineWithin,
} = require("./config");
const {
  pageAddress,
  realDescription,
  shownTitle,
  isArticle,
  plainWords,
  savedText,
} = require("./savedText");
const { recordedAddresses } = require("./linkAddress");
const { queueTopics, withTopics } = require("./topics");

const ATLAS_DOC_FOLDER = "atlas-vault";
const VIDEO_EXTS = new Set([".mp4", ".mov", ".mkv", ".webm", ".m4v", ".avi"]);
const AUDIO_EXTS = new Set([".mp3", ".m4a", ".wav", ".ogg", ".flac"]);
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const OFFICE_EXTS = new Set([".docx", ".pptx", ".xlsx", ".doc", ".ppt", ".xls", ".html", ".htm"]);
const MARKDOWN_EXTS = new Set([".md", ".markdown", ".txt", ".eml"]);
const VALID_DOC_TYPES = new Set([
  "pdf",
  "note",
  "video",
  "podcast",
  "screenshot",
  "repo",
  "office",
  "markdown",
]);

async function resolveWorkspaceBySlug(slug, request, response) {
  const cleanSlug = validateSlug(slug);
  const user = await userFromSession(request, response);
  const workspace = multiUserMode(response)
    ? await Workspace.getWithUser(user, { slug: cleanSlug })
    : await Workspace.get({ slug: cleanSlug });
  return { workspace, user, slug: cleanSlug };
}

async function ensureSidecarWorkspace(slug, description = "") {
  const cleanSlug = validateSlug(slug);
  const existing = await sidecarJson(
    `/icm/workspaces/${encodeURIComponent(cleanSlug)}/context`,
    { timeoutMs: 3000 }
  );
  if (existing.ok) return existing.data;

  const created = await sidecarJson("/icm/workspaces", {
    method: "POST",
    body: {
      slug: cleanSlug,
      description: String(description || ""),
      isolated_scope: true,
      cloud_mcp_allowed: false,
    },
    timeoutMs: 4000,
  });
  return created.ok ? created.data : null;
}

function classifyDocType({
  filename = "",
  originalFilename = "",
  parserUsed = "",
  isNote = false,
  docTypeHint = "",
}) {
  const hintLower = String(docTypeHint || "").trim().toLowerCase();
  if (VALID_DOC_TYPES.has(hintLower)) return hintLower;
  if (isNote) return "note";
  const parserLower = String(parserUsed || "").toLowerCase();
  if (parserLower === "github-extractor") return "repo";

  const candidate = String(originalFilename || filename || "").toLowerCase();
  const base = path.basename(candidate);
  if (base.startsWith("repo-") && base.endsWith(".md")) return "repo";

  const ext = path.extname(candidate);
  if (ext === ".pdf") return "pdf";
  if (AUDIO_EXTS.has(ext)) return "podcast";
  if (IMAGE_EXTS.has(ext)) return "screenshot";
  if (VIDEO_EXTS.has(ext)) return "video";
  if (OFFICE_EXTS.has(ext)) return "office";
  if (MARKDOWN_EXTS.has(ext)) return "markdown";

  if (
    parserLower.includes("podcast") ||
    parserLower.includes("audio") ||
    parserLower.includes("whisper")
  ) {
    return "podcast";
  }
  if (
    parserLower.includes("screenshot") ||
    parserLower.includes("image_ocr") ||
    parserLower.includes("vision_image")
  ) {
    return "screenshot";
  }
  if (parserLower.startsWith("media_worker")) return "video";
  return "markdown";
}

function parseSimpleFrontmatter(markdown = "") {
  const text = String(markdown || "");
  if (!text.startsWith("---\n") && !text.startsWith("---\r\n")) return {};
  const lines = text.split(/\r?\n/);
  let endIdx = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === "---") {
      endIdx = i;
      break;
    }
  }
  if (endIdx === -1) return {};

  const meta = {};
  for (let i = 1; i < endIdx; i++) {
    const line = lines[i];
    const colonIdx = line.indexOf(":");
    if (colonIdx <= 0) continue;
    const key = line.slice(0, colonIdx).trim();
    const rawVal = line.slice(colonIdx + 1).trim();
    if (!key) continue;
    if (rawVal === "true") meta[key] = true;
    else if (rawVal === "false") meta[key] = false;
    else if (rawVal === "null" || rawVal === "~" || rawVal === "") meta[key] = null;
    else if (rawVal.startsWith('"') || rawVal.startsWith("[") || rawVal.startsWith("{")) {
      try {
        meta[key] = JSON.parse(rawVal);
      } catch {
        meta[key] = rawVal.replace(/^["']|["']$/g, "");
      }
    } else if (/^-?\d+$/.test(rawVal)) {
      meta[key] = Number.parseInt(rawVal, 10);
    } else if (/^-?\d+\.\d+$/.test(rawVal)) {
      meta[key] = Number.parseFloat(rawVal);
    } else {
      meta[key] = rawVal.replace(/^['"]|['"]$/g, "");
    }
  }
  return meta;
}

function stripFrontmatterBlock(markdown = "") {
  const text = String(markdown || "");
  if (!text.startsWith("---\n") && !text.startsWith("---\r\n")) return text.trim();
  const endIdx = text.indexOf("\n---", 4);
  if (endIdx === -1) return text.trim();
  const after = text.indexOf("\n", endIdx + 4);
  return (after !== -1 ? text.slice(after + 1) : "").trim();
}

function stripFrontmatterAndComments(markdown = "") {
  let text = stripFrontmatterBlock(markdown);
  text = text.replace(/<!--\s*page:\s*\d+\s*-->/gi, " ");
  text = text.replace(/\r?\n+/g, " ").replace(/\s+/g, " ").trim();
  return text;
}

function extractExcerpt(markdown = "", maxLen = 240) {
  const cleaned = stripFrontmatterAndComments(markdown);
  if (!cleaned) return "";
  if (cleaned.length <= maxLen) return cleaned;
  return cleaned.slice(0, maxLen - 1).trimEnd() + "…";
}

function estimateTokens(text = "") {
  const words = String(text || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return Math.max(1, Math.round(words.length * 1.3));
}

function safeSlugPart(raw = "") {
  const cleaned = String(raw || "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 72);
  return cleaned || "document";
}

function encodeAtlasDocUrl({
  workspaceSlug,
  sourceId = "",
  noteId = "",
  sha256 = "",
  storedFilename = "",
  docType = "markdown",
  pageCount = 0,
  thumbnailFilename = "",
  sourceReel = "",
}) {
  const params = new URLSearchParams();
  if (sourceId) params.set("sourceId", String(sourceId));
  if (noteId) params.set("noteId", String(noteId));
  if (sha256) params.set("sha256", String(sha256));
  if (storedFilename) params.set("stored", String(storedFilename));
  if (docType) params.set("type", String(docType));
  if (thumbnailFilename) params.set("thumb", String(thumbnailFilename));
  if (sourceReel) params.set("sourceReel", String(sourceReel));
  if (typeof pageCount === "number" && Number.isFinite(pageCount) && pageCount > 0) {
    params.set("pages", String(Math.trunc(pageCount)));
  }
  const key = encodeURIComponent(sourceId || noteId || "doc");
  return `atlas://${encodeURIComponent(workspaceSlug)}/${key}?${params.toString()}`;
}

function parseAtlasDocUrl(rawUrl = "") {
  if (typeof rawUrl !== "string" || !rawUrl.startsWith("atlas://")) return {};
  try {
    const parsed = new URL(rawUrl);
    const p = parsed.searchParams;
    const pagesRaw = p.get("pages");
    const pageCount = pagesRaw ? Number.parseInt(pagesRaw, 10) : null;
    return {
      atlasSourceId: p.get("sourceId") || null,
      atlasNoteId: p.get("noteId") || null,
      atlasSha256: p.get("sha256") || null,
      atlasStoredFilename: p.get("stored") || null,
      atlasDocType: p.get("type") || null,
      atlasThumbnailFilename: p.get("thumb") || null,
      atlasSourceReel: p.get("sourceReel") || null,
      atlasPageCount: Number.isFinite(pageCount) ? pageCount : null,
    };
  } catch {
    return {};
  }
}

/**
 * Writes an AnythingLLM-compatible JSON document under `storage/documents/atlas-vault/`
 * using ONLY stock AnythingLLM top-level keys so LanceDB Arrow schema stays 100%
 * identical across stock uploads, Atlas PDFs, Cited Notes, and Silent Reels.
 */
function writeAtlasDocumentJson({
  workspaceSlug,
  title,
  markdown,
  description = "",
  docAuthor = "Atlas ICM",
  docSource = "Atlas ICM Vault",
  chunkSource = null,
  atlasMeta = {},
}) {
  const cleanSlug = validateSlug(workspaceSlug);
  const content = stripFrontmatterBlock(markdown);
  if (!content) {
    throw new Error("Cannot write empty markdown content to an Atlas document.");
  }

  const folderDir = path.resolve(documentsPath, ATLAS_DOC_FOLDER);
  if (!isWithin(documentsPath, folderDir)) {
    throw new Error("Invalid Atlas document storage folder.");
  }
  if (!fs.existsSync(folderDir)) {
    fs.mkdirSync(folderDir, { recursive: true });
  }

  const id = uuidv4();
  const baseStem = sanitizeFileName(
    `${cleanSlug}-${safeSlugPart(title)}-${id.slice(0, 8)}`
  );
  const jsonFilename = `${baseStem}.json`;
  const targetPath = path.resolve(folderDir, jsonFilename);
  if (!isWithin(folderDir, targetPath)) {
    throw new Error("Document path escapes storage directory.");
  }

  const words = content.split(/\s+/).filter(Boolean).length;
  const resolvedTitle = String(title || baseStem).trim();
  const resolvedUrl = encodeAtlasDocUrl({
    workspaceSlug: cleanSlug,
    sourceId: atlasMeta.atlasSourceId || "",
    noteId: atlasMeta.atlasNoteId || "",
    sha256: atlasMeta.atlasSha256 || "",
    storedFilename: atlasMeta.atlasStoredFilename || "",
    docType: atlasMeta.atlasDocType || "markdown",
    pageCount: atlasMeta.atlasPageCount || 0,
    thumbnailFilename: atlasMeta.atlasThumbnailFilename || "",
    sourceReel: atlasMeta.atlasSourceReel || "",
  });
  const resolvedChunkSource =
    chunkSource ||
    atlasMeta.atlasOriginalUrl ||
    `atlas://${cleanSlug}/${atlasMeta.atlasStoredFilename || atlasMeta.atlasSourceId || baseStem}`;

  const docObj = {
    id,
    url: resolvedUrl,
    title: resolvedTitle,
    docAuthor: String(docAuthor || "Atlas ICM"),
    description: String(description || extractExcerpt(content, 180) || resolvedTitle),
    docSource: String(docSource || "Atlas ICM Vault"),
    chunkSource: String(resolvedChunkSource),
    published: new Date().toLocaleString(),
    wordCount: words,
    token_count_estimate: estimateTokens(content),
    pageContent: content,
  };

  fs.writeFileSync(targetPath, JSON.stringify(docObj, null, 2), "utf8");

  return {
    location: `${ATLAS_DOC_FOLDER}/${jsonFilename}`,
    filename: jsonFilename,
    fullPath: targetPath,
    data: docObj,
  };
}

async function embedAtlasDocument(workspace, docLocation, userId = null) {
  const { failedToEmbed = [], errors = [], embedded = [] } =
    await Document.addDocuments(workspace, [docLocation], userId);
  const isEmbedded = embedded.includes(docLocation) && failedToEmbed.length === 0;
  let dbDoc = null;
  if (isEmbedded) {
    dbDoc = await Document.get({
      workspaceId: workspace.id,
      docpath: docLocation,
    });
  }
  return {
    embedded: isEmbedded,
    embedError: errors.length > 0 ? errors.join("; ") : null,
    document: dbDoc,
  };
}

function readJsonIfExists(filePath) {
  try {
    if (!fs.existsSync(filePath) || fs.lstatSync(filePath).isSymbolicLink()) {
      return null;
    }
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function readTextIfExists(filePath) {
  try {
    if (!fs.existsSync(filePath) || fs.lstatSync(filePath).isSymbolicLink()) {
      return null;
    }
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function resolvePosterThumbnailUrl(slug, wsDir, src = {}) {
  const candidates = [];
  if (typeof src.thumbnail_filename === "string" && src.thumbnail_filename.trim()) {
    candidates.push(path.basename(src.thumbnail_filename.trim()));
  }
  if (typeof src.thumbnail_url === "string" && src.thumbnail_url.trim()) {
    candidates.push(path.basename(src.thumbnail_url.trim()));
  }
  const stored = src.stored_filename || src.original_filename || "";
  if (stored) {
    const ext = path.extname(stored).toLowerCase();
    if (VIDEO_EXTS.has(ext)) {
      const stem = path.basename(stored, ext);
      candidates.push(`${stem}-poster.jpg`);
    } else if (IMAGE_EXTS.has(ext)) {
      candidates.push(path.basename(stored));
    }
  }
  if (!wsDir) return null;
  for (const name of candidates) {
    if (!name || name === "_manifest.json") continue;
    try {
      const candidatePath = confineWithin(wsDir, path.join(wsDir, "01-originals", name));
      if (fs.existsSync(candidatePath) && !fs.lstatSync(candidatePath).isSymbolicLink()) {
        return `/api/atlas/originals/${encodeURIComponent(slug)}/${encodeURIComponent(name)}`;
      }
    } catch {
      // ignore invalid paths
    }
  }
  return null;
}

function readRepoCards(wsDir) {
  if (!wsDir) return [];
  const parsedDir = path.join(wsDir, "02-parsed");
  try {
    confineWithin(wsDir, parsedDir);
    if (!fs.existsSync(parsedDir) || !fs.statSync(parsedDir).isDirectory()) return [];
    const entries = fs.readdirSync(parsedDir).sort();
    const repos = [];
    for (const fname of entries) {
      if (!fname.startsWith("repo-") || !fname.endsWith(".md")) continue;
      const fullPath = confineWithin(wsDir, path.join(parsedDir, fname));
      const md = readTextIfExists(fullPath);
      if (!md) continue;
      const fm = parseSimpleFrontmatter(md);
      if (fm.doc_type && fm.doc_type !== "repo") continue;
      const stat = fs.statSync(fullPath);
      repos.push({
        source_id: fm.source_id || path.basename(fname, ".md"),
        filename: fname,
        title: fm.repo_full_name || fm.title || path.basename(fname, ".md").replace(/^repo-/, ""),
        repo_url: fm.repo_url || null,
        repo_owner: fm.repo_owner || null,
        repo_name: fm.repo_name || null,
        source_reel: fm.source_reel || null,
        source_reel_id: fm.source_reel_id || null,
        stars: typeof fm.stars === "number" ? fm.stars : null,
        license: fm.license || null,
        language: fm.language || null,
        topics: Array.isArray(fm.topics) ? fm.topics : [],
        fetch_status: fm.fetch_status || null,
        excerpt: extractExcerpt(md),
        created_at: fm.generated_at || stat.mtime.toISOString(),
      });
    }
    return repos;
  } catch {
    return [];
  }
}

function readWorkspaceVaultState(slug) {
  const cleanSlug = validateSlug(slug);
  const vaultRoot = getVaultRoot();
  const wsDir = path.resolve(vaultRoot, "workspaces", cleanSlug);
  try {
    confineWithin(vaultRoot, wsDir);
  } catch {
    return { originals: [], notes: [], repos: [], wsDir: null };
  }
  if (!fs.existsSync(wsDir)) {
    return { originals: [], notes: [], repos: [], wsDir };
  }

  const origManifestPath = confineWithin(
    wsDir,
    path.join(wsDir, "01-originals", "_manifest.json")
  );
  const notesManifestPath = confineWithin(
    wsDir,
    path.join(wsDir, "03-notes", "_manifest.json")
  );

  const origManifest = readJsonIfExists(origManifestPath);
  const notesManifest = readJsonIfExists(notesManifestPath);

  const originals = Array.isArray(origManifest?.sources)
    ? origManifest.sources
    : [];
  const notes = Array.isArray(notesManifest?.notes) ? notesManifest.notes : [];
  const repos = readRepoCards(wsDir);

  return { originals, notes, repos, wsDir };
}

function readParsedMarkdownFull(wsDir, parsedFilename) {
  if (!wsDir || !parsedFilename) return "";
  try {
    const parsedPath = confineWithin(
      wsDir,
      path.join(wsDir, "02-parsed", path.basename(parsedFilename))
    );
    return readTextIfExists(parsedPath) || "";
  } catch {
    return "";
  }
}

function readParsedMarkdownExcerpt(wsDir, parsedFilename) {
  const md = readParsedMarkdownFull(wsDir, parsedFilename);
  return md ? extractExcerpt(md) : "";
}

function readNoteMarkdownExcerpt(wsDir, noteId) {
  if (!wsDir || !noteId) return "";
  try {
    const notePath = confineWithin(
      wsDir,
      path.join(wsDir, "03-notes", `${path.basename(noteId)}.md`)
    );
    const md = readTextIfExists(notePath);
    return md ? extractExcerpt(md) : "";
  } catch {
    return "";
  }
}

async function getWorkspaceDocumentsMeta(workspace) {
  const slug = validateSlug(workspace.slug);
  const dbDocs = await Document.forWorkspace(workspace.id);
  const { originals, notes, repos, wsDir } = readWorkspaceVaultState(slug);

  // Index AnythingLLM workspace_documents for clean merging
  const dbEntries = dbDocs.map((doc) => {
    const rawMeta = safeJsonParse(doc.metadata, {}) || {};
    const urlMeta = parseAtlasDocUrl(rawMeta.url);
    const meta = { ...urlMeta, ...rawMeta };
    return { doc, meta, matched: false };
  });

  function findMatchingDbEntry({ sourceId, noteId, sha256, storedFilename, originalFilename, title }) {
    for (const entry of dbEntries) {
      if (entry.matched) continue;
      const m = entry.meta;
      if (sourceId && m.atlasSourceId === sourceId) return entry;
      if (noteId && m.atlasNoteId === noteId) return entry;
      if (sha256 && m.atlasSha256 === sha256) return entry;
      if (storedFilename && m.atlasStoredFilename === storedFilename) return entry;
      if (originalFilename && (m.atlasOriginalFilename === originalFilename || m.title === originalFilename)) return entry;
      if (title && m.title === title) return entry;
    }
    return null;
  }

  const results = [];
  // A text is read for every source. With hundreds of them, everything else would wait.
  const turns = inTurns();

  // 1. All ICM originals (PDFs, Office docs, videos, markdown)
  for (const src of originals) {
    await turns.rest();
    const match = findMatchingDbEntry({
      sourceId: src.source_id,
      sha256: src.sha256,
      storedFilename: src.stored_filename,
      originalFilename: src.original_filename,
    });
    if (match) match.matched = true;

    const markdown = readParsedMarkdownFull(wsDir, src.parsed_filename);
    // An original without a reading: the reader failed on it, or is still at work.
    const reading = markdown
      ? checkReading(markdown)
      : { readable: true, label: match ? null : "Not read" };

    const storedFilename = src.stored_filename || src.original_filename;
    const originalUrl = storedFilename
      ? `/api/atlas/originals/${encodeURIComponent(slug)}/${encodeURIComponent(storedFilename)}`
      : null;
    const thumbnailUrl = resolvePosterThumbnailUrl(slug, wsDir, src);
    const docType = classifyDocType({
      filename: storedFilename,
      originalFilename: src.original_filename,
      parserUsed: src.parser_used,
      isNote: false,
    });
    const excerpt =
      readParsedMarkdownExcerpt(wsDir, src.parsed_filename) ||
      realDescription(match?.meta?.description) ||
      "";

    results.push({
      docId: match?.doc?.docId || src.source_id,
      sourceId: src.source_id,
      workspace: slug,
      title: match?.meta?.title || src.original_filename || storedFilename,
      filename: storedFilename,
      originalFilename: src.original_filename || storedFilename,
      originalUrl,
      thumbnailUrl,
      docType,
      parserUsed: src.parser_used || match?.meta?.atlasParserUsed || "unparsed",
      pageCount:
        typeof src.physical_pages === "number"
          ? src.physical_pages
          : typeof match?.meta?.atlasPageCount === "number"
            ? match.meta.atlasPageCount
            : null,
      sha256: src.sha256 || null,
      byteSize: src.byte_size ?? null,
      locators: Array.isArray(src.locators) ? src.locators : [],
      excerpt: reading.readable ? excerpt : "",
      readNotice: reading.label,
      embedded: Boolean(match),
      docpath: match?.doc?.docpath || null,
      createdAt:
        src.created_at ||
        (match?.doc?.createdAt ? new Date(match.doc.createdAt).toISOString() : null),
    });
  }

  // 2. All ICM cited notes (03-notes/)
  for (const note of notes) {
    await turns.rest();
    const match = findMatchingDbEntry({
      noteId: note.note_id,
      sourceId: note.note_id,
      title: note.title,
    });
    if (match) match.matched = true;

    const noteFilename = `${note.note_id}.md`;
    const excerpt =
      readNoteMarkdownExcerpt(wsDir, note.note_id) ||
      realDescription(match?.meta?.description) ||
      "";

    results.push({
      docId: match?.doc?.docId || note.note_id,
      sourceId: note.note_id,
      noteId: note.note_id,
      workspace: slug,
      title: note.title || note.note_id,
      filename: noteFilename,
      originalFilename: noteFilename,
      originalUrl: null,
      thumbnailUrl: null,
      docType: "note",
      parserUsed: "cited-note",
      pageCount: null,
      sha256: null,
      provenance: note.provenance || "ai_draft",
      provenanceLabel: note.provenance_label || "AI Draft",
      citations: Array.isArray(note.citations) ? note.citations : [],
      relativeNotePath: note.relative_note_path || `workspaces/${slug}/03-notes/${noteFilename}`,
      excerpt,
      embedded: Boolean(match),
      docpath: match?.doc?.docpath || null,
      createdAt:
        note.created_at ||
        (match?.doc?.createdAt ? new Date(match.doc.createdAt).toISOString() : null),
    });
  }

  // 2b. Linked GitHub Repo cards (02-parsed/repo-*.md)
  for (const repo of repos) {
    const match = findMatchingDbEntry({
      sourceId: repo.source_id,
      storedFilename: repo.filename,
      originalFilename: repo.filename,
      title: repo.title,
    });
    if (match) match.matched = true;

    results.push({
      docId: match?.doc?.docId || repo.source_id,
      sourceId: repo.source_id,
      workspace: slug,
      title: repo.title,
      filename: repo.filename,
      originalFilename: repo.filename,
      originalUrl: repo.repo_url || null,
      thumbnailUrl: null,
      docType: "repo",
      parserUsed: "github-extractor",
      pageCount: null,
      sha256: null,
      repoUrl: repo.repo_url,
      repoOwner: repo.repo_owner,
      repoName: repo.repo_name,
      sourceReel: repo.source_reel,
      sourceReelId: repo.source_reel_id,
      stars: repo.stars,
      license: repo.license,
      language: repo.language,
      topics: repo.topics,
      excerpt: repo.excerpt || realDescription(match?.meta?.description) || "",
      embedded: Boolean(match),
      docpath: match?.doc?.docpath || null,
      createdAt:
        repo.created_at ||
        (match?.doc?.createdAt ? new Date(match.doc.createdAt).toISOString() : null),
    });
  }

  // 3. Any AnythingLLM workspace_documents not yet matched to an ICM entry
  const addressOf = recordedAddresses();
  for (const entry of dbEntries) {
    if (entry.matched) continue;
    await turns.rest();
    const { doc, meta } = entry;
    const address = pageAddress(meta.chunkSource)?.address ?? null;
    const title = shownTitle(meta.title, address) || doc.filename;
    const originalFilename = meta.atlasOriginalFilename || title;
    const storedFilename = meta.atlasStoredFilename || doc.filename;
    const docType =
      meta.atlasDocType ||
      (isArticle(doc.filename, meta.title, address) && "article") ||
      classifyDocType({
        filename: storedFilename,
        originalFilename,
        parserUsed: meta.atlasParserUsed || "atlas",
        isNote: Boolean(meta.atlasNoteId),
      });
    const thumbnailUrl = meta.atlasThumbnailFilename
      ? `/api/atlas/originals/${encodeURIComponent(slug)}/${encodeURIComponent(meta.atlasThumbnailFilename)}`
      : null;

    results.push({
      docId: doc.docId,
      sourceId: meta.atlasSourceId || doc.docId,
      workspace: slug,
      title,
      filename: storedFilename,
      originalFilename,
      originalUrl: meta.atlasOriginalUrl || null,
      webAddress: address ?? addressOf(meta.id)?.address ?? null,
      // Answers name a source by the title it was saved with.
      storedTitle: meta.title || null,
      thumbnailUrl,
      docType,
      parserUsed: meta.atlasParserUsed || "atlas",
      pageCount: typeof meta.atlasPageCount === "number" ? meta.atlasPageCount : null,
      sha256: meta.atlasSha256 || null,
      sourceReel: meta.atlasSourceReel || null,
      locators: Array.isArray(meta.atlasLocators) ? meta.atlasLocators : [],
      excerpt:
        realDescription(meta.description) ||
        extractExcerpt(plainWords(await savedText(doc))),
      embedded: true,
      docpath: doc.docpath,
      createdAt: doc.createdAt ? new Date(doc.createdAt).toISOString() : null,
    });
  }

  return withTopics(workspace, results);
}

async function embedIngestedSidecarItems(
  items = [],
  { user = null, isMultiUser = false } = {}
) {
  const list = Array.isArray(items) ? items : [];
  const results = [];
  const workspaceCache = new Map();
  const existingDocsCache = new Map();

  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    if (item.status === "error" || item.status === "failed" || item.skipped) {
      continue;
    }

    let slug;
    try {
      slug = validateSlug(item.workspace || item.target_workspace || item.slug);
    } catch {
      continue;
    }

    let workspace = workspaceCache.get(slug);
    if (workspace === undefined) {
      workspace = isMultiUser
        ? await Workspace.getWithUser(user, { slug })
        : await Workspace.get({ slug });
      workspaceCache.set(slug, workspace || null);
    }

    const { originals, wsDir } = readWorkspaceVaultState(slug);
    const vaultOrig =
      (item.source_id &&
        originals.find((orig) => orig.source_id === item.source_id)) ||
      (item.sha256 && originals.find((orig) => orig.sha256 === item.sha256)) ||
      null;

    const storedFilename =
      item.stored_filename ||
      vaultOrig?.stored_filename ||
      item.original_filename ||
      vaultOrig?.original_filename ||
      item.filename ||
      "";
    const originalFilename =
      item.original_filename ||
      vaultOrig?.original_filename ||
      storedFilename ||
      item.source_id ||
      "document";
    const resolvedSha256 = item.sha256 || vaultOrig?.sha256 || "";
    const resolvedParser =
      item.parser_used || vaultOrig?.parser_used || "inbox";
    const resolvedPageCount =
      item.page_count ?? vaultOrig?.physical_pages ?? null;
    const resolvedLocators = Array.isArray(item.locators)
      ? item.locators
      : Array.isArray(vaultOrig?.locators)
        ? vaultOrig.locators
        : [];
    const resolvedParsedFilename =
      item.parsed_filename || vaultOrig?.parsed_filename || null;

    if (!workspace) {
      results.push({
        workspace: slug,
        sourceId: item.source_id || null,
        originalFilename,
        embedded: false,
        embedError: `Workspace "${slug}" not found in Atlas.`,
        noWorkspace: true,
      });
      continue;
    }

    let existingDocs = existingDocsCache.get(workspace.id);
    if (!existingDocs) {
      existingDocs = await Document.forWorkspace(workspace.id);
      existingDocsCache.set(workspace.id, existingDocs);
    }

    let alreadyEmbedded = false;
    for (const doc of existingDocs) {
      const rawMeta = safeJsonParse(doc.metadata, {}) || {};
      const meta = { ...parseAtlasDocUrl(rawMeta.url), ...rawMeta };
      if (
        (resolvedSha256 && meta.atlasSha256 === resolvedSha256) ||
        (item.source_id && meta.atlasSourceId === item.source_id)
      ) {
        alreadyEmbedded = true;
        break;
      }
    }

    if (alreadyEmbedded) {
      results.push({
        workspace: slug,
        sourceId: item.source_id || null,
        originalFilename,
        deduplicated: true,
        embedded: true,
        embedError: null,
      });
      continue;
    }

    let markdownContent = String(item.markdown || "").trim();
    if (!markdownContent && resolvedParsedFilename) {
      markdownContent = readParsedMarkdownFull(
        wsDir,
        resolvedParsedFilename
      ).trim();
    }

    if (!markdownContent) {
      results.push({
        workspace: slug,
        sourceId: item.source_id || null,
        originalFilename,
        embedded: false,
        embedError: "No parsed markdown content available to embed.",
      });
      continue;
    }

    const reading = checkReading(markdownContent);
    if (!reading.readable) {
      results.push({
        workspace: slug,
        sourceId: item.source_id || null,
        originalFilename,
        embedded: false,
        embedError: reading.notice,
        readNotice: reading.notice,
      });
      continue;
    }

    const originalUrl = storedFilename
      ? `/api/atlas/originals/${encodeURIComponent(slug)}/${encodeURIComponent(storedFilename)}`
      : null;
    const routeHint =
      item.route === "audio_podcast"
        ? "podcast"
        : item.route === "screenshot"
          ? "screenshot"
          : "";
    const docType = classifyDocType({
      filename: storedFilename,
      originalFilename,
      parserUsed: resolvedParser,
      isNote: false,
      docTypeHint:
        item.doc_type || item.metadata?.doc_type || routeHint || "",
    });
    const thumbnailFilename =
      item.thumbnail_filename ||
      item.metadata?.thumbnail_filename ||
      vaultOrig?.thumbnail_filename ||
      (docType === "screenshot" ? storedFilename : "");

    const written = writeAtlasDocumentJson({
      workspaceSlug: slug,
      title: originalFilename,
      markdown: markdownContent,
      docAuthor: resolvedParser || "Atlas Inbox",
      docSource: `Atlas Watched Inbox (${originalFilename})`,
      chunkSource: originalUrl || `atlas-inbox://${slug}/${storedFilename || item.source_id}`,
      atlasMeta: {
        atlasSourceId: item.source_id || "",
        atlasWorkspace: slug,
        atlasOriginalFilename: originalFilename,
        atlasStoredFilename: storedFilename,
        atlasOriginalUrl: originalUrl || "",
        atlasThumbnailFilename: thumbnailFilename || "",
        atlasDocType: docType,
        atlasParserUsed: resolvedParser,
        atlasPageCount: resolvedPageCount,
        atlasSha256: resolvedSha256,
        atlasLocators: resolvedLocators,
      },
    });

    const embedRes = await embedAtlasDocument(
      workspace,
      written.location,
      user?.id
    );
    if (embedRes.document) {
      existingDocs.push(embedRes.document);
    }
    if (embedRes.embedded) queueTopics(workspace, item.source_id);

    results.push({
      workspace: slug,
      sourceId: item.source_id || null,
      originalFilename,
      storedFilename,
      docType,
      docLocation: written.location,
      embedded: embedRes.embedded,
      embedError: embedRes.embedError,
      readNotice: reading.notice,
      docId: embedRes.document?.docId || null,
    });
  }

  return results;
}

module.exports = {
  ATLAS_DOC_FOLDER,
  AUDIO_EXTS,
  IMAGE_EXTS,
  VIDEO_EXTS,
  resolveWorkspaceBySlug,
  ensureSidecarWorkspace,
  classifyDocType,
  extractExcerpt,
  encodeAtlasDocUrl,
  parseAtlasDocUrl,
  writeAtlasDocumentJson,
  embedAtlasDocument,
  embedIngestedSidecarItems,
  readParsedMarkdownFull,
  readWorkspaceVaultState,
  stripFrontmatterBlock,
  getWorkspaceDocumentsMeta,
};
