/**
 * Two sources can say different things. Without this rule a small model picks one of them, or invents a reason why one of them
 * is right. The rule goes along with every question that has more than one text, whatever instructions the workspace has.
 */
const RULE =
  "If the sources disagree, say so, give what each source says together with its title, and do not choose between them. Name a source by its title or author, never by its context number. Give no reason that is in no source.";

function withDisagreeRule(systemPrompt, contextTexts = []) {
  return contextTexts.length > 1
    ? [systemPrompt, RULE].filter(Boolean).join("\n\n")
    : systemPrompt;
}

module.exports = { RULE, withDisagreeRule };
