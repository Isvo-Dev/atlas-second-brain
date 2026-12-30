/** Addresses that sites use only for such a check. */
const CHECK_ADDRESSES =
  /\/verify_human\b|\/cdn-cgi\/challenge|google\.[a-z.]+\/sorry\/|captcha-delivery\.com\/|\/errors\/validateCaptcha|_Incapsula_Resource/i;
/** Marks that common checks leave in their page. */
const CHECK_MARKS =
  /_cf_chl_opt|captcha-delivery\.com\/captcha|id="px-captcha"|_Incapsula_Resource/i;
const CHECK_WORDS =
  /\b(verify(ing)? (that )?you('re| are) (a )?human|human verification|(prove|confirm|make sure) (that )?you('re| are) (a human|human|not a (ro)?bot)|are you a (robot|human)\b|i'?m not a robot|checking (if the site connection is secure|your browser)|press (&|and) hold to confirm|unusual traffic from your (computer )?network|complete the (security check|captcha)|enable javascript and cookies to continue)/i;
/** What stands above such a check, and nothing else in that line. */
const CHECK_TITLE =
  /^\W*(just a moment|one moment,? please|attention required|human verification|security check|robot check|captcha|verify(ing)? (that )?you('re| are) (a )?human|are you a (robot|human)|checking your browser)\W*$/i;
/** With one of these, a site refuses or slows down a visitor. */
const REFUSING = [401, 403, 429, 503];
/** A real page can be about such checks, but then it has more to say. */
const SHORT = 1200;

/** The title of a page without the name of the site, or its first heading. */
function titleOf(html) {
  const inside = (tag) =>
    new RegExp(`<${tag}[^>]*>([^<]*)`, "i").exec(html)?.[1].trim();
  return (inside("title") || inside("h1") || "").split(/\s[|–—-]\s/)[0];
}

/**
 * Whether a site shows a check for human visitors instead of the page. Atlas
 * reports that and never tries to pass the check. Many short pages only talk
 * about such checks, so words count only when the site refused the visit or
 * when the page has nothing but the check as its title.
 * @param {{content: string, html?: string, addresses?: string[], status?: number}} page
 */
function asksForHuman({ content, html = "", addresses = [], status }) {
  if (CHECK_ADDRESSES.test(addresses.at(-1) ?? "")) return true;
  const letters = content.match(/\p{L}/gu) ?? [];
  if (letters.length > SHORT) return false;
  if (CHECK_MARKS.test(html)) return true;
  const plain = (text) => text.replaceAll("’", "'");
  if (CHECK_TITLE.test(plain(titleOf(html)))) return true;
  return REFUSING.includes(status) && CHECK_WORDS.test(plain(content));
}

module.exports = { asksForHuman };
