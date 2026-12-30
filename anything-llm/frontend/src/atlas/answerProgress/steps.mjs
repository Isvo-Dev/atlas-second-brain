/**
 * The steps the server reports while it answers. No "@/" imports here, so node
 * can test it directly.
 */
export const isProgress = (event) => event?.type === "answerProgress";

const count = (number, word) => `${number} ${word}${number === 1 ? "" : "s"}`;

const WORDS = {
  searching: ({ sources }, done) =>
    `${done ? "Searched" : "Searching"} ${count(sources, "source")}`,
  reading: ({ passages, whole }) =>
    `Reading ${[
      passages > 0 && count(passages, "passage"),
      whole > 0 && count(whole, "whole source"),
    ]
      .filter(Boolean)
      .join(" and ")}`,
  picture: () => "Reading the picture",
};

/** @returns {{text: string, done: boolean}[]} */
export function stepsOf(events) {
  const known = events.filter(({ step }) => Object.hasOwn(WORDS, step));
  return known.map((event, i) => {
    const done = i < known.length - 1;
    return { text: WORDS[event.step](event, done), done };
  });
}
