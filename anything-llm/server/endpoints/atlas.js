const { randomUUID } = require("crypto");
const fs = require("fs");
const path = require("path");
const { Readable } = require("stream");
const multer = require("multer");
const { reqBody, multiUserMode, userFromSession, safeJsonParse } = require("../utils/http");
const { validatedRequest } = require("../utils/middleware/validatedRequest");
const {
  flexPermissionValid,
  flexUserRoleValid,
  ROLES,
} = require("../utils/middleware/multiUserProtected");
const { Document } = require("../models/documents");
const { Workspace } = require("../models/workspace");
const {
  getOllamaUrl,
  getBackupDir,
  getAnythingLlmDbPath,
  validateSlug,
  validateSafeFilename,
  validateBackupZipName,
  sidecarFetch,
  sidecarJson,
  readAtlasConfig,
  getMergedAtlasConfig,
  updateAtlasConfigAndSync,
  confineWithin,
} = require("../utils/atlas/config");
const { ensureBridgeKey } = require("../utils/atlas/bridgeKey");
const { atlasPodcastEndpoints } = require("./atlasPodcasts");
const { atlasMeetingEndpoints } = require("./atlas/meetings"); // meetings
const { atlasDigestEndpoints } = require("./atlas/digest"); // digest
const { getAtlasHardware } = require("../utils/atlas/hardware");
const {
  ALLOWED_LOCAL_MODELS,
  getSetupRecommendations,
  startModelInstallJob,
  getInstallJobStatus,
  applyModelProfile,
} = require("../utils/atlas/models");
const {
  resolveWorkspaceBySlug,
  ensureSidecarWorkspace,
  classifyDocType,
  parseAtlasDocUrl,
  writeAtlasDocumentJson,
  embedAtlasDocument,
  embedIngestedSidecarItems,
  readWorkspaceVaultState,
  getWorkspaceDocumentsMeta,
} = require("../utils/atlas/documents");
const { atlasTopicEndpoints } = require("./atlasTopics");
const { atlasFollowEndpoints } = require("./atlas/follow");
const { atlasLinkEndpoints } = require("./atlas/links"); // Map: links
const { queueTopics } = require("../utils/atlas/topics");
const { readSavedText } = require("../utils/atlas/savedText");
const {
  startSearchAgain,
  stopSearchAgain,
  searchAgainStatus,
} = require("../utils/atlas/searchAgain");
const {
  receiveBackup,
  startRestore,
  cancelRestore,
  restoreStatus,
} = require("../utils/atlas/restore");
const { reason } = require("../utils/atlas/restoreSwitch");
const { buildWorkspaceGraph } = require("../utils/atlas/graph");
const { checkReading, readerProblem } = require("../utils/atlas/readableText");
const { READY_SKILLS } = require("../utils/atlas/skills");
const { voiceRules, voiceStatus, speakSentence } = require("../utils/atlas/voice");
const {
  AskedSourceError,
  describeSource,
} = require("../utils/atlas/askedSource");
const {
  GENERAL_SLUG,
  ScopeError,
  assertOneWorkspace,
  isGeneral,
  mapScope,
  modelPlace,
  openWorkspaces,
  otherWorkspacesIn,
} = require("../utils/atlas/generalScope");
const { checkSetup } = require("../utils/atlas/setupCheck");
const { PERMISSIONS, userCan } = require("../utils/permissions");
const { CollectorApi } = require("../utils/collectorApi");
const { beforeSync } = require("../utils/atlas/syncedFolders");
const { purgeDocument } = require("../utils/files/purgeDocument");
const { isPostAddress } = require("../utils/atlas/postAddress");
const {
  FOREIGN_REPORT,
  recordReport,
  holdsForeignReport,
  reportWorkspaces,
} = require("../utils/atlas/reportScope");
const { analystReport } = require("../utils/atlas/analystReport");
const { lockStoredPage } = require("../utils/middleware/ownContentOnly");
const {
  loadImage,
} = require("../utils/agents/aibitat/plugins/create-files/images");
const {
  changeWorkspacePolicy,
  workspacePolicy,
} = require("../utils/atlas/workspacePolicy");
const { webSkillsOff } = require("../utils/atlas/webAccess");
const keysPage = require("../utils/atlas/keysPage");
const { holdsNormalChats, NO_SOURCES_HERE } = require("../utils/atlas/normalChats");
const { checkReport } = require("../utils/atlas/evidence");

const REPORT_CHECK_ERRORS = { NO_REPORT: 404, EMPTY_REPORT: 400, REPORT_TOO_LONG: 413 };
const NO_REPORT_CHECK_HERE =
  "This answer is from a normal chat, which has no sources of its own. Ask in a workspace, or save the answer as a note in one and check the note there.";

/**
 * The saved text of an answer, or null when it was not given in this workspace
 * or, with several users, not to this person.
 */
async function answerOf(chatId, workspace, user) {
  if (!Number.isInteger(chatId)) return null;
  const { WorkspaceChats } = require("../models/workspaceChats");
  const chat = await WorkspaceChats.get({
    id: chatId,
    workspaceId: workspace.id,
    ...(user && { user_id: user.id }),
  });
  return chat ? (safeJsonParse(chat.response, {})?.text ?? "") : null;
}
const { findEndpoints } = require("./atlasFind");

const MAX_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MB cap matching sidecar

const atlasMemoryUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES },
}).single("file");

function optionalMultipartUpload(request, response, next) {
  const ctype = String(request.headers["content-type"] || "").toLowerCase();
  if (!ctype.startsWith("multipart/form-data")) return next();
  atlasMemoryUpload(request, response, (err) => {
    if (err) {
      return response.status(400).json({
        success: false,
        error: `Upload failed: ${err.message}`,
      });
    }
    return next();
  });
}

const ADMIN_ONLY = "Only an administrator can do this.";

/** One user may do everything. With several users, only an administrator may. */
async function isAdministrator(request, response) {
  if (!multiUserMode(response)) return true;
  return (await userFromSession(request, response))?.role === ROLES.admin;
}

/** For what holds or steers every workspace, such as a backup. */
async function administratorOnly(request, response, next) {
  if (await isAdministrator(request, response)) return next();
  return response.status(403).json({ success: false, error: ADMIN_ONLY });
}

/**
 * The workspaces that outside apps may read from now on, or not any more. The page
 * sends its whole list, so one that is gone but does not change is left out.
 * `unknown` names a workspace that would change and does not exist.
 */
async function cloudChanges(patch) {
  const asked = {};
  const entries = (value) =>
    value && typeof value === "object" ? Object.entries(value) : [];
  for (const [slug, allowed] of entries(patch.workspaceCloudMcp))
    if (typeof allowed === "boolean") asked[validateSlug(slug)] = allowed;
  for (const [slug, info] of entries(patch.workspaces))
    if (typeof info?.cloud_mcp_allowed === "boolean")
      asked[validateSlug(slug)] = info.cloud_mcp_allowed;
  if (!Object.keys(asked).length) return { workspaceCloudMcp: {} };

  const known = new Set((await Workspace.where({})).map(({ slug }) => slug));
  const gone = Object.keys(asked).filter((slug) => !known.has(slug));
  if (gone.length) {
    const { workspaceCloudMcp: now } = await getMergedAtlasConfig();
    const unknown = gone.find((slug) => now[slug] !== asked[slug]);
    if (unknown) return { unknown };
    for (const slug of gone) delete asked[slug];
  }
  return { workspaceCloudMcp: asked };
}

/** With several users, a person sees only the names of their own workspaces. */
async function ownWorkspacesOnly(config, request, response) {
  if (await isAdministrator(request, response)) return config;
  const user = await userFromSession(request, response);
  const own = new Set(
    (await Workspace.whereWithUser(user)).map(({ slug }) => slug)
  );
  return {
    ...config,
    workspaceCloudMcp: Object.fromEntries(
      Object.entries(config.workspaceCloudMcp).filter(([slug]) => own.has(slug))
    ),
  };
}

const storageFolder = () => path.dirname(getAnythingLlmDbPath());

/** The names of the other workspaces whose content a note holds. */
async function otherWorkspaceNames({ slug, user, text, sources }) {
  const { WorkspaceChats } = require("../models/workspaceChats");
  const all = await Workspace.where({});
  const general = all.find(isGeneral);
  const rows = general
    ? await WorkspaceChats.where(
        { workspaceId: general.id, user_id: user?.id ?? null },
        500,
        { id: "desc" }
      )
    : [];
  return otherWorkspacesIn({ slug, text, sources, rows }).map(
    (other) => all.find((w) => w.slug === other)?.name ?? other
  );
}

function utcStamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
  );
}

function extractLocatorFromChatSource(src = {}) {
  if (typeof src.locator === "string" && src.locator.trim()) {
    return src.locator.trim();
  }
  if (src.locator && typeof src.locator === "object") {
    return src.locator;
  }
  const text = String(src.text || src.chunk || "");
  const pageComment = text.match(/<!--\s*page:\s*(\d+)\s*-->/i);
  if (pageComment) return `p. ${pageComment[1]}`;
  const visualMatch = text.match(/\[visual\s+([0-9.]+s)\]/i);
  if (visualMatch) return `visual ${visualMatch[1]}`;
  const pageMatch = text.match(/\b(?:page|p\.)\s*(\d+)\b/i);
  if (pageMatch) return `p. ${pageMatch[1]}`;
  return "excerpt";
}

function resolveIcmCitations(rawCitations = [], slug) {
  const list = Array.isArray(rawCitations) ? rawCitations : [];
  if (list.length === 0) return { icmCitations: [], hasExplicitSourceId: false };

  const { originals } = readWorkspaceVaultState(slug);
  const bySourceId = new Map();
  const byFilename = new Map();
  for (const orig of originals) {
    if (orig.source_id) bySourceId.set(orig.source_id, orig);
    if (orig.original_filename) {
      byFilename.set(orig.original_filename.toLowerCase(), orig);
    }
    if (orig.stored_filename) {
      byFilename.set(orig.stored_filename.toLowerCase(), orig);
    }
  }

  let hasExplicitSourceId = false;
  const resolved = [];

  for (const item of list) {
    if (!item || typeof item !== "object") continue;

    // Preserve explicit source_id verbatim so sidecar enforces strict fail-closed scope checks!
    if (typeof item.source_id === "string" && item.source_id.trim()) {
      hasExplicitSourceId = true;
      resolved.push({
        source_id: item.source_id.trim(),
        locator: extractLocatorFromChatSource(item),
        ...(item.source_sha256 ? { source_sha256: item.source_sha256 } : {}),
      });
      continue;
    }

    // Otherwise try mapping an AnythingLLM chat citation object to an ICM original in THIS workspace
    const candidates = [
      item.atlasSourceId,
      item.sourceId,
      item.atlasStoredFilename,
      item.atlasOriginalFilename,
      item.originalFilename,
      item.filename,
      item.title,
    ]
      .filter((v) => typeof v === "string" && v.trim())
      .map((v) => v.trim());

    let matched = null;
    for (const cand of candidates) {
      if (bySourceId.has(cand)) {
        matched = bySourceId.get(cand);
        break;
      }
      const lower = cand.toLowerCase();
      if (byFilename.has(lower)) {
        matched = byFilename.get(lower);
        break;
      }
      const base = path.basename(lower);
      if (byFilename.has(base)) {
        matched = byFilename.get(base);
        break;
      }
    }

    if (matched) {
      resolved.push({
        source_id: matched.source_id,
        locator: extractLocatorFromChatSource(item),
      });
    }
  }

  return { icmCitations: resolved, hasExplicitSourceId };
}

