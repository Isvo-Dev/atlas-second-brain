/**
 * What Atlas is doing for a question, sent to the chat page while it waits.
 * Only steps that really happen are reported, and only their numbers: no title
 * and no text of a source.
 */
const isCount = (count) => Number.isInteger(count) && count > 0;

/** @returns {object|null} null when there is nothing to search */
function searching(uuid, sources) {
  if (!isCount(sources)) return null;
  return { uuid, type: "answerProgress", step: "searching", sources };
}

/**
 * @param {{passages: number, whole: number}} given - what the model gets: found passages, and sources given in full
 * @returns {object|null} null when the model gets no sources
 */
function reading(uuid, { passages, whole }) {
  if (!isCount(passages) && !isCount(whole)) return null;
  return { uuid, type: "answerProgress", step: "reading", passages, whole };
}

/** The question rests on its picture alone. */
const readingPicture = (uuid) => ({
  uuid,
  type: "answerProgress",
  step: "picture",
});

module.exports = { searching, reading, readingPicture };
