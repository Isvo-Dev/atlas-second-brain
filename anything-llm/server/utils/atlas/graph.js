const { Workspace } = require("../../models/workspace");
const { Document } = require("../../models/documents");
const { DocumentVectors } = require("../../models/vectors");
const { LanceDb } = require("../vectorDbProviders/lance");
const { validateSlug } = require("./config");
const { getWorkspaceDocumentsMeta } = require("./documents");

const MIN_THRESHOLD = 0.1;
const MAX_THRESHOLD = 0.95;
const DEFAULT_THRESHOLD = 0.35;
const MAX_ROWS_PER_TABLE = 20000;

function clampThreshold(raw) {
  if (raw === undefined || raw === null || raw === "") return DEFAULT_THRESHOLD;
  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed)) return DEFAULT_THRESHOLD;
  return Math.max(MIN_THRESHOLD, Math.min(MAX_THRESHOLD, parsed));
}

function toFloatArray(rawVec) {
  if (!rawVec) return null;
  if (Array.isArray(rawVec)) return rawVec;
  if (ArrayBuffer.isView(rawVec)) return Array.from(rawVec);
  if (typeof rawVec.toArray === "function") {
    const arr = rawVec.toArray();
    return ArrayBuffer.isView(arr) ? Array.from(arr) : Array.from(arr || []);
  }
  if (typeof rawVec[Symbol.iterator] === "function") {
    return Array.from(rawVec);
  }
  return null;
}

function normalizeVector(sumVec) {
  let normSq = 0;
  for (let i = 0; i < sumVec.length; i++) {
    normSq += sumVec[i] * sumVec[i];
  }
  const norm = Math.sqrt(normSq);
  if (!Number.isFinite(norm) || norm <= 1e-12) return null;
  const out = new Float64Array(sumVec.length);
  for (let i = 0; i < sumVec.length; i++) {
    out[i] = sumVec[i] / norm;
  }
  return out;
}

function dotProduct(vecA, vecB) {
  if (!vecA || !vecB || vecA.length !== vecB.length) return 0;
  let sum = 0;
  for (let i = 0; i < vecA.length; i++) {
    sum += vecA[i] * vecB[i];
  }
  return sum;
}

function mapDocTypeToGroup(docType) {
  if (docType === "pdf") return "pdf";
  if (docType === "note") return "note";
  if (docType === "video") return "video";
  if (docType === "podcast") return "podcast";
  if (docType === "screenshot") return "screenshot";
  if (docType === "repo") return "repo";
  return "other";
}

function formatLocatorLabel(locator) {
  if (!locator) return "cites";
  if (typeof locator === "string") return locator;
  if (typeof locator === "object") {
    if (locator.page) return `p. ${locator.page}`;
    if (locator.timestamp_s !== undefined) return `visual ${locator.timestamp_s}s`;
    return JSON.stringify(locator);
  }
  return "cites";
}

async function computeCentroidsForWorkspace(lance, client, workspace) {
  const centroidsByDocId = new Map();
  const chunkCountsByDocId = new Map();

  const exists = await lance.namespaceExists(client, workspace.slug);
  if (!exists) {
    return { centroidsByDocId, chunkCountsByDocId };
  }

  const dbDocs = await Document.forWorkspace(workspace.id);
  const docIds = dbDocs.map((d) => d.docId);
  const vectorRows =
    docIds.length > 0
      ? await DocumentVectors.where({ docId: { in: docIds } })
      : [];

  const vectorIdToDocId = new Map();
  for (const row of vectorRows) {
    vectorIdToDocId.set(row.vectorId, row.docId);
  }

  const table = await client.openTable(workspace.slug);
  const totalRows = (await table.countRows()) || 0;
  if (totalRows === 0) {
    return { centroidsByDocId, chunkCountsByDocId };
  }

  const limit = Math.max(1, Math.min(totalRows, MAX_ROWS_PER_TABLE));
  const rows = await table.query().select(["id", "vector"]).limit(limit).toArray();

  const sumsByDocId = new Map();
  for (const row of rows) {
    const docId = vectorIdToDocId.get(row.id);
    if (!docId) continue;
    const vec = toFloatArray(row.vector);
    if (!vec || vec.length === 0) continue;

    let acc = sumsByDocId.get(docId);
    if (!acc) {
      acc = new Float64Array(vec.length);
      sumsByDocId.set(docId, acc);
      chunkCountsByDocId.set(docId, 0);
    }
    if (acc.length !== vec.length) continue;

    for (let i = 0; i < vec.length; i++) {
      acc[i] += Number(vec[i]) || 0;
    }
    chunkCountsByDocId.set(docId, (chunkCountsByDocId.get(docId) || 0) + 1);
  }

  for (const [docId, sumVec] of sumsByDocId.entries()) {
    const unit = normalizeVector(sumVec);
    if (unit) centroidsByDocId.set(docId, unit);
  }

  return { centroidsByDocId, chunkCountsByDocId };
}

