/**
 * Extracts physical page number and original filename from a citation
 * chunks so clicking a citation jumps straight to the matching page in AtlasPdfDrawer.
 */

// Only markers written when a file was read say where a passage stands. A page
// the text merely talks about ("see page 14") is not the passage's page.
const PAGE_PATTERNS = [
  /<!--\s*page:\s*(\d+)\s*-->/i,
  /\|\s*physical\s+page\s+(\d+)\s*\]/i,
];
const PAGE_ADDRESS = /#page=(\d+)\b/i;

/**
 * Extract the first positive page number marked in text or metadata.
 * @param {string} text
 * @returns {number|null}
 */
export function extractPageNumber(text, patterns = PAGE_PATTERNS) {
  if (!text || typeof text !== "string") return null;
  for (const regex of patterns) {
    const match = text.match(regex);
    if (match && match[1]) {
      const parsed = parseInt(match[1], 10);
      if (Number.isFinite(parsed) && parsed >= 1) return parsed;
    }
  }
  return null;
}

/**
 * First and last page a passage covers. A passage often runs over several
 * pages: the text before its first marker still belongs to the page before.
 * @param {string} text
 * @returns {{ first: number, last: number }|null}
 */
export function extractPageRange(text) {
  if (typeof text !== "string") return null;
  const body = text.replace(
    /<document_metadata>[\s\S]*?<\/document_metadata>/gi,
    ""
  );
  const markers = [...body.matchAll(/<!--\s*page:\s*(\d+)\s*-->/gi)];
  if (markers.length === 0) {
    const page = extractPageNumber(body);
    return page === null ? null : { first: page, last: page };
  }

  const pages = [];
  const firstMarked = Number(markers[0][1]);
  if (body.slice(0, markers[0].index).trim()) pages.push(firstMarked - 1);
  markers.forEach((marker, i) => {
    const end = markers[i + 1]?.index ?? body.length;
    if (body.slice(marker.index + marker[0].length, end).trim())
      pages.push(Number(marker[1]));
  });
  const known = pages.filter((page) => page >= 1);
  if (known.length === 0) return null;
  return { first: Math.min(...known), last: Math.max(...known) };
}

/**
 * Strip the trailing `-<uuid>.json` or `.json` suffix to recover a cleaner stem.
 * @param {string} raw
 * @returns {string}
 */
export function normalizeSourceFilename(raw) {
  if (!raw || typeof raw !== "string") return "";
  let name = raw.trim();
  // Drop directory prefix if present
  const slashIdx = Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\"));
  if (slashIdx >= 0) name = name.slice(slashIdx + 1);
  // Strip the parsed document suffix: foo.pdf-a1b2c3d4-...json
  name = name.replace(
    /-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$/i,
    ""
  );
  // Strip standalone .json if preceded by another extension like .pdf.json or .md.json
  if (/\.(pdf|md|txt|mp4|webm|mov|docx|pptx|xlsx|html)\.json$/i.test(name)) {
    name = name.replace(/\.json$/i, "");
  }
  return name;
}

/**
 * Resolve a combined citation source ({ title, chunks }) against workspace documents-meta.
 * @param {{ title?: string, text?: string, chunkSource?: string, chunks?: Array<{ text?: string, chunkSource?: string }> }} source
 * @param {Array<object>} workspaceDocsMeta
 * @returns {{ filename: string, pageNumber: number, lastPage: number, hasExplicitPage: boolean, moment: number|null, passage: string|null, displayName: string, doc: object|null }}
 *   moment: the second of a recording at which the answer is said
 *   passage: the sentence of an article that the answer comes from
 */
export function extractCitationTarget(source, workspaceDocsMeta = []) {
  const chunks = Array.isArray(source?.chunks)
    ? source.chunks
    : source?.text
      ? [{ text: source.text, chunkSource: source.chunkSource }]
      : [];

  let pageNumber = null;
  let lastPage = null;
  // The server looked up the page with the fact. Older answers have only the markers in their passages.
  const known = chunks.find((chunk) => chunk?.pages)?.pages;
  if (known) {
    pageNumber = known.first;
    lastPage = known.last;
  }
  // It looked and was not certain. Then no page is named, also not a guessed one.
  const uncertain = !known && chunks.some((chunk) => chunk?.pages === null);
  for (const chunk of known || uncertain ? [] : chunks) {
    const range = extractPageRange(chunk?.text);
    pageNumber =
      range?.first ??
      extractPageNumber(chunk?.chunkSource, [...PAGE_PATTERNS, PAGE_ADDRESS]);
    lastPage = range?.last ?? pageNumber;
    if (pageNumber !== null) break;
  }
  if (pageNumber === null && !uncertain) {
    pageNumber = extractPageNumber(source?.title);
    lastPage = pageNumber;
  }

  const rawTitle = source?.title || "";
  const rawChunkSource = chunks[0]?.chunkSource || source?.chunkSource || "";
  const cleanedTitle = normalizeSourceFilename(rawTitle);
  const cleanedChunk = normalizeSourceFilename(
    rawChunkSource.replace(/^[a-z0-9_-]+:\/\//i, "")
  );

  let matchedFilename = null;
  let matchedDisplayName = null;
  let matchedDoc = null;
  if (Array.isArray(workspaceDocsMeta) && workspaceDocsMeta.length > 0) {
    const candidates = [rawTitle, cleanedTitle, cleanedChunk]
      .filter(Boolean)
      .map((s) => s.toLowerCase());

    const found = workspaceDocsMeta.find((doc) => {
      const fields = [
        doc?.originalFilename,
        doc?.filename,
        doc?.title,
        doc?.storedTitle,
        normalizeSourceFilename(doc?.filename),
        normalizeSourceFilename(doc?.title),
      ]
        .filter(Boolean)
        .map((s) => String(s).toLowerCase());
      return candidates.some((c) => fields.includes(c));
    });

    if (found) {
      matchedDoc = found;
      matchedFilename = found.filename || found.originalFilename || found.title;
      matchedDisplayName = found.originalFilename || found.title || null;
    } else {
      // Partial stem match fallback (e.g. "report.md" -> "report.pdf")
      const stem = cleanedTitle.replace(/\.[^.]+$/, "").toLowerCase();
      if (stem && stem.length >= 3) {
        const stemFound = workspaceDocsMeta.find((doc) => {
          const orig = String(
            doc?.originalFilename || doc?.filename || ""
          ).toLowerCase();
          return orig && orig.replace(/\.[^.]+$/, "") === stem;
        });
        if (stemFound) {
          matchedDoc = stemFound;
          matchedFilename =
            stemFound.filename || stemFound.originalFilename || stemFound.title;
          matchedDisplayName =
            stemFound.originalFilename || stemFound.title || null;
        }
      }
    }
  }

  const filename = matchedFilename || cleanedTitle || rawTitle || cleanedChunk;
  return {
    filename,
    pageNumber: pageNumber ?? 1,
    lastPage: lastPage ?? pageNumber ?? 1,
    hasExplicitPage: pageNumber !== null,
    moment:
      chunks.find((chunk) => Number.isFinite(chunk?.moment))?.moment ?? null,
    passage: chunks.find((chunk) => chunk?.passage)?.passage ?? null,
    displayName: matchedDisplayName || cleanedTitle || rawTitle || filename,
    doc: matchedDoc,
  };
}
