const MIN_LETTERS = 20;
const MIN_COMMON_WORDS = 20;

// Written in more than one script, so the script says nothing.
const SEVERAL_SCRIPTS = new Set(
  "az bs kk ku mn ms pa sd sr tg tk ug uz".split(" ")
);
const SCRIPTS_OF = {
  Hans: ["Han"],
  Hant: ["Han"],
  Jpan: ["Han", "Hiragana", "Katakana"],
  Kore: ["Hangul", "Han"],
};
// Very common words, to tell languages in the same script apart.
const COMMON_WORDS = Object.entries({
  en: "the and is of to that it you this with for are was",
  de: "der die und ist das nicht ein eine ich sie mit auf wir",
  fr: "le les et est des une que pas vous nous pour dans qui",
  es: "el los y es que una por con para las del como pero",
  it: "il di che è una per non sono della con gli questo ma",
  pt: "o os e é que uma não para com você isso mais do",
  nl: "de het een en is van dat niet je we op zijn voor",
}).map(([language, words]) => [language, new Set(words.split(" "))]);

/**
 * Checks that captions are written in the language of the track that was
 * chosen. YouTube's reply does not name its language, so the text itself is
 * the only proof. It finds another script, and a clear case of another common
 * European language. When in doubt it says nothing.
 * @param {string} text
 * @param {string|null} languageCode - of the chosen track
 * @returns {string|null} what the text looks like, or null when it is fine
 */
function otherLanguageIn(text, languageCode) {
  let locale;
  try {
    locale = new Intl.Locale(String(languageCode).replaceAll("_", "-"));
  } catch {
    return null;
  }
  const { language, script } = locale.maximize();
  const letters = String(text).match(/\p{L}/gu) ?? [];
  if (letters.length < MIN_LETTERS || !script) return null;

  if (locale.script || !SEVERAL_SCRIPTS.has(language)) {
    const names = SCRIPTS_OF[script] ?? [script];
    let inScript;
    try {
      inScript = new RegExp(
        `[${names.map((name) => `\\p{Script=${name}}`).join("")}]`,
        "u"
      );
    } catch {
      return null;
    }
    const share = letters.filter((l) => inScript.test(l)).length;
    if (share / letters.length < 0.1)
      return `it has almost no ${new Intl.DisplayNames("en", { type: "script" }).of(script)} letters`;
  }

  const words =
    String(text)
      .toLowerCase()
      .match(/\p{L}+/gu) ?? [];
  const counts = new Map(
    COMMON_WORDS.map(([code, common]) => [
      code,
      words.filter((word) => common.has(word)).length,
    ])
  );
  const [best, hits] = [...counts].sort((a, b) => b[1] - a[1])[0];
  if (
    counts.has(language) &&
    best !== language &&
    hits >= MIN_COMMON_WORDS &&
    hits > 3 * counts.get(language)
  )
    return `it looks like ${new Intl.DisplayNames("en", { type: "language" }).of(best)}`;
  return null;
}

module.exports = { otherLanguageIn };