/**
 * Builds the 3D Knowledge Graph for a workspace (or explicitly all workspaces when `?scope=all`).
 * Strictly isolated to `:slug` by default (`scope_isolated: true`).
 */
async function buildWorkspaceGraph({
  workspace,
  threshold = DEFAULT_THRESHOLD,
  scope = "workspace",
  user = null,
  isMultiUser = false,
}) {
  const cleanSlug = validateSlug(workspace.slug);
  const clampedThreshold = clampThreshold(threshold);
  const isIsolated = String(scope || "workspace").toLowerCase() !== "all";

  let targetWorkspaces = [workspace];
  if (!isIsolated) {
    targetWorkspaces = isMultiUser
      ? await Workspace.whereWithUser(user)
      : await Workspace.where({});
    if (!targetWorkspaces.some((w) => w.slug === cleanSlug)) {
      targetWorkspaces.unshift(workspace);
    }
  }

  const lance = new LanceDb();
  let client = null;
  try {
    ({ client } = await lance.connect());
  } catch (err) {
    console.warn("[AtlasGraph] LanceDB connect warning:", err.message);
  }

  const nodes = [];
  const nodeByKey = new Map();
  const nodeByWorkspaceAndSourceId = new Map();
  const nodeByWorkspaceAndFilename = new Map();
  const centroids = new Map();

  for (const ws of targetWorkspaces) {
    const docsMeta = await getWorkspaceDocumentsMeta(ws);
    let centroidsByDocId = new Map();
    let chunkCountsByDocId = new Map();
    if (client) {
      try {
        ({ centroidsByDocId, chunkCountsByDocId } =
          await computeCentroidsForWorkspace(lance, client, ws));
      } catch (err) {
        console.warn(
          `[AtlasGraph] Failed to read LanceDB table "${ws.slug}":`,
          err.message
        );
      }
    }

    for (const meta of docsMeta) {
      const nodeId = isIsolated
        ? meta.docId
        : `${ws.slug}::${meta.docId}`;
      const centroid = centroidsByDocId.get(meta.docId) || null;
      const chunkCount = chunkCountsByDocId.get(meta.docId) || 0;

      const group = mapDocTypeToGroup(meta.docType);
      const node = {
        id: nodeId,
        docId: meta.docId,
        sourceId: meta.sourceId || meta.docId,
        workspace: ws.slug,
        title: meta.title,
        type: group,
        filename: meta.filename,
        originalFilename: meta.originalFilename,
        originalUrl: meta.originalUrl,
        thumbnailUrl: meta.thumbnailUrl || null,
        docType: meta.docType,
        group,
        parserUsed: meta.parserUsed,
        pageCount: meta.pageCount,
        chunkCount,
        degree: 0,
        excerpt: meta.excerpt || "",
        snippet: meta.excerpt || "",
        readNotice: meta.readNotice || null,
        citations: Array.isArray(meta.citations) ? meta.citations : [],
        ...(meta.repoUrl ? { repoUrl: meta.repoUrl } : {}),
        ...(meta.sourceReel ? { sourceReel: meta.sourceReel } : {}),
        ...(meta.sourceReelId ? { sourceReelId: meta.sourceReelId } : {}),
        ...(typeof meta.stars === "number" ? { stars: meta.stars } : {}),
        ...(meta.language ? { language: meta.language } : {}),
        ...(meta.license ? { license: meta.license } : {}),
        createdAt: meta.createdAt || null,
      };
      nodes.push(node);
      nodeByKey.set(nodeId, node);
      if (meta.sourceId) {
        nodeByWorkspaceAndSourceId.set(`${ws.slug}::${meta.sourceId}`, node);
      }
      if (meta.filename) {
        nodeByWorkspaceAndFilename.set(`${ws.slug}::${meta.filename}`, node);
      }
      if (meta.originalFilename) {
        nodeByWorkspaceAndFilename.set(`${ws.slug}::${meta.originalFilename}`, node);
      }
      if (centroid) {
        centroids.set(nodeId, centroid);
      }
    }
  }

  const links = [];
  const seenPairs = new Set();

  // 1. Pairwise semantic similarity edges from LanceDB bge-m3 document centroids
  const vectorizedNodes = nodes.filter((n) => centroids.has(n.id));
  for (let i = 0; i < vectorizedNodes.length; i++) {
    const nodeA = vectorizedNodes[i];
    const vecA = centroids.get(nodeA.id);
    for (let j = i + 1; j < vectorizedNodes.length; j++) {
      const nodeB = vectorizedNodes[j];
      const vecB = centroids.get(nodeB.id);
      const sim = dotProduct(vecA, vecB);
      if (sim >= clampedThreshold) {
        const rounded = Math.round(sim * 10000) / 10000;
        const pairKey = [nodeA.id, nodeB.id].sort().join("||") + "::semantic";
        if (!seenPairs.has(pairKey)) {
          seenPairs.add(pairKey);
          links.push({
            source: nodeA.id,
            target: nodeB.id,
            weight: rounded,
            type: "semantic",
            label: `${Math.round(sim * 100)}% similar`,
            reason: `Semantic similarity (${Math.round(sim * 100)}%)`,
          });
          nodeA.degree += 1;
          nodeB.degree += 1;
        }
      }
    }
  }

  // 2. Explicit citation/reference edges from 03-notes/ (strictly within the note's own workspace!)
  for (const node of nodes) {
    if (node.docType !== "note" || !Array.isArray(node.citations)) continue;
    for (const cit of node.citations) {
      const citedSourceId = cit?.source_id;
      if (!citedSourceId) continue;
      const targetNode = nodeByWorkspaceAndSourceId.get(
        `${node.workspace}::${citedSourceId}`
      );
      if (!targetNode || targetNode.id === node.id) continue;
      const pairKey = `${node.id}->${targetNode.id}::citation`;
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);
      const locLabel = formatLocatorLabel(cit.locator);
      links.push({
        source: node.id,
        target: targetNode.id,
        weight: 1.0,
        type: "citation",
        label: `cites (${locLabel})`,
        reason: `Cites ${locLabel}`,
      });
      node.degree += 1;
      targetNode.degree += 1;
    }
  }

  // 3. Linked GitHub repo-to-source-reel edges (strictly within the same workspace!)
  for (const node of nodes) {
    if (node.docType !== "repo") continue;
    let reelNode = null;
    if (node.sourceReelId) {
      reelNode = nodeByWorkspaceAndSourceId.get(
        `${node.workspace}::${node.sourceReelId}`
      );
    }
    if (!reelNode && node.sourceReel) {
      reelNode = nodeByWorkspaceAndFilename.get(
        `${node.workspace}::${node.sourceReel}`
      );
    }
    if (!reelNode || reelNode.id === node.id) continue;
    const pairKey = `${node.id}->${reelNode.id}::repo_source`;
    if (seenPairs.has(pairKey)) continue;
    seenPairs.add(pairKey);
    links.push({
      source: node.id,
      target: reelNode.id,
      weight: 0.95,
      type: "citation",
      label: "from reel",
      reason: `Extracted from ${reelNode.title || node.sourceReel}`,
    });
    node.degree += 1;
    reelNode.degree += 1;
  }

  // Remove internal citations array bloat from node response payload while keeping clean summary
  const cleanNodes = nodes.map(({ citations: _cits, ...rest }) => rest);

  return {
    workspace: cleanSlug,
    scope_isolated: isIsolated,
    scope: isIsolated ? "workspace" : "all",
    threshold: clampedThreshold,
    nodeCount: cleanNodes.length,
    linkCount: links.length,
    nodes: cleanNodes,
    links,
  };
}

module.exports = {
  buildWorkspaceGraph,
  clampThreshold,
  dotProduct,
  normalizeVector,
};
