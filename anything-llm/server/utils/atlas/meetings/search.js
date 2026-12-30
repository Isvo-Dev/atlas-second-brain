/** Finds lines of meetings by meaning and by words. It only ever sees the meetings it is given. */
const { scoreLines, stems } = require("./words");

/** The meaning of a line needs the line before it: "Yes, by Friday." says little alone. */
const withContext = (lines, i) =>
  `${lines[i - 1] ? `${lines[i - 1].text} ` : ""}${lines[i].text}`;

const BATCH = 64;

/** One vector for each line, or null when the search model does not answer. Words alone still find much. */
async function vectorsOf(lines, embed) {
  try {
    const all = [];
    for (let from = 0; from < lines.length; from += BATCH) {
      const texts = lines
        .slice(from, from + BATCH)
        .map((_line, i) => withContext(lines, from + i));
      const vectors = await embed(texts);
      if (vectors?.length !== texts.length) return null;
      all.push(...vectors.map((v) => v.map((x) => Math.round(x * 1e4) / 1e4)));
    }
    return all;
  } catch (error) {
    console.error("[Atlas] Meetings, search by meaning:", error.message);
    return null;
  }
}

function likeness(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let [dot, one, two] = [0, 0, 0];
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    one += a[i] * a[i];
    two += b[i] * b[i];
  }
  return one && two ? dot / Math.sqrt(one * two) : 0;
}

/**
 * The lines that fit a query, best first.
 * @param {{meeting: object, vectors: number[][]|null}[]} places
 * @param {{text: string, vector: number[]|null}} query
 * @returns {{meeting: object, line: number, words: number, meaning: number, score: number}[]}
 */
function rank(places, { text, vector }) {
  const all = places.flatMap(({ meeting, vectors }) =>
    meeting.lines.map((_line, line) => ({
      meeting,
      line,
      meaning: vector ? likeness(vector, vectors?.[line]) : 0,
    }))
  );
  const words = scoreLines(
    stems(text),
    all.map(
      ({ meeting, line }) =>
        `${meeting.lines[line].who ?? ""} ${meeting.lines[line].text}`
    )
  );
  all.forEach((one, i) => (one.words = words[i]));
  // Two orders come together by place, because their scores cannot be compared.
  for (const key of ["words", "meaning"])
    [...all]
      .sort((a, b) => b[key] - a[key])
      .forEach((one, place) => {
        one.score = (one.score ?? 0) + (one[key] > 0 ? 1 / (20 + place) : 0);
      });
  return all.filter(({ score }) => score > 0).sort((a, b) => b.score - a.score);
}

module.exports = { likeness, rank, vectorsOf };
