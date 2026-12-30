// The whole saved text of a source that has no original file, such as an
// article added by link.
import React, { useEffect, useMemo, useRef, useState } from "react";
import markdownIt from "markdown-it";
import DOMPurify from "@/utils/chat/purify";
import { atlasFetchHeaders, buildSavedTextUrl } from "./utils";
import { markPassage } from "./passageMark.mjs";
import "./article.css";

const isWebAddress = (address) => /^https?:\/\//i.test(address || "");

/** The name of the site, eg: "example.com", or "" without an address. */
export const siteOf = (address) =>
  isWebAddress(address) ? new URL(address).hostname.replace(/^www\./, "") : "";

/** A date as the page stated it: a year, a month or a day, eg: "5 Mar 2024". */
export function dateText(published) {
  const [year, month, day] = published.slice(0, 10).split("-").map(Number);
  return new Intl.DateTimeFormat("en-GB", {
    year: "numeric",
    ...(month && { month: "short" }),
    ...(day && { day: "numeric" }),
  }).format(new Date(year, (month || 1) - 1, day || 1));
}

// The page was written by a stranger. No HTML of its own, no pictures, which
// would tell the site that someone is reading, and links only to the web.
const markdown = markdownIt({ html: false });
markdown.renderer.rules.image = () => "";
markdown.renderer.rules.link_open = (tokens, index) => {
  const address = tokens[index].attrGet("href");
  if (!isWebAddress(address)) return "<a>";
  return `<a href="${markdown.utils.escapeHtml(address)}" target="_blank" rel="noopener noreferrer">`;
};

/**
 * Asks the server for the saved text of a file in this workspace. `docId` decides when it is given.
 * @returns {{loading: boolean, source: null | {title: string, text: string, webAddress: string|null}}}
 */
export function useSavedText(workspaceSlug, filename, wanted, docId) {
  const url = wanted ? buildSavedTextUrl(workspaceSlug, filename, docId) : "";
  const [answer, setAnswer] = useState({ url: "", source: null });
  useEffect(() => {
    if (!url) return undefined;
    const controller = new AbortController();
    fetch(url, { headers: atlasFetchHeaders(), signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .catch(() => null)
      .then((source) => {
        if (controller.signal.aborted) return;
        if (source && !isWebAddress(source.webAddress))
          source.webAddress = null;
        setAnswer({ url, source });
      });
    return () => controller.abort();
  }, [url]);
  // An answer about another file is no answer.
  if (answer.url !== url) return { loading: true, source: null };
  return { loading: false, source: answer.source };
}

export function SavedArticle({ text, passage = "" }) {
  const ref = useRef(null);
  const html = useMemo(() => DOMPurify.sanitize(markdown.render(text)), [text]);
  useEffect(() => markPassage(ref.current, passage), [html, passage]);
  return (
    <article
      ref={ref}
      className="av-article"
      dir="auto"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
