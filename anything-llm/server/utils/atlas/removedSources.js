/**
 * A chat fills up with passages from its earlier answers when a search finds little. Those are copies, saved with the answer. The
 * source may be taken out of the workspace, deleted or replaced since then. So each copy is looked up again before it is reused.
 */

const sourcesOf = (record) => {
  try {
    const { sources } = JSON.parse(record?.response) ?? {};
    return Array.isArray(sources) ? sources : [];
  } catch {
    return [];
  }
};

/**
 * The messages of a chat, for reuse of their passages only: without the passages that the search store does not have any more, in
 * the same words. When the store cannot answer, none is left. The given messages stay as they are.
 * @param {{history: object[], workspace: {slug: string}, VectorDb: object}} given - workspace: where the chat is. A passage that
 *   the general chat took from another workspace is looked up there.
 * @returns {Promise<{response: string}[]>}
 */
async function withoutRemoved({ history = [], workspace, VectorDb }) {
  const placeOf = (source) => source.workspace?.slug ?? workspace.slug;
  const asked = new Map();
  for (const source of history.flatMap(sourcesOf)) {
    if (!source?.id || !source.text) continue;
    const ids = asked.get(placeOf(source)) ?? new Set();
    asked.set(placeOf(source), ids.add(source.id));
  }

  const stored = new Map();
  for (const [slug, ids] of asked) {
    try {
      stored.set(slug, await VectorDb.storedTexts(slug, [...ids]));
    } catch (error) {
      console.error(
        `[Atlas] Earlier passages of ${slug} were not reused, because the search store could not be asked:`,
        error.message
      );
    }
  }
  const isStored = (source) =>
    !!source?.text &&
    stored.get(placeOf(source))?.get(source.id) === source.text;
  return history.map((record) => ({
    response: JSON.stringify({ sources: sourcesOf(record).filter(isStored) }),
  }));
}

module.exports = { withoutRemoved };
