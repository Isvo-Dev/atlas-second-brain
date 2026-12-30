/**
 * How well a passage fits a question. A stored passage holds several paragraphs, and one sentence with the answer is lost among
 * the others. So the paragraphs of the nearest passages that share words with the question are compared too, and a passage
 * counts as much as its best paragraph. The search limit stays the same.
 */

/** Passages that are looked at more closely, and the most paragraphs that are compared: each one takes about a tenth of a second. */
const NEAREST = 10;
const COMPARED = 10;
const SHORTEST = 80;
const LONGEST = 700;

/** The paragraphs of a passage. A heading goes with the text below it, and a long text without breaks is cut between sentences. */
function paragraphsOf(text) {
  const plain = String(text ?? "").replace(
    /^<document_metadata>[\s\S]*?<\/document_metadata>\s*/,
    ""
  );
  const parts = [];
  let part = "";
  const close = () => {
    if (part) parts.push(part);
    part = "";
  };
  for (const paragraph of plain.split(/\n\s*\n/)) {
    const pieces =
      paragraph.length > LONGEST
        ? paragraph.split(/(?<=[.!?。])\s+/)
        : [paragraph];
    for (const piece of pieces) {
      if (part.length + piece.length > LONGEST) close();
      part = [part, piece.trim()].filter(Boolean).join("\n");
    }
    if (part.length >= SHORTEST) close();
  }
  close();
  return parts;
}

// Words of a question that say nothing about its subject. They are rare in a text, so they would seem to tell much.
const FILLERS = new Set(
  "about after also another answer anybody anyone anything away because been before being between both could different does doing done each either else ever every from give gives have having here into just know like made make makes many more most much must need needs never none only other others over please said same says should some somebody someone something such than that their them then there these they thing things this those through today under until very want wants well were what when where whether which while whom whose will with without would your".split(
    " "
  )
);

/** The beginnings of the longer words, so that "deposit" also finds "deposits". */
const wordsOf = (text) =>
  new Set(
    (text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? [])
      .filter((word) => !FILLERS.has(word))
      .map((word) => word.slice(0, 5))
  );

/** The paragraphs that share the most telling words with the question. A word that is everywhere tells little. */
function likeliest(question, paragraphs) {
  const asked = [...wordsOf(question)];
  const held = paragraphs.map(wordsOf);
  const weight = Object.fromEntries(
    asked.map((word) => {
      const count = held.filter((words) => words.has(word)).length;
      return [word, count ? Math.log(paragraphs.length / count) : 0];
    })
  );
  return paragraphs
    .map((paragraph, i) => ({
      paragraph,
      shared: asked.reduce(
        (sum, word) => sum + (held[i].has(word) ? weight[word] : 0),
        0
      ),
    }))
    .filter(({ shared }) => shared > 0)
    .sort((a, b) => b.shared - a.shared)
    .slice(0, COMPARED)
    .map(({ paragraph }) => paragraph);
}

const length = (vector) => Math.hypot(...vector);
const closeness = (a, b) =>
  a.reduce((sum, value, i) => sum + value * b[i], 0) / (length(a) * length(b));

/**
 * @param {string} question
 * @param {{text: string, score: number}[]} passages
 * @param {number[]} queryVector
 * @param {(texts: string[]) => Promise<number[][]>} embed
 * @returns {Promise<number[]>} the new score of each passage, never lower than before
 */
async function scoresByParagraph(question, passages, queryVector, embed) {
  const parts = passages.map(({ text }) => paragraphsOf(text));
  const chosen = likeliest(question, [...new Set(parts.flat())]);
  const scores = passages.map(({ score }) => score);
  if (!chosen.length) return scores;
  const vectors = await embed(chosen);
  return scores.map((score, i) =>
    Math.max(
      score,
      ...chosen.map((paragraph, at) =>
        parts[i].includes(paragraph) ? closeness(queryVector, vectors[at]) : 0
      )
    )
  );
}

module.exports = { NEAREST, paragraphsOf, scoresByParagraph };
