// Tells the language of an answer by its small words, so that "Listen" can use a voice for it. Nothing leaves the page.
const SMALL_WORDS = {
  en: "the and of to is that it for with are this was not have be by on from at or which can will you has",
  de: "der die das und ist nicht ein eine zu den mit von auf für im dem des sich auch wird wurde werden sind wie oder bei aus nach vom zum es",
  fr: "le la les et est un une des du dans pour que qui pas sur avec au aux ce cette sont plus par ne vous il elle",
  es: "el la los las y es un una de del que en por con para se no su lo como más son está están",
  it: "il lo la gli le e è un una di del della nella che per con non si sono come più nel alla da i",
  pt: "o a os as e é um uma de do da dos na no que em por com para não se mais são está estão foi mas",
  nl: "de het een en van is dat op te zijn met voor niet die aan er om ook als bij wordt naar",
};
const LANGUAGES = Object.entries(SMALL_WORDS).map(([language, words]) => [
  language,
  new Set(words.split(" ")),
]);

/**
 * @param {string} text - plain text, without Markdown
 * @returns {string|undefined} such as "en". Undefined when the text is too short, or could be another language too
 */
export function textLanguage(text) {
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  const [first, second] = LANGUAGES.map(([language, known]) => ({
    language,
    count: words.filter((word) => known.has(word)).length,
  })).sort((a, b) => b.count - a.count);
  if (first.count < 2 || first.count < second.count * 1.3) return undefined;
  return first.language;
}
