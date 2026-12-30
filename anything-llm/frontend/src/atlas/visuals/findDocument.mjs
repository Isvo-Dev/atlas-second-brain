/** Finds the document that is open in the reader. */

const same = (a, b) =>
  String(a || "").toLowerCase() === String(b || "").toLowerCase();

/**
 * By its id. Without one by its file name, and then only when one document has that name: two notes can share it.
 * @param {{docId: string, filename?: string, originalFilename?: string}[]} documents - of one workspace
 * @param {{docId?: string|null, filename: string}} wanted
 */
export function findDocument(documents, { docId, filename }) {
  if (docId) return documents.find((d) => d.docId === docId) ?? null;
  const named = documents.filter(
    (d) => same(d.filename, filename) || same(d.originalFilename, filename)
  );
  return named.length === 1 ? named[0] : null;
}