function hasRawTraversal(rawUrl = "") {
  const lower = String(rawUrl || "").toLowerCase();
  return (
    lower.includes("..") ||
    lower.includes("%2e%2e") ||
    lower.includes("%2f") ||
    lower.includes("%5c") ||
    lower.includes("\\") ||
    lower.includes("%00")
  );
}

function atlasEndpoints(app) {
  if (!app) return;
  ensureBridgeKey();
  atlasPodcastEndpoints(app);
  atlasMeetingEndpoints(app); // meetings
  findEndpoints(app);
  atlasDigestEndpoints(app); // digest

  // ---------------------------------------------------------------------------
  // 1. GET & PUT /api/atlas/config
  // ---------------------------------------------------------------------------
  app.get("/atlas/config", [validatedRequest], async (request, response) => {
    try {
      const config = await ownWorkspacesOnly(
        await getMergedAtlasConfig(),
        request,
        response
      );
      return response.status(200).json(config);
    } catch (err) {
      console.error("[Atlas] GET /atlas/config error:", err.message);
      return response.status(500).json({ error: err.message });
    }
  });

  app.put("/atlas/config", [validatedRequest], async (request, response) => {
    try {
      const patch = reqBody(request);
      if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
        return response
          .status(400)
          .json({ error: "Config update body must be a JSON object." });
      }
      // They hold for every workspace and everybody.
      if (!(await isAdministrator(request, response)))
        return response.status(403).json({ success: false, error: ADMIN_ONLY });
      const { unknown, workspaceCloudMcp } = await cloudChanges(patch);
      if (unknown)
        return response.status(404).json({
          success: false,
          error: `There is no workspace "${unknown}", so nothing was changed.`,
        });
      delete patch.workspaces;
      patch.workspaceCloudMcp = workspaceCloudMcp;
      const { config, syncResults } = await updateAtlasConfigAndSync(patch);
      const failed = syncResults.filter(({ synced }) => !synced);
      return response.status(failed.length ? 503 : 200).json({
        ...config,
        syncResults,
        success: !failed.length,
        ...(failed.length && {
          error: failed.some(({ wanted }) => !wanted)
            ? "The local file service did not confirm the change. Atlas saved it, and keeps trying to finish closing."
            : "The local file service did not confirm the change, so nothing was opened. Try again when it is running.",
        }),
      });
    } catch (err) {
      const status =
        err.message.includes("Invalid") || err.message.includes("must be")
          ? 400
          : 500;
      return response.status(status).json({ success: false, error: err.message });
    }
  });

  // ---------------------------------------------------------------------------
  // 2. GET /api/atlas/hardware (Feature #2)
  // ---------------------------------------------------------------------------
  app.get("/atlas/hardware", [validatedRequest], async (_request, response) => {
    try {
      const sample = await getAtlasHardware();
      return response.status(200).json(sample);
    } catch (err) {
      console.error("[Atlas] GET /atlas/hardware error:", err.message);
      return response.status(500).json({ error: err.message });
    }
  });

  // ---------------------------------------------------------------------------
  // 3. POST /api/atlas/workspaces/:slug/save-note (Feature #3)
  // ---------------------------------------------------------------------------
  app.post(
    "/atlas/workspaces/:slug/save-note",
    [validatedRequest],
    async (request, response) => {
      try {
        const { workspace, user, slug } = await resolveWorkspaceBySlug(
          request.params.slug,
          request,
          response
        );
        if (!workspace) {
          return response
            .status(404)
            .json({ success: false, error: `Workspace "${request.params.slug}" not found.` });
        }

        if (holdsNormalChats(workspace)) {
          return response.status(400).json({ success: false, error: NO_SOURCES_HERE });
        }

        const body = reqBody(request);
        const question = typeof body.question === "string" ? body.question.trim() : "";
        const answer = typeof body.answer === "string" ? body.answer.trim() : "";
        const explicitBody = typeof body.body === "string" ? body.body.trim() : "";
        const noteBody =
          explicitBody ||
          (question && answer
            ? `## Question\n\n${question}\n\n## Answer\n\n${answer}`
            : answer || question);

        if (!noteBody) {
          return response.status(400).json({
            success: false,
            error: "Note body (or answer/question) must be non-empty.",
          });
        }

        const foreign = holdsForeignReport(storageFolder(), {
          slug,
          text: [body.title, noteBody].filter(Boolean).join("\n"),
          answer: explicitBody || answer,
        });
        if (foreign) {
          return response.status(400).json({ success: false, error: FOREIGN_REPORT });
        }

        // An answer of the general chat can hold text of other workspaces. It is
        // saved here only when the person has read which ones.
        if (body.accept_other_workspaces !== true) {
          const names = await otherWorkspaceNames({
            slug,
            user,
            text: noteBody,
            sources: body.citations ?? body.sources,
          });
          if (names.length)
            return response.status(409).json({
              success: false,
              other_workspaces: names,
              error: `This text uses sources of ${names.join(", ")}. As a note it can be found and used in ${isGeneral(workspace) ? "every normal chat" : workspace.name}.`,
            });
        }

        const rawTitle =
          (typeof body.title === "string" && body.title.trim()) ||
          (question ? question.slice(0, 80) : `Cited Note (${utcStamp()})`);
        const provenance =
          typeof body.provenance === "string" &&
          ["ai_draft", "user_edited", "user"].includes(body.provenance)
            ? body.provenance
            : "ai_draft";

        await ensureSidecarWorkspace(slug, workspace.name);

        const rawCitations = Array.isArray(body.citations)
          ? body.citations
          : Array.isArray(body.sources)
            ? body.sources
            : [];
        const { icmCitations, hasExplicitSourceId } = resolveIcmCitations(
          rawCitations,
          slug
        );

        let savedNote = null;
        let noteMarkdown = "";
        let icmSidecarSaved = false;

        if (icmCitations.length > 0 || hasExplicitSourceId) {
          const sidecarRes = await sidecarJson("/ingest/note", {
            method: "POST",
            body: {
              workspace: slug,
              title: rawTitle,
              body: noteBody,
              citations: icmCitations,
              provenance,
              ...(body.note_id ? { note_id: body.note_id } : {}),
              editable: true,
            },
            timeoutMs: 120000, // saves wait for each other in the vault
          });
          if (!sidecarRes.ok) {
            return response.status(sidecarRes.status || 502).json({
              success: false,
              error: sidecarRes.error || "Failed to save cited note in ICM vault.",
            });
          }
          savedNote = sidecarRes.data;
          noteMarkdown = savedNote.markdown || noteBody;
          icmSidecarSaved = true;
        } else {
          // Graceful local fallback when saving a chat reply with zero ICM originals mapped
          const fallbackId = `NOTE-${utcStamp()}-${randomUUID().slice(0, 8)}`;
          const citSummary = rawCitations
            .map((c) => `- ${c?.title || c?.filename || "source"} (${extractLocatorFromChatSource(c)})`)
            .join("\n");
          noteMarkdown = [
            "---",
            `note_id: "${fallbackId}"`,
            `workspace: "${slug}"`,
            `title: ${JSON.stringify(rawTitle)}`,
            `provenance: "${provenance}"`,
            "editable: true",
            "---",
            "",
            `# ${rawTitle}`,
            "",
            noteBody,
            ...(citSummary ? ["", "## Citations", citSummary] : []),
            "",
          ].join("\n");
          savedNote = {
            note_id: fallbackId,
            workspace: slug,
            title: rawTitle,
            provenance,
            provenance_label: provenance === "user_edited" ? "User Edited" : provenance === "user" ? "User" : "AI Draft",
            editable: true,
            citations: [],
            relative_note_path: `workspaces/${slug}/03-notes/${fallbackId}.md`,
            markdown: noteMarkdown,
          };
        }

        const written = writeAtlasDocumentJson({
          workspaceSlug: slug,
          title: rawTitle,
          markdown: noteMarkdown,
          docAuthor: savedNote.provenance_label || "AI Draft",
          docSource: `Atlas Cited Note (${savedNote.relative_note_path})`,
          chunkSource: `atlas-note://${slug}/${savedNote.note_id}.md`,
          atlasMeta: {
            atlasSourceId: savedNote.note_id,
            atlasNoteId: savedNote.note_id,
            atlasWorkspace: slug,
            atlasDocType: "note",
            atlasParserUsed: "cited-note",
            atlasProvenance: savedNote.provenance,
            atlasOriginalFilename: `${savedNote.note_id}.md`,
            atlasStoredFilename: `${savedNote.note_id}.md`,
          },
        });

        const embedRes = await embedAtlasDocument(
          workspace,
          written.location,
          user?.id
        );
        if (embedRes.embedded) queueTopics(workspace, savedNote.note_id);

        return response.status(201).json({
          success: true,
          workspace: slug,
          icmSidecarSaved,
          noteId: savedNote.note_id,
          notePath: savedNote.note_path || null,
          relativeNotePath: savedNote.relative_note_path,
          note: savedNote,
          docLocation: written.location,
          document: embedRes.document
            ? {
                docId: embedRes.document.docId,
                filename: embedRes.document.filename,
                docpath: embedRes.document.docpath,
                title: rawTitle,
              }
            : null,
          embedded: embedRes.embedded,
          embedError: embedRes.embedError,
        });
      } catch (err) {
        const status = err.message.includes("Invalid") ? 400 : 500;
        console.error("[Atlas] POST save-note error:", err.message);
        return response.status(status).json({ success: false, error: err.message });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // 4. POST /api/atlas/workspaces/:slug/upload (Feature #5 + Indra/Docling)
  // ---------------------------------------------------------------------------
  app.post(
    "/atlas/workspaces/:slug/upload",
    [validatedRequest, optionalMultipartUpload],
    async (request, response) => {
      try {
        const { workspace, user, slug } = await resolveWorkspaceBySlug(
          request.params.slug,
          request,
          response
        );
        if (!workspace) {
          return response
            .status(404)
            .json({ success: false, error: `Workspace "${request.params.slug}" not found.` });
        }

        const body = reqBody(request);
        await ensureSidecarWorkspace(slug, workspace.name);

        let sidecarPayload = {
          workspace: slug,
          prefer_parser: body.prefer_parser || "auto",
          force_reparse: Boolean(body.force_reparse),
          ollama_url: getOllamaUrl(),
        };

        if (request.file) {
          const decodedName = Buffer.from(
            request.file.originalname,
            "latin1"
          ).toString("utf8");
          sidecarPayload.filename = decodedName;
          sidecarPayload.content_base64 = request.file.buffer.toString("base64");
        } else if (body.content_base64 !== undefined) {
          if (!body.filename) {
            return response.status(400).json({
              success: false,
              error: "filename is required when supplying content_base64.",
            });
          }
          sidecarPayload.filename = body.filename;
          sidecarPayload.content_base64 = body.content_base64;
        } else if (body.content_text !== undefined) {
          if (!body.filename) {
            return response.status(400).json({
              success: false,
              error: "filename is required when supplying content_text.",
            });
          }
          sidecarPayload.filename = body.filename;
          sidecarPayload.content_text = body.content_text;
        } else if (body.file_path) {
          // A path can lead to a file of another workspace.
          if (!(await isAdministrator(request, response)))
            return response.status(403).json({ success: false, error: ADMIN_ONLY });
          sidecarPayload.file_path = body.file_path;
          if (body.filename) sidecarPayload.filename = body.filename;
        } else {
          return response.status(400).json({
            success: false,
            error:
              "Provide multipart file field 'file' or JSON content_base64/content_text/file_path.",
          });
        }

        const ingest = (payload) =>
          sidecarJson("/ingest/file", {
            method: "POST",
            body: payload,
            timeoutMs: 300000, // 5 min cap for multi-page OCR/Docling parsing
          });
        const ingestRes = await ingest(sidecarPayload);
        if (!ingestRes.ok || !ingestRes.data) {
          // A ParserError comes after the original was stored.
          const problem =
            ingestRes.data?.code === "ParserError"
              ? readerProblem(ingestRes.error)
              : null;
          return response.status(ingestRes.status || 502).json({
            success: false,
            error: ingestRes.error || "Sidecar file ingestion failed.",
            readNotice: problem ? `saved, but ${problem}` : null,
          });
        }

        let ingested = ingestRes.data;
        let reading = checkReading(ingested.markdown);
        // The saved result is from a time when the reader was missing or failed: read the file again.
        let readAgain = false;
        if (
          ingested.deduplicated &&
          reading.readerProblem &&
          !sidecarPayload.force_reparse
        ) {
          const again = await ingest({ ...sidecarPayload, force_reparse: true });
          if (again.ok && again.data) {
            ingested = again.data;
            reading = checkReading(ingested.markdown);
            readAgain = !reading.readerProblem;
          }
        }
        const storedFilename = ingested.stored_filename || ingested.original_filename;
        const originalUrl = `/api/atlas/originals/${encodeURIComponent(slug)}/${encodeURIComponent(storedFilename)}`;
        const docType = classifyDocType({
          filename: storedFilename,
          originalFilename: ingested.original_filename,
          parserUsed: ingested.parser_used,
          isNote: false,
          docTypeHint: ingested.doc_type || ingested.metadata?.doc_type || "",
        });
        const thumbnailFilename =
          ingested.thumbnail_filename ||
          ingested.metadata?.thumbnail_filename ||
          (docType === "screenshot" ? storedFilename : null);
        const thumbnailUrl = thumbnailFilename
          ? `/api/atlas/originals/${encodeURIComponent(slug)}/${encodeURIComponent(thumbnailFilename)}`
          : null;

        // B11 deduplication check in AnythingLLM workspace_documents
        const existingDocs = await Document.forWorkspace(workspace.id);
        let alreadyEmbeddedDoc = null;
        for (const doc of existingDocs) {
          const rawMeta = safeJsonParse(doc.metadata, {}) || {};
          const meta = { ...parseAtlasDocUrl(rawMeta.url), ...rawMeta };
          if (
            (ingested.sha256 && meta.atlasSha256 === ingested.sha256) ||
            (ingested.source_id && meta.atlasSourceId === ingested.source_id)
          ) {
            alreadyEmbeddedDoc = doc;
            break;
          }
        }

        // The index must not keep a blank file, or the text of an earlier failed reading.
        if (alreadyEmbeddedDoc && (!reading.readable || readAgain)) {
          await Document.removeDocuments(
            workspace,
            [alreadyEmbeddedDoc.docpath],
            user?.id
          );
          alreadyEmbeddedDoc = null;
        }

        if (alreadyEmbeddedDoc && !body.force_reparse) {
          return response.status(200).json({
            success: true,
            workspace: slug,
            deduplicated: true,
            sourceId: ingested.source_id,
            sha256: ingested.sha256,
            originalFilename: ingested.original_filename,
            storedFilename,
            originalUrl,
            thumbnailUrl,
            docType,
            parserUsed: ingested.parser_used,
            fallbackUsed: Boolean(ingested.fallback_used),
            pageCount: ingested.page_count ?? null,
            locators: ingested.locators || [],
            embedded: true,
            embedError: null,
            readNotice: reading.notice,
            document: {
              docId: alreadyEmbeddedDoc.docId,
              filename: alreadyEmbeddedDoc.filename,
              docpath: alreadyEmbeddedDoc.docpath,
              title: ingested.original_filename,
            },
          });
        }

        const markdownContent = String(ingested.markdown || "").trim();
        let embedRes = {
          embedded: false,
          embedError: reading.readable ? null : reading.notice,
          document: null,
        };
        let written = null;

        if (markdownContent && reading.readable) {
          written = writeAtlasDocumentJson({
            workspaceSlug: slug,
            title: ingested.original_filename || storedFilename,
            markdown: markdownContent,
            docAuthor: ingested.parser_used || "Atlas ICM",
            docSource: `Atlas ICM Original (${ingested.original_filename})`,
            chunkSource: originalUrl,
            atlasMeta: {
              atlasSourceId: ingested.source_id,
              atlasWorkspace: slug,
              atlasOriginalFilename: ingested.original_filename,
              atlasStoredFilename: storedFilename,
              atlasOriginalUrl: originalUrl,
              atlasThumbnailFilename: thumbnailFilename || "",
              atlasDocType: docType,
              atlasParserUsed: ingested.parser_used,
              atlasPageCount: ingested.page_count ?? null,
              atlasSha256: ingested.sha256,
              atlasLocators: Array.isArray(ingested.locators)
                ? ingested.locators
                : [],
            },
          });
          embedRes = await embedAtlasDocument(
            workspace,
            written.location,
            user?.id
          );
          if (embedRes.embedded) queueTopics(workspace, ingested.source_id);
        }

        return response.status(200).json({
          success: true,
          workspace: slug,
          deduplicated: Boolean(ingested.deduplicated),
          sourceId: ingested.source_id,
          sha256: ingested.sha256,
          byteSize: ingested.byte_size,
          originalFilename: ingested.original_filename,
          storedFilename,
          originalUrl,
          thumbnailUrl,
          docType,
          parserUsed: ingested.parser_used,
          fallbackUsed: Boolean(ingested.fallback_used),
          pageCount: ingested.page_count ?? null,
          locators: ingested.locators || [],
          docLocation: written?.location || null,
          embedded: embedRes.embedded,
          embedError: embedRes.embedError,
          readNotice: reading.notice,
          document: embedRes.document
            ? {
                docId: embedRes.document.docId,
                filename: embedRes.document.filename,
                docpath: embedRes.document.docpath,
                title: ingested.original_filename || storedFilename,
              }
            : null,
        });
      } catch (err) {
        const status = err.message.includes("Invalid") ? 400 : 500;
        console.error("[Atlas] POST upload error:", err.message);
        return response.status(status).json({ success: false, error: err.message });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // 5. GET & HEAD /api/atlas/originals/:slug/:filename (Feature #5 Range 206)
  // ---------------------------------------------------------------------------
  async function handleOriginalStream(request, response) {
    try {
      if (hasRawTraversal(request.originalUrl)) {
        return response
          .status(400)
          .json({ error: "Path traversal rejected." });
      }
      const slug = validateSlug(request.params.slug);
      const filename = validateSafeFilename(request.params.filename, {
        allowManifest: false,
      });

      // Another person's workspace answers like a missing file.
      const { workspace } = await resolveWorkspaceBySlug(slug, request, response);
      if (!workspace) {
        return response
          .status(404)
          .json({ error: "original file not found", code: "ICMVaultError", status: 404 });
      }

      const forwardHeaders = {};
      if (request.headers.range) {
        forwardHeaders.Range = request.headers.range;
      }

      const upstream = await sidecarFetch(
        `/originals/${encodeURIComponent(slug)}/${encodeURIComponent(filename)}`,
        {
          method: request.method === "HEAD" ? "HEAD" : "GET",
          headers: forwardHeaders,
          timeoutMs: 60000,
        }
      );

      response.status(upstream.status);
      const passthroughHeaders = [
        "content-type",
        "content-length",
        "content-range",
        "accept-ranges",
        "content-disposition",
      ];
      for (const hdr of passthroughHeaders) {
        const val = upstream.headers.get(hdr);
        if (val !== null) response.setHeader(hdr, val);
      }
      lockStoredPage(response, upstream.headers.get("content-type"));
      response.setHeader("X-Content-Type-Options", "nosniff");
      response.setHeader("Cache-Control", "no-store");

      if (request.method === "HEAD" || !upstream.body) {
        return response.end();
      }

      const nodeStream = Readable.fromWeb(upstream.body);
      nodeStream.on("error", () => {
        if (!response.headersSent) response.status(502);
        response.end();
      });
      nodeStream.pipe(response);
    } catch (err) {
      const isBadInput =
        err.message.includes("Invalid") ||
        err.message.includes("Unsafe") ||
        err.message.includes("manifest") ||
        err.message.includes("non-empty");
      return response
        .status(isBadInput ? 400 : 502)
        .json({ error: err.message });
    }
  }

  app.get(
    "/atlas/originals/:slug/:filename",
    [validatedRequest],
    handleOriginalStream
  );
  app.head(
    "/atlas/originals/:slug/:filename",
    [validatedRequest],
    handleOriginalStream
  );

  // Catch multi-segment traversal attempts on /atlas/originals/:slug/*
  app.get("/atlas/originals/*", [validatedRequest], (_request, response) => {
    return response
      .status(400)
      .json({ error: "Invalid original path; nested paths are not permitted." });
  });

  // The whole saved text of a source without an original file, such as an article.
  app.get(
    "/atlas/workspaces/:slug/saved-text/:filename",
    [validatedRequest],
    async (request, response) => {
      try {
        const { slug, filename } = request.params;
        const { workspace } = await resolveWorkspaceBySlug(slug, request, response);
        const source =
          workspace &&
          (await readSavedText(workspace, filename, request.query?.docId));
        if (!source)
          return response
            .status(404)
            .json({ error: "This text was not found in this workspace." });
        return response.status(200).json(source);
      } catch (err) {
        const status = err.message.includes("Invalid") ? 400 : 500;
        console.error("[Atlas] GET saved-text error:", err.message);
        return response.status(status).json({ error: err.message });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // 5b. What the person allowed in one workspace, such as using the web
  // ---------------------------------------------------------------------------
  const policyRoute = (work) => async (request, response) => {
    try {
      const { workspace } = await resolveWorkspaceBySlug(
        request.params.slug,
        request,
        response
      );
      if (!workspace)
        return response.status(404).json({
          success: false,
          error: `Workspace "${request.params.slug}" not found.`,
        });
      return response.status(200).json({
        success: true,
        policy: work(workspace, request),
        skillsOff: await webSkillsOff(),
      });
    } catch (err) {
      console.error("[Atlas] workspace policy error:", err.message);
      return response
        .status(err.message.includes("Invalid") ? 400 : 500)
        .json({ success: false, error: err.message });
    }
  };
  app.get(
    "/atlas/workspaces/:slug/policy",
    [validatedRequest],
    policyRoute((workspace) => workspacePolicy(workspace))
  );
  app.put(
    "/atlas/workspaces/:slug/policy",
    [validatedRequest, flexPermissionValid(PERMISSIONS.aiProvidersManage)],
    policyRoute((workspace, request) =>
      changeWorkspacePolicy(workspace, reqBody(request))
    )
  );

  // ---------------------------------------------------------------------------
  // 5d. Keys and logins. A key goes in and never comes out.
  // ---------------------------------------------------------------------------
  const keysRoute = (work) => async (request, response) => {
    try {
      response.status(200).json(await work(request));
    } catch (error) {
      // Only sentences written for the person go out or into the log, so no key can be in them.
      if (!error.status) console.error("[Atlas] A change to the keys failed.");
      response.status(error.status || 500).json({
        error: error.status ? error.message : "Atlas could not change this.",
      });
    }
  };
  const mayManageKeys = [
    validatedRequest,
    flexPermissionValid(PERMISSIONS.aiProvidersManage),
  ];
  app.get("/atlas/keys", mayManageKeys, keysRoute(() => keysPage.keysStatus()));
  app.post(
    "/atlas/keys/lock",
    mayManageKeys,
    keysRoute(() => keysPage.lockReadable())
  );
  app.post(
    "/atlas/keys/start-again",
    mayManageKeys,
    keysRoute(() => keysPage.startAgain())
  );
  app.put(
    "/atlas/keys/:service",
    mayManageKeys,
    keysRoute((request) =>
      keysPage.saveKey(request.params.service, reqBody(request)?.key)
    )
  );
  app.delete(
    "/atlas/keys/:service",
    mayManageKeys,
    keysRoute((request) => keysPage.removeKey(request.params.service))
  );
  app.put(
    "/atlas/key-uses/:use",
    mayManageKeys,
    keysRoute((request) =>
      keysPage.setUse(request.params.use, reqBody(request)?.on)
    )
  );

  // ---------------------------------------------------------------------------
  // 5c. One picture from a website, after the person clicked on it. Only
  // from public addresses, and only what really is a picture.
  // ---------------------------------------------------------------------------
  app.post(
    "/atlas/web-picture",
    [validatedRequest],
    async (request, response) => {
      try {
        const address = String(reqBody(request)?.address ?? "");
        if (!/^https?:\/\//i.test(address))
          return response
            .status(400)
            .json({ error: "This is not the address of a web picture." });
        const { buffer, type } = await loadImage(address, {
          formats: ["png", "jpg", "gif", "bmp", "webp"],
        });
        return response
          .status(200)
          .setHeader("X-Content-Type-Options", "nosniff")
          .setHeader("Cache-Control", "no-store")
          .type(type)
          .send(buffer);
      } catch (err) {
        return response
          .status(502)
          .json({ error: `The picture could not be loaded: ${err.message}.` });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // 6. GET /api/atlas/workspaces/:slug/documents-meta (Features #5, #10)
  // ---------------------------------------------------------------------------
  app.get(
    "/atlas/workspaces/:slug/documents-meta",
    [validatedRequest],
    async (request, response) => {
      try {
        const { workspace, slug } = await resolveWorkspaceBySlug(
          request.params.slug,
          request,
          response
        );
        if (!workspace) {
          return response
            .status(404)
            .json({ error: `Workspace "${request.params.slug}" not found.` });
        }

        const documents = await getWorkspaceDocumentsMeta(workspace);
        return response.status(200).json({
          workspace: slug,
          scope_isolated: true,
          count: documents.length,
          documents,
        });
      } catch (err) {
        const status = err.message.includes("Invalid") ? 400 : 500;
        console.error("[Atlas] GET documents-meta error:", err.message);
        return response.status(status).json({ error: err.message });
      }
    }
  );

  // The scope of the general chat: what it may search, and where its model runs.
  app.get("/atlas/general-scope", [validatedRequest], async (request, response) => {
    try {
      const { workspace, user } = await resolveWorkspaceBySlug(
        GENERAL_SLUG,
        request,
        response
      );
      const workspaces = await openWorkspaces(
        multiUserMode(response) ? user : null
      );
      return response.status(200).json({
        workspaces: workspaces.map(({ slug, name }) => ({ slug, name })),
        model: await modelPlace(workspace),
      });
    } catch (err) {
      console.error("[Atlas] GET general-scope error:", err.message);
      return response
        .status(500)
        .json({ error: "Atlas could not read your workspaces." });
    }
  });

  // Does Atlas run with the model and the embedder it was set up with?
  app.get("/atlas/setup-check", [validatedRequest], async (_request, response) => {
    try {
      return response.status(200).json({ problems: await checkSetup() });
    } catch (err) {
      console.error("[Atlas] GET setup-check error:", err.message);
      return response.status(500).json({ error: "The setup could not be checked." });
    }
  });

  // "Ask about this": is the source here, and can the model read all of it?
  app.post(
    "/atlas/workspaces/:slug/ask-source",
    [validatedRequest],
    async (request, response) => {
      try {
        const { workspace, slug } = await resolveWorkspaceBySlug(
          request.params.slug,
          request,
          response
        );
        if (!workspace)
          return response.status(404).json({ error: "Workspace not found." });
        const { docId, filename } = reqBody(request);
        return response
          .status(200)
          .json(await describeSource(workspace, { workspace: slug, docId, filename }));
      } catch (err) {
        if (err instanceof AskedSourceError)
          return response.status(404).json({ error: err.message });
        console.error("[Atlas] POST ask-source error:", err.message);
        return response
          .status(500)
          .json({ error: "Atlas could not check this source. Try again." });
      }
    }
  );

  // Are the quotations of a report in its sources? Compares text on this
  // computer and stores nothing. The report is a document of this workspace, an
  // answer that was given in it, or a text that comes with the request. When the
  // person stops or leaves, the work ends too.
  app.post(
    "/atlas/workspaces/:slug/check-report",
    [validatedRequest],
    async (request, response) => {
      const stop = new AbortController();
      response.on("close", () => stop.abort());
      try {
        const { workspace, user } = await resolveWorkspaceBySlug(
          request.params.slug,
          request,
          response
        );
        if (!workspace)
          return response.status(404).json({ error: "Workspace not found." });
        if (holdsNormalChats(workspace))
          return response.status(400).json({ error: NO_REPORT_CHECK_HERE });
        const { docId, chatId, text } = reqBody(request);
        const report =
          chatId === undefined
            ? text
            : await answerOf(chatId, workspace, multiUserMode(response) && user);
        if (report === null)
          return response
            .status(404)
            .json({ error: "This answer is not in this workspace." });
        const result = await checkReport({
          ...(docId === undefined ? { report } : { docId }),
          workspaceId: workspace.id,
          signal: stop.signal,
        });
        return response.status(200).json(result);
      } catch (err) {
        if (stop.signal.aborted) return undefined;
        const status = REPORT_CHECK_ERRORS[err.code];
        if (status) return response.status(status).json({ error: err.message });
        console.error("[Atlas] POST check-report error:", err.message);
        return response
          .status(500)
          .json({ error: "Atlas could not check this report. Try again." });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // GET /api/atlas/search-again, POST start and stop. It covers every workspace,
  // so with several users only an administrator may use it.
  // ---------------------------------------------------------------------------
  const adminOnly = [validatedRequest, flexUserRoleValid([ROLES.admin])];
  app.get("/atlas/search-again", adminOnly, (_request, response) =>
    response.status(200).json(searchAgainStatus())
  );
  app.post("/atlas/search-again/start", adminOnly, (_request, response) =>
    response.status(200).json(startSearchAgain())
  );
  app.post("/atlas/search-again/stop", adminOnly, (_request, response) =>
    response.status(200).json(stopSearchAgain())
  );

  // POST /api/atlas/workspaces/:slug/add-post: one post from X becomes one source.
  app.post(
    "/atlas/workspaces/:slug/add-post",
    [validatedRequest, flexPermissionValid(PERMISSIONS.documentsManage)],
    async (request, response) => {
      const refuse = (status, error) =>
        response.status(status).json({ success: false, error });
      try {
        const { workspace, user } = await resolveWorkspaceBySlug(
          request.params.slug,
          request,
          response
        );
        if (!workspace) return refuse(404, "This workspace was not found.");
        const { url } = reqBody(request);
        if (!isPostAddress(url))
          return refuse(
            422,
            "This is not a link to a post on X. For other pages, choose Website or other service."
          );

        const collector = new CollectorApi();
        if (!(await collector.online()))
          return refuse(503, "The part of Atlas that reads links is not running.");
        const { success, reason, documents } = await collector.processLink(url);
        if (!success) return refuse(422, reason);

        const [{ location, title }] = documents;
        const { embedded } = await embedAtlasDocument(workspace, location, user?.id);
        if (!embedded) {
          await purgeDocument(location);
          return refuse(500, "Atlas could not make this post searchable. Nothing was saved.");
        }
        return response.status(200).json({ success: true, title });
      } catch (error) {
        console.error("[Atlas] POST add-post error:", error.message);
        return refuse(500, "This post could not be added. Try again.");
      }
    }
  );

  atlasTopicEndpoints(app);
  atlasFollowEndpoints(app);
  atlasLinkEndpoints(app); // Map: links

  // ---------------------------------------------------------------------------
  // GET /api/atlas/restore, POST check, start and cancel. A backup holds the data of
  // every user, so with several users only an administrator may use it.
  // The body of check is the backup file itself.
  // ---------------------------------------------------------------------------
  app.get("/atlas/restore", adminOnly, (_request, response) =>
    response.status(200).json(restoreStatus())
  );
  app.post("/atlas/restore/check", adminOnly, async (request, response) =>
    response.status(200).json(await receiveBackup(request))
  );
  app.post("/atlas/restore/start", adminOnly, (request, response) =>
    response.status(200).json(startRestore(request.body?.withoutMissing))
  );
  app.post("/atlas/restore/cancel", adminOnly, (_request, response) =>
    response.status(200).json(cancelRestore())
  );

  // ---------------------------------------------------------------------------
  // 7. POST /api/atlas/backup/export, GET download/:name, POST restore (Feature #6)
  // ---------------------------------------------------------------------------
  app.post(
    "/atlas/backup/export",
    [validatedRequest, administratorOnly],
    async (request, response) => {
      try {
        const body = reqBody(request);
        const backupDir = getBackupDir();
        fs.mkdirSync(backupDir, { recursive: true });

        const backupName = body.backupName
          ? validateBackupZipName(body.backupName)
          : `atlas-backup-${utcStamp()}.zip`;
        const outputZip = confineWithin(backupDir, path.join(backupDir, backupName));
        const dbPath = getAnythingLlmDbPath();

        const res = await sidecarJson("/backup/export", {
          method: "POST",
          body: {
            output_zip: outputZip,
            anythingllm_db_path: fs.existsSync(dbPath) ? dbPath : null,
          },
          timeoutMs: 120000,
        });
        if (!res.ok || !res.data) {
          return response.status(res.status || 502).json({
            success: false,
            error: res.error || "Backup export failed.",
          });
        }

        const actualName = path.basename(res.data.backup_zip || outputZip);
        return response.status(200).json({
          success: true,
          backupName: actualName,
          downloadUrl: `/api/atlas/backup/download/${encodeURIComponent(actualName)}`,
          ...res.data,
        });
      } catch (err) {
        const status =
          err.message.includes("Invalid") || err.message.includes("escapes")
            ? 400
            : 500;
        console.error("[Atlas] POST backup/export error:", reason(err));
        return response.status(status).json({ success: false, error: err.message });
      }
    }
  );

  app.get(
    "/atlas/backup/download/:name",
    [validatedRequest, administratorOnly],
    async (request, response) => {
      try {
        if (hasRawTraversal(request.originalUrl)) {
          return response.status(400).json({ error: "Path traversal rejected." });
        }
        const safeName = validateBackupZipName(request.params.name);
        const backupDir = getBackupDir();
        const filePath = confineWithin(backupDir, path.join(backupDir, safeName));
        if (!fs.existsSync(filePath) || fs.lstatSync(filePath).isSymbolicLink()) {
          return response.status(404).json({ error: "Backup archive not found." });
        }
        const stat = fs.statSync(filePath);
        response.setHeader("Content-Type", "application/zip");
        response.setHeader("Content-Length", String(stat.size));
        response.setHeader(
          "Content-Disposition",
          `attachment; filename="${safeName}"`
        );
        response.setHeader("X-Content-Type-Options", "nosniff");
        response.setHeader("Cache-Control", "no-store");
        fs.createReadStream(filePath).pipe(response);
      } catch (err) {
        return response.status(400).json({ error: err.message });
      }
    }
  );

  app.post(
    "/atlas/backup/restore",
    [validatedRequest, administratorOnly],
    async (request, response) => {
      try {
        const body = reqBody(request);
        const backupDir = getBackupDir();
        let backupZipPath = null;

        if (body.backupName) {
          const safeName = validateBackupZipName(body.backupName);
          backupZipPath = confineWithin(backupDir, path.join(backupDir, safeName));
        } else if (typeof body.backup_zip === "string" && body.backup_zip.trim()) {
          backupZipPath = path.resolve(body.backup_zip.trim());
        } else {
          return response.status(400).json({
            success: false,
            error: "Provide backupName or backup_zip to restore.",
          });
        }

        const restoreDir =
          typeof body.restore_dir === "string" && body.restore_dir.trim()
            ? path.resolve(body.restore_dir.trim())
            : path.join(backupDir, `restored-${utcStamp()}`);

        const payload = {
          backup_zip: backupZipPath,
          restore_dir: restoreDir,
          ...(body.restore_anythingllm_db_to
            ? {
                restore_anythingllm_db_to: path.resolve(
                  String(body.restore_anythingllm_db_to)
                ),
              }
            : {}),
        };

        const res = await sidecarJson("/backup/restore", {
          method: "POST",
          body: payload,
          timeoutMs: 120000,
        });
        if (!res.ok || !res.data) {
          return response.status(res.status || 400).json({
            success: false,
            error: res.error || "Backup restore failed.",
          });
        }

        return response.status(200).json({
          success: true,
          ...res.data,
        });
      } catch (err) {
        const status =
          err.message.includes("Invalid") || err.message.includes("escapes")
            ? 400
            : 500;
        console.error("[Atlas] POST backup/restore error:", reason(err));
        return response.status(status).json({ success: false, error: err.message });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // 8. GET /api/atlas/workspaces/:slug/graph (Feature #11 3D Mindmap)
  // ---------------------------------------------------------------------------
  app.get(
    "/atlas/workspaces/:slug/graph",
    [validatedRequest],
    async (request, response) => {
      try {
        const { workspace, user } = await resolveWorkspaceBySlug(
          request.params.slug,
          request,
          response
        );
        if (!workspace) {
          return response
            .status(404)
            .json({ error: `Workspace "${request.params.slug}" not found.` });
        }

        const graph = await buildWorkspaceGraph({
          workspace,
          threshold: request.query.threshold,
          scope: mapScope(workspace, request.query.scope),
          user,
          isMultiUser: multiUserMode(response),
        });

        return response.status(200).json(graph);
      } catch (err) {
        if (err instanceof ScopeError)
          return response.status(403).json({ error: err.message });
        const status = err.message.includes("Invalid") ? 400 : 500;
        console.error("[Atlas] GET graph error:", err.message);
        return response.status(status).json({ error: err.message });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // 9. POST /api/atlas/workspaces/:slug/ingest-reel (Feature #9 Silent Reels)
  // ---------------------------------------------------------------------------
  app.post(
    "/atlas/workspaces/:slug/ingest-reel",
    [validatedRequest, optionalMultipartUpload],
    async (request, response) => {
      try {
        const { workspace, user, slug } = await resolveWorkspaceBySlug(
          request.params.slug,
          request,
          response
        );
        if (!workspace) {
          return response
            .status(404)
            .json({ success: false, error: `Workspace "${request.params.slug}" not found.` });
        }

        const body = reqBody(request);
        await ensureSidecarWorkspace(slug, workspace.name);

        let reelRes;
        if (request.file) {
          const decodedName = Buffer.from(
            request.file.originalname,
            "latin1"
          ).toString("utf8");
          reelRes = await sidecarJson("/ingest/file", {
            method: "POST",
            body: {
              workspace: slug,
              filename: decodedName,
              content_base64: request.file.buffer.toString("base64"),
              scene_threshold: Number(body.scene_threshold ?? 0.3),
              max_frames: Number(body.max_frames ?? 12),
              ollama_url: body.ollama_url || getOllamaUrl(),
              vision_model: body.vision_model || "qwen3-vl:4b",
              summary_model: body.summary_model || "qwen3:4b-instruct",
              stt_model: body.stt_model || "tiny",
              enable_stt: body.enable_stt !== undefined ? Boolean(body.enable_stt) : true,
              enrich_github: body.enrich_github !== undefined ? Boolean(body.enrich_github) : true,
              create_repo_cards: body.create_repo_cards !== undefined ? Boolean(body.create_repo_cards) : true,
              keep_alive: body.keep_alive || "2m",
              force_reparse: Boolean(body.force_reparse),
              ...(body.caption ? { caption: body.caption } : {}),
            },
            timeoutMs: 300000,
          });
        } else {
          if (!body.url && !body.file_path) {
            return response.status(400).json({
              success: false,
              error: "Provide url, file_path, or multipart video file.",
            });
          }
          if (body.file_path && !(await isAdministrator(request, response)))
            return response.status(403).json({ success: false, error: ADMIN_ONLY });
          reelRes = await sidecarJson("/media/process-reel", {
            method: "POST",
            body: {
              workspace: slug,
              ...(body.url ? { url: body.url } : {}),
              ...(body.file_path ? { file_path: body.file_path } : {}),
              allow_network: Boolean(body.allow_network),
              scene_threshold: Number(body.scene_threshold ?? 0.3),
              min_scene_frames: Number(body.min_scene_frames ?? 2),
              interval_s: Number(body.interval_s ?? 2.0),
              max_frames: Number(body.max_frames ?? 12),
              ollama_url: body.ollama_url || getOllamaUrl(),
              vision_model: body.vision_model || "qwen3-vl:4b",
              summary_model: body.summary_model || "qwen3:4b-instruct",
              stt_model: body.stt_model || "tiny",
              enable_stt: body.enable_stt !== undefined ? Boolean(body.enable_stt) : true,
              enrich_github: body.enrich_github !== undefined ? Boolean(body.enrich_github) : true,
              create_repo_cards: body.create_repo_cards !== undefined ? Boolean(body.create_repo_cards) : true,
              keep_alive: body.keep_alive || "2m",
              ...(body.caption ? { caption: body.caption } : {}),
              ...(body.supplied_transcript
                ? { supplied_transcript: body.supplied_transcript }
                : {}),
            },
            timeoutMs: 300000,
          });
        }

        if (!reelRes.ok || !reelRes.data) {
          return response.status(reelRes.status || 502).json({
            success: false,
            error: reelRes.error || "Reel processing failed.",
          });
        }

        const data = reelRes.data;
        const sourceId = data.source_id;
        const storedFilename =
          data.stored_filename ||
          data.metadata?.stored_filename ||
          (typeof data.original_url === "string" && data.original_url.includes("/")
            ? path.basename(data.original_url)
            : `${sourceId}.mp4`);
        const originalFilename =
          data.original_filename ||
          data.metadata?.original_filename ||
          storedFilename;
        const originalUrl = `/api/atlas/originals/${encodeURIComponent(slug)}/${encodeURIComponent(storedFilename)}`;
        const thumbnailFilename =
          data.thumbnail_filename || data.metadata?.thumbnail_filename || null;
        const thumbnailUrl = thumbnailFilename
          ? `/api/atlas/originals/${encodeURIComponent(slug)}/${encodeURIComponent(thumbnailFilename)}`
          : null;
        const markdownContent = String(data.markdown || "").trim();

        // Remove stale embedded version of this same reel if force_reparse / re-ingesting
        const existingDocs = await Document.forWorkspace(workspace.id);
        const existingToReplace = [];
        const embeddedRepoIds = new Set();
        for (const doc of existingDocs) {
          const rawMeta = safeJsonParse(doc.metadata, {}) || {};
          const meta = { ...parseAtlasDocUrl(rawMeta.url), ...rawMeta };
          if (meta.atlasDocType === "repo" && meta.atlasSourceId) {
            embeddedRepoIds.add(meta.atlasSourceId);
          }
          if (
            (sourceId && meta.atlasSourceId === sourceId) ||
            (data.sha256 && meta.atlasSha256 === data.sha256)
          ) {
            existingToReplace.push(doc);
          }
        }
        if (existingToReplace.length > 0 && markdownContent) {
          await Document.removeDocuments(
            workspace,
            existingToReplace.map((d) => d.docpath),
            user?.id
          ).catch(() => {});
        }

        let written = null;
        let embedRes = { embedded: false, embedError: null, document: null };
        if (markdownContent) {
          written = writeAtlasDocumentJson({
            workspaceSlug: slug,
            title: originalFilename,
            markdown: markdownContent,
            docAuthor: "Atlas Reel Worker",
            docSource: `Atlas Reel (${originalFilename})`,
            chunkSource: originalUrl,
            atlasMeta: {
              atlasSourceId: sourceId,
              atlasWorkspace: slug,
              atlasOriginalFilename: originalFilename,
              atlasStoredFilename: storedFilename,
              atlasOriginalUrl: originalUrl,
              atlasThumbnailFilename: thumbnailFilename || "",
              atlasDocType: "video",
              atlasParserUsed:
                data.parser_used ||
                `media_worker:${data.extraction_mode || data.metadata?.extraction_mode || "scene_cuts"}`,
              atlasSha256: data.sha256 || data.metadata?.sha256 || null,
              atlasLocators: Array.isArray(data.locators) ? data.locators : [],
            },
          });
          embedRes = await embedAtlasDocument(
            workspace,
            written.location,
            user?.id
          );
        }

        // Embed any newly generated GitHub repo cards as connected docType="repo" nodes!
        const embeddedRepoCards = [];
        const repoCards = Array.isArray(data.repo_cards) ? data.repo_cards : [];
        for (const card of repoCards) {
          if (!card || !card.source_id || !card.markdown) continue;
          if (embeddedRepoIds.has(card.source_id)) {
            embeddedRepoCards.push({
              sourceId: card.source_id,
              title: card.title || card.full_name,
              repoUrl: card.repo_url,
              embedded: true,
              deduplicated: true,
            });
            continue;
          }
          const cardWritten = writeAtlasDocumentJson({
            workspaceSlug: slug,
            title: card.title || card.full_name || card.filename,
            markdown: card.markdown,
            docAuthor: "Atlas GitHub Extractor",
            docSource: `GitHub Repo (${card.repo_url || card.full_name})`,
            chunkSource: card.repo_url || `atlas-repo://${slug}/${card.filename}`,
            atlasMeta: {
              atlasSourceId: card.source_id,
              atlasWorkspace: slug,
              atlasOriginalFilename: card.filename,
              atlasStoredFilename: card.filename,
              atlasOriginalUrl: card.repo_url || null,
              atlasDocType: "repo",
              atlasParserUsed: "github-extractor",
              atlasSourceReel: storedFilename,
            },
          });
          const cardEmbed = await embedAtlasDocument(
            workspace,
            cardWritten.location,
            user?.id
          );
          embeddedRepoIds.add(card.source_id);
          embeddedRepoCards.push({
            sourceId: card.source_id,
            title: card.title || card.full_name,
            repoUrl: card.repo_url,
            filename: card.filename,
            embedded: cardEmbed.embedded,
            embedError: cardEmbed.embedError,
            docId: cardEmbed.document?.docId || null,
          });
        }

        return response.status(200).json({
          success: true,
          workspace: slug,
          sourceId,
          sha256: data.sha256 || data.metadata?.sha256 || null,
          originalFilename,
          storedFilename,
          originalUrl,
          thumbnailFilename,
          thumbnailUrl,
          silentClip: Boolean(
            data.silent_clip ?? data.metadata?.silent_clip ?? false
          ),
          sttStatus: data.stt_status || data.metadata?.stt_status || null,
          lessonsStatus:
            data.lessons_status || data.metadata?.lessons_status || null,
          extractionMode:
            data.extraction_mode || data.metadata?.extraction_mode || null,
          visionStatus:
            data.vision_status || data.metadata?.vision_status || null,
          githubRepos: Array.isArray(data.github_repos) ? data.github_repos : [],
          repoCards: embeddedRepoCards,
          locators: Array.isArray(data.locators) ? data.locators : [],
          markdown: markdownContent,
          docLocation: written?.location || null,
          embedded: embedRes.embedded,
          embedError: embedRes.embedError,
          document: embedRes.document
            ? {
                docId: embedRes.document.docId,
                filename: embedRes.document.filename,
                docpath: embedRes.document.docpath,
                title: originalFilename,
              }
            : null,
        });
      } catch (err) {
        const status = err.message.includes("Invalid") ? 400 : 500;
        console.error("[Atlas] POST ingest-reel error:", err.message);
        return response.status(status).json({ success: false, error: err.message });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // 10. 3-Way Model Setup & 1-Click Hardware-Matched Installer
  // ---------------------------------------------------------------------------
  app.get(
    "/atlas/setup/recommendations",
    [validatedRequest],
    async (_request, response) => {
      try {
        const recs = await getSetupRecommendations();
        return response.status(200).json(recs);
      } catch (err) {
        console.error("[Atlas] GET setup/recommendations error:", err.message);
        return response
          .status(500)
          .json({ success: false, error: err.message });
      }
    }
  );

  app.post(
    "/atlas/setup/install-model",
    [validatedRequest, administratorOnly],
    async (request, response) => {
      try {
        const body = reqBody(request);
        const rawModel = body?.model ?? body?.tag ?? "";
        const job = startModelInstallJob(rawModel);
        return response.status(202).json({
          success: true,
          ...job,
        });
      } catch (err) {
        const isBadInput =
          err.message.includes("Invalid") ||
          err.message.includes("unlisted") ||
          err.message.includes("loopback");
        return response.status(isBadInput ? 400 : 500).json({
          success: false,
          error: err.message,
          ...(isBadInput ? { allowlistedModels: [...ALLOWED_LOCAL_MODELS] } : {}),
        });
      }
    }
  );

  app.get(
    "/atlas/setup/install-status/:jobId",
    [validatedRequest],
    async (request, response) => {
      try {
        const job = getInstallJobStatus(request.params.jobId);
        if (!job) {
          return response.status(404).json({
            success: false,
            error: `Install job "${request.params.jobId}" not found.`,
          });
        }
        return response.status(200).json({
          success: true,
          ...job,
        });
      } catch (err) {
        const status = err.message.includes("Invalid") ? 400 : 500;
        return response
          .status(status)
          .json({ success: false, error: err.message });
      }
    }
  );

  app.post(
    "/atlas/setup/apply-profile",
    [validatedRequest, administratorOnly],
    async (request, response) => {
      try {
        const body = reqBody(request);
        const result = await applyModelProfile(body);
        return response.status(200).json(result);
      } catch (err) {
        const isBadInput =
          err.message.includes("Invalid") ||
          err.message.includes("unlisted") ||
          err.message.includes("must be") ||
          err.message.includes("loopback") ||
          err.message.includes("Refusing") ||
          ["OnlineAiOffError", "ModelChoiceError", "OpenAiProblem"].includes(
            err.name
          );
        // Never log request body here so API keys / OAuth tokens can never leak into logs.
        console.error("[Atlas] POST setup/apply-profile error:", err.message);
        return response
          .status(isBadInput ? 400 : 500)
          .json({ success: false, error: err.message });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // 11. Analyst Engine Proxy Routes (strictly loopback sidecar /analyst/*)
  // ---------------------------------------------------------------------------
  function validateAnalystRequestPayload(
    rawPayload,
    { requireWorkspace = true, allowMultiWorkspace = false } = {}
  ) {
    if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
      throw new Error("Analyst request body must be a JSON object.");
    }
    const payload = { ...rawPayload };
    const validatedSlugs = [];

    if (payload.workspace === undefined && typeof payload.slug === "string") {
      payload.workspace = payload.slug;
      delete payload.slug;
    }

    if (payload.workspace !== undefined && payload.workspace !== null && payload.workspace !== "") {
      payload.workspace = validateSlug(payload.workspace);
      validatedSlugs.push(payload.workspace);
    }

    if (
      payload.source_workspace !== undefined &&
      payload.source_workspace !== null &&
      payload.source_workspace !== ""
    ) {
      payload.source_workspace = validateSlug(payload.source_workspace);
      validatedSlugs.push(payload.source_workspace);
    }

    if (
      payload.target_workspace !== undefined &&
      payload.target_workspace !== null &&
      payload.target_workspace !== ""
    ) {
      payload.target_workspace = validateSlug(payload.target_workspace);
      validatedSlugs.push(payload.target_workspace);
    }

    if (payload.workspaces !== undefined) {
      if (!Array.isArray(payload.workspaces)) {
        throw new Error("Invalid workspaces field: must be an array of workspace slugs.");
      }
      payload.workspaces = payload.workspaces.map((ws) => {
        const clean = validateSlug(ws);
        validatedSlugs.push(clean);
        return clean;
      });
    }

    if (payload.extra_workspaces !== undefined && payload.extra_workspaces !== null) {
      if (!Array.isArray(payload.extra_workspaces)) {
        throw new Error(
          "Invalid extra_workspaces field: must be an array of workspace slugs."
        );
      }
      payload.extra_workspaces = payload.extra_workspaces.map((ws) => {
        const clean = validateSlug(ws);
        validatedSlugs.push(clean);
        return clean;
      });
    }

    assertOneWorkspace(validatedSlugs);

    if (requireWorkspace) {
      const hasPrimary = Boolean(payload.workspace);
      const hasMulti =
        allowMultiWorkspace &&
        ((Array.isArray(payload.workspaces) && payload.workspaces.length > 0) ||
          (Boolean(payload.source_workspace) && Boolean(payload.target_workspace)));
      if (!hasPrimary && !hasMulti) {
        throw new Error("Invalid workspace slug: a valid workspace slug is required.");
      }
    }

    return { payload, validatedSlugs };
  }

  async function assertMultiUserScopeAccess(slugs, request, response) {
    if (!multiUserMode(response) || !Array.isArray(slugs) || slugs.length === 0) {
      return null;
    }
    for (const slug of slugs) {
      const { workspace } = await resolveWorkspaceBySlug(slug, request, response);
      if (!workspace) {
        return `Workspace "${slug}" not found or access denied.`;
      }
    }
    return null;
  }

  /** The report as text, and the workspaces it uses. Both are recorded first. */
  async function writeReport(tool, data, asked, request, response) {
    const nameOf = async (slug) => {
      const { workspace } = await resolveWorkspaceBySlug(slug, request, response);
      return workspace?.name || slug;
    };
    const source = data.source_workspace || asked[0];
    const target = data.target_workspace || asked.at(-1);
    const markdown = analystReport(
      tool,
      data,
      await nameOf(source),
      await nameOf(target)
    );
    const workspaces = reportWorkspaces(asked, data);
    recordReport(storageFolder(), { workspaces, report: markdown });
    return { markdown, report_workspaces: workspaces };
  }

  async function proxyAnalystRoute(
    request,
    response,
    sidecarPath,
    { requireWorkspace = true, allowMultiWorkspace = false, timeoutMs = 120000, report = null } = {}
  ) {
    try {
      const rawInput =
        request.method === "GET" ? { ...(request.query || {}) } : reqBody(request);
      const { payload, validatedSlugs } = validateAnalystRequestPayload(rawInput, {
        requireWorkspace,
        allowMultiWorkspace,
      });

      const accessError = await assertMultiUserScopeAccess(
        validatedSlugs,
        request,
        response
      );
      if (accessError) {
        return response.status(404).json({ success: false, error: accessError });
      }

      const res = await sidecarJson(sidecarPath, {
        method: "POST",
        body: payload,
        timeoutMs,
      });
      if (!res.ok || res.data === null) {
        const status = res.status || 503;
        return response.status(status).json({
          success: false,
          error: res.error || `Analyst sidecar route ${sidecarPath} failed.`,
        });
      }
      const written = report
        ? await writeReport(report, res.data, validatedSlugs, request, response)
        : {};
      return response.status(200).json({
        success: true,
        ...res.data,
        ...written,
      });
    } catch (err) {
      if (err instanceof ScopeError)
        return response.status(403).json({ success: false, error: err.message });
      const isBadInput =
        err.message.includes("Invalid") ||
        err.message.includes("must be") ||
        err.message.includes("required");
      console.error(`[Atlas] Analyst ${sidecarPath} error:`, err.message);
      return response
        .status(isBadInput ? 400 : 500)
        .json({ success: false, error: err.message });
    }
  }

  app.post("/atlas/analyst/reindex", [validatedRequest], (request, response) =>
    proxyAnalystRoute(request, response, "/analyst/reindex", {
      requireWorkspace: true,
      timeoutMs: 180000,
    })
  );

  app.post("/atlas/analyst/frequency", [validatedRequest], (request, response) =>
    proxyAnalystRoute(request, response, "/analyst/frequency", {
      report: "frequency",
      requireWorkspace: true,
    })
  );
  app.get("/atlas/analyst/frequency", [validatedRequest], (request, response) =>
    proxyAnalystRoute(request, response, "/analyst/frequency", {
      report: "frequency",
      requireWorkspace: true,
    })
  );

  app.post("/atlas/analyst/extract-table", [validatedRequest], (request, response) =>
    proxyAnalystRoute(request, response, "/analyst/extract-table", {
      report: "extract",
      requireWorkspace: true,
    })
  );

  app.post("/atlas/analyst/cross-reference", [validatedRequest], (request, response) =>
    proxyAnalystRoute(request, response, "/analyst/cross-reference", {
      report: "crossref",
      requireWorkspace: true,
      allowMultiWorkspace: true,
    })
  );

  app.post("/atlas/analyst/breakdown", [validatedRequest], (request, response) =>
    proxyAnalystRoute(request, response, "/analyst/breakdown", {
      report: "breakdown",
      requireWorkspace: true,
    })
  );
  app.get("/atlas/analyst/breakdown", [validatedRequest], (request, response) =>
    proxyAnalystRoute(request, response, "/analyst/breakdown", {
      report: "breakdown",
      requireWorkspace: true,
    })
  );

  // ---------------------------------------------------------------------------
  // 12. Watched Inbox Proxy Routes (strictly loopback sidecar /inbox/*)
  // ---------------------------------------------------------------------------
  function validateInboxConfigPayload(rawPayload) {
    if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
      throw new Error("Inbox configuration body must be a JSON object.");
    }
    const payload = { ...rawPayload };
    if (payload.workspace !== undefined && payload.workspace !== null && payload.workspace !== "") {
      payload.workspace = validateSlug(payload.workspace);
    }
    if (
      payload.default_workspace !== undefined &&
      payload.default_workspace !== null &&
      payload.default_workspace !== ""
    ) {
      payload.default_workspace = validateSlug(payload.default_workspace);
    }
    if (Array.isArray(payload.folders)) {
      payload.folders = payload.folders.map((entry) => {
        if (!entry || typeof entry !== "object") return entry;
        const copy = { ...entry };
        if (copy.workspace !== undefined && copy.workspace !== null && copy.workspace !== "") {
          copy.workspace = validateSlug(copy.workspace);
        }
        if (
          copy.default_workspace !== undefined &&
          copy.default_workspace !== null &&
          copy.default_workspace !== ""
        ) {
          copy.default_workspace = validateSlug(copy.default_workspace);
        }
        return copy;
      });
    }
    if (payload.add_folder && typeof payload.add_folder === "object" && !Array.isArray(payload.add_folder)) {
      const copy = { ...payload.add_folder };
      if (copy.workspace !== undefined && copy.workspace !== null && copy.workspace !== "") {
        copy.workspace = validateSlug(copy.workspace);
      }
      if (
        copy.default_workspace !== undefined &&
        copy.default_workspace !== null &&
        copy.default_workspace !== ""
      ) {
        copy.default_workspace = validateSlug(copy.default_workspace);
      }
      payload.add_folder = copy;
    }
    if (Array.isArray(payload.rules)) {
      payload.rules = payload.rules.map((rule) => {
        if (!rule || typeof rule !== "object") return rule;
        const copy = { ...rule };
        if (copy.workspace !== undefined && copy.workspace !== null && copy.workspace !== "") {
          copy.workspace = validateSlug(copy.workspace);
        }
        return copy;
      });
    }
    if (payload.folder_map && typeof payload.folder_map === "object" && !Array.isArray(payload.folder_map)) {
      const cleanMap = {};
      for (const [folderKey, targetSlug] of Object.entries(payload.folder_map)) {
        cleanMap[folderKey] = validateSlug(targetSlug);
      }
      payload.folder_map = cleanMap;
    }
    return payload;
  }

  app.get("/atlas/inbox/status", [validatedRequest, administratorOnly], async (_request, response) => {
    try {
      const res = await sidecarJson("/inbox/status", {
        method: "GET",
        timeoutMs: 10000,
      });
      if (!res.ok || res.data === null) {
        return response.status(res.status || 503).json({
          success: false,
          error: res.error || "Failed to query watched inbox status.",
        });
      }
      return response.status(200).json({
        success: true,
        ...res.data,
      });
    } catch (err) {
      console.error("[Atlas] GET inbox/status error:", err.message);
      return response.status(500).json({ success: false, error: err.message });
    }
  });

  app.post("/atlas/inbox/configure", [validatedRequest, administratorOnly], async (request, response) => {
    try {
      const payload = validateInboxConfigPayload(reqBody(request));
      const res = await sidecarJson("/inbox/configure", {
        method: "POST",
        body: payload,
        timeoutMs: 15000,
      });
      if (!res.ok || res.data === null) {
        return response.status(res.status || 503).json({
          success: false,
          error: res.error || "Failed to configure watched inbox.",
        });
      }
      return response.status(200).json({
        success: true,
        ...res.data,
      });
    } catch (err) {
      const isBadInput =
        err.message.includes("Invalid") || err.message.includes("must be");
      console.error("[Atlas] POST inbox/configure error:", err.message);
      return response
        .status(isBadInput ? 400 : 500)
        .json({ success: false, error: err.message });
    }
  });

  app.post("/atlas/inbox/scan", [validatedRequest, administratorOnly], async (request, response) => {
    try {
      const rawBody = reqBody(request);
      const payload =
        rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
          ? { ...rawBody }
          : {};
      if (payload.workspace !== undefined && payload.workspace !== null && payload.workspace !== "") {
        payload.workspace = validateSlug(payload.workspace);
      }
      if (
        payload.default_workspace !== undefined &&
        payload.default_workspace !== null &&
        payload.default_workspace !== ""
      ) {
        payload.default_workspace = validateSlug(payload.default_workspace);
      }
      if (!payload.ollama_url) {
        payload.ollama_url = getOllamaUrl();
      }

      const noteSaved = await beforeSync();
      const res = await sidecarJson("/inbox/scan", {
        method: "POST",
        body: payload,
        timeoutMs: 300000,
      });
      if (!res.ok || res.data === null) {
        return response.status(res.status || 503).json({
          success: false,
          error: res.error || "Watched inbox scan failed.",
        });
      }

      const data = res.data;
      const scannedItems =
        (Array.isArray(data.ingested) && data.ingested) ||
        (Array.isArray(data.items) && data.items) ||
        (Array.isArray(data.documents) && data.documents) ||
        (Array.isArray(data.results) && data.results) ||
        (Array.isArray(data.processed) && data.processed) ||
        [];
      await noteSaved(scannedItems);

      const user = await userFromSession(request, response);
      const embedResults = await embedIngestedSidecarItems(scannedItems, {
        user,
        isMultiUser: multiUserMode(response),
      });
      const embeddedCount = embedResults.filter(
        (r) => r.embedded && !r.deduplicated
      ).length;

      return response.status(200).json({
        success: true,
        ...data,
        embeddedCount,
        embedResults,
      });
    } catch (err) {
      const isBadInput =
        err.message.includes("Invalid") || err.message.includes("must be");
      console.error("[Atlas] POST inbox/scan error:", err.message);
      return response
        .status(isBadInput ? 400 : 500)
        .json({ success: false, error: err.message });
    }
  });

  // ---------------------------------------------------------------------------
  // 13. Instagram DM Ephemeral Cloud-Inbox Sync Proxy Routes (/inbox/cloud-*)
  // ---------------------------------------------------------------------------
  app.get(
    "/atlas/inbox/cloud-config",
    [validatedRequest, administratorOnly],
    async (_request, response) => {
      try {
        const res = await sidecarJson("/inbox/cloud-config", {
          method: "GET",
          timeoutMs: 10000,
        });
        if (!res.ok || res.data === null) {
          return response.status(res.status || 503).json({
            success: false,
            error: res.error || "Failed to query cloud relay configuration.",
          });
        }
        return response.status(200).json({
          success: true,
          ...res.data,
        });
      } catch (err) {
        console.error("[Atlas] GET inbox/cloud-config error:", err.message);
        return response
          .status(500)
          .json({ success: false, error: err.message });
      }
    }
  );

  app.post(
    "/atlas/inbox/cloud-config",
    [validatedRequest, administratorOnly],
    async (request, response) => {
      try {
        const rawBody = reqBody(request);
        if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
          return response.status(400).json({
            success: false,
            error: "Cloud relay configuration body must be a JSON object.",
          });
        }
        const payload = {};
        if (rawBody.relay_url !== undefined) {
          payload.relay_url =
            rawBody.relay_url === null ? "" : String(rawBody.relay_url).trim();
        }
        if (rawBody.bearer_token !== undefined && rawBody.bearer_token !== null) {
          payload.bearer_token = String(rawBody.bearer_token).trim();
        }
        if (
          rawBody.target_workspace !== undefined &&
          rawBody.target_workspace !== null &&
          String(rawBody.target_workspace).trim() !== ""
        ) {
          payload.target_workspace = validateSlug(rawBody.target_workspace);
        }
        if (rawBody.enabled !== undefined) {
          payload.enabled = Boolean(rawBody.enabled);
        }
        if (rawBody.auto_purge !== undefined) {
          payload.auto_purge = Boolean(rawBody.auto_purge);
        }
        if (rawBody.clear_token !== undefined) {
          payload.clear_token = Boolean(rawBody.clear_token);
        }

        const res = await sidecarJson("/inbox/cloud-config", {
          method: "POST",
          body: payload,
          timeoutMs: 15000,
        });
        if (!res.ok || res.data === null) {
          return response.status(res.status || 503).json({
            success: false,
            error: res.error || "Failed to save cloud relay configuration.",
          });
        }
        return response.status(200).json({
          success: true,
          ...res.data,
        });
      } catch (err) {
        const isBadInput =
          err.message.includes("Invalid") || err.message.includes("must be");
        // Never log request body here so Bearer sync tokens cannot leak into logs.
        console.error("[Atlas] POST inbox/cloud-config error:", err.message);
        return response
          .status(isBadInput ? 400 : 500)
          .json({ success: false, error: err.message });
      }
    }
  );

  app.post(
    "/atlas/inbox/sync-cloud",
    [validatedRequest, administratorOnly],
    async (request, response) => {
      try {
        const rawBody = reqBody(request);
        const payload =
          rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
            ? { ...rawBody }
            : {};

        if (
          payload.target_workspace !== undefined &&
          payload.target_workspace !== null &&
          String(payload.target_workspace).trim() !== ""
        ) {
          payload.target_workspace = validateSlug(payload.target_workspace);
        }
        if (
          payload.workspace !== undefined &&
          payload.workspace !== null &&
          String(payload.workspace).trim() !== ""
        ) {
          payload.workspace = validateSlug(payload.workspace);
        }
        if (!payload.ollama_url) {
          payload.ollama_url = getOllamaUrl();
        }

        const noteSaved = await beforeSync();
        const res = await sidecarJson("/inbox/sync-cloud", {
          method: "POST",
          body: payload,
          timeoutMs: 300000,
        });
        if (!res.ok || res.data === null) {
          return response.status(res.status || 503).json({
            success: false,
            error: res.error || "Cloud inbox sync failed.",
          });
        }

        const data = res.data;
        const syncedItems = Array.isArray(data.items)
          ? data.items.filter((it) => it && it.status === "synced")
          : [];
        await noteSaved(syncedItems);

        const user = await userFromSession(request, response);
        const isMultiUser = multiUserMode(response);

        // 1. Auto-embed newly synced reels into their AnythingLLM workspace / LanceDB
        const embedResults = await embedIngestedSidecarItems(syncedItems, {
          user,
          isMultiUser,
        });
        const embeddedCount = embedResults.filter(
          (r) => r.embedded && !r.deduplicated
        ).length;

        // 2. Auto-embed any GitHub Repo cards discovered from synced reels
        const repoCardsEmbedResults = [];
        const wsCache = new Map();
        const repoIdsByWs = new Map();

        for (const item of syncedItems) {
          const cards = Array.isArray(item.repo_cards) ? item.repo_cards : [];
          if (cards.length === 0) continue;

          let slug;
          try {
            slug = validateSlug(item.workspace || data.workspace);
          } catch {
            continue;
          }

          let wsEntry = wsCache.get(slug);
          if (wsEntry === undefined) {
            const resolved = await resolveWorkspaceBySlug(slug, request, response);
            wsEntry = resolved?.workspace || null;
            wsCache.set(slug, wsEntry);
          }
          if (!wsEntry) continue;

          let embeddedRepoIds = repoIdsByWs.get(wsEntry.id);
          if (!embeddedRepoIds) {
            embeddedRepoIds = new Set();
            const existingDocs = await Document.forWorkspace(wsEntry.id);
            for (const doc of existingDocs) {
              const rawMeta = safeJsonParse(doc.metadata, {}) || {};
              const meta = { ...parseAtlasDocUrl(rawMeta.url), ...rawMeta };
              if (meta.atlasDocType === "repo" && meta.atlasSourceId) {
                embeddedRepoIds.add(meta.atlasSourceId);
              }
            }
            repoIdsByWs.set(wsEntry.id, embeddedRepoIds);
          }

          const sourceReelFilename =
            item.stored_filename || item.original_filename || "";
          for (const card of cards) {
            if (!card || !card.source_id || !card.markdown) continue;
            if (embeddedRepoIds.has(card.source_id)) {
              repoCardsEmbedResults.push({
                workspace: slug,
                sourceId: card.source_id,
                title: card.title || card.full_name || card.filename,
                repoUrl: card.repo_url || null,
                embedded: true,
                deduplicated: true,
              });
              continue;
            }
            const cardWritten = writeAtlasDocumentJson({
              workspaceSlug: slug,
              title: card.title || card.full_name || card.filename,
              markdown: card.markdown,
              docAuthor: "Atlas GitHub Extractor",
              docSource: `GitHub Repo (${card.repo_url || card.full_name})`,
              chunkSource:
                card.repo_url || `atlas-repo://${slug}/${card.filename}`,
              atlasMeta: {
                atlasSourceId: card.source_id,
                atlasWorkspace: slug,
                atlasOriginalFilename: card.filename,
                atlasStoredFilename: card.filename,
                atlasOriginalUrl: card.repo_url || null,
                atlasDocType: "repo",
                atlasParserUsed: "github-extractor",
                atlasSourceReel: sourceReelFilename,
              },
            });
            const cardEmbed = await embedAtlasDocument(
              wsEntry,
              cardWritten.location,
              user?.id
            );
            embeddedRepoIds.add(card.source_id);
            repoCardsEmbedResults.push({
              workspace: slug,
              sourceId: card.source_id,
              title: card.title || card.full_name || card.filename,
              repoUrl: card.repo_url || null,
              filename: card.filename,
              embedded: cardEmbed.embedded,
              embedError: cardEmbed.embedError,
              docId: cardEmbed.document?.docId || null,
            });
          }
        }

        const repoCardsEmbeddedCount = repoCardsEmbedResults.filter(
          (r) => r.embedded && !r.deduplicated
        ).length;

        return response.status(200).json({
          success: true,
          ...data,
          embeddedCount,
          embedResults,
          repoCardsEmbeddedCount,
          repoCardsEmbedResults,
        });
      } catch (err) {
        const isBadInput =
          err.message.includes("Invalid") || err.message.includes("must be");
        console.error("[Atlas] POST inbox/sync-cloud error:", err.message);
        return response
          .status(isBadInput ? 400 : 500)
          .json({ success: false, error: err.message });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // 14. GET /api/atlas/skills (the ready-made skills)
  // ---------------------------------------------------------------------------
  app.get("/atlas/skills", [validatedRequest], (_request, response) =>
    response.status(200).json({ skills: READY_SKILLS })
  );

  // ---------------------------------------------------------------------------
  // 15. Voice: where Atlas listens and speaks, a recording to text, a sentence to sound.
  //     Questions go through the normal chat of the open workspace, not through here.
  // ---------------------------------------------------------------------------
  app.get("/atlas/voice/status", [validatedRequest], async (_request, response) => {
    const { ok, data } = await sidecarJson("/voice/status", { timeoutMs: 20_000 });
    const { onlineAi, refused } = voiceRules();
    response.status(200).json({ listening: ok && data?.listening === true, running: ok, ...voiceStatus(), onlineAi, refused });
  });

  app.get("/atlas/voice/rules", [validatedRequest], (_request, response) =>
    response.status(200).json(voiceRules())
  );

  app.post("/atlas/voice/transcribe", [validatedRequest], async (request, response) => {
    const { audio_base64 } = reqBody(request);
    const { ok, status, data } = await sidecarJson("/voice/transcribe", {
      method: "POST",
      body: { audio_base64 },
      timeoutMs: 60_000,
    });
    if (ok) return response.status(200).json(data);
    if (status === 400) return response.status(400).json({ error: "This recording cannot be read." });
    const silent = { text: "", language: null, running: status !== 0 };
    return response.status(200).json({ status: status ? "stt_error" : "stt_unavailable", ...silent });
  });

  // The status, the rules and transcribe also serve dictation, so only this one is closed while voice is hidden.
  app.post("/atlas/voice/speak", [validatedRequest], async (request, response) => {
    if (!readAtlasConfig().features.voice)
      return response.status(403).json({ error: "The spoken conversation is off in this copy of Atlas." });
    const { text, voice, online } = reqBody(request);
    const sound = await speakSentence(text, { shown: { voice, online } });
    if (!sound.ok) return response.status(sound.status).json({ error: sound.message });
    response.writeHead(200, { "Content-Type": sound.mime, "Cache-Control": "no-store" });
    return response.end(sound.audio);
  });
}

module.exports = { atlasEndpoints };
