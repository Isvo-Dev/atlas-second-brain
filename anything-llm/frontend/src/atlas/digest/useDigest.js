import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import DigestAPI from "./digestApi";
import { isBusy } from "./digestText.mjs";

const EVERY_MS = 1500;
/** A summary was asked for, so the line under the bar looks again. */
export const DIGEST_EVENT = "atlas:digest";
export const tellDigests = () =>
  window.dispatchEvent(new CustomEvent(DIGEST_EVENT));

/**
 * The summary of one source. While Atlas reads, it asks for news.
 * @returns {{digest: object|null, error: string, start: (again?: boolean) => void, stop: () => void}}
 */
export function useDigest(slug, filename, docId) {
  const source = useMemo(() => ({ filename, docId }), [filename, docId]);
  const [known, setKnown] = useState({ source: null, digest: null });
  const [error, setError] = useState("");
  const latest = useRef(source);
  useEffect(() => {
    latest.current = source;
  }, [source]);
  const digest = known.source === source ? known.digest : null;

  const take = useCallback(
    async (request) => {
      try {
        const digest = await request;
        if (latest.current !== source) return;
        setError("");
        setKnown({ source, digest });
      } catch (failure) {
        if (latest.current !== source) return;
        if (failure.status !== 404) setError(failure.message);
        // A new object, so that the next look is planned.
        setKnown((old) => ({ ...old }));
      }
    },
    [source]
  );

  useEffect(() => {
    setError("");
    if (slug && (filename || docId)) take(DigestAPI.get(slug, source));
  }, [slug, source, take]);

  useEffect(() => {
    if (!isBusy(digest?.state)) return undefined;
    const timer = setTimeout(() => take(DigestAPI.get(slug, source)), EVERY_MS);
    return () => clearTimeout(timer);
  }, [known, slug, source, take]);

  const change = (request) => take(request).then(tellDigests);
  return {
    digest,
    error,
    start: (again = false) => change(DigestAPI.start(slug, source, again)),
    stop: () => change(DigestAPI.stop(slug, source)),
  };
}

/**
 * What Atlas adds or summarises now in this workspace.
 * @param {() => void} onAdded - called when a link became a source
 */
export function useDigests(slug, onAdded) {
  const [known, setKnown] = useState({ slug, list: [] });
  const list = known.slug === slug ? known.list : [];
  const added = useRef(onAdded);
  const links = useRef(new Set());
  useEffect(() => {
    added.current = onAdded;
  });

  const refresh = useCallback(async () => {
    if (!slug) return;
    try {
      const { digests } = await DigestAPI.list(slug);
      const now = new Set(
        digests.filter(({ status }) => status === "adding").map(({ id }) => id)
      );
      const gone = [...links.current].some((id) => !now.has(id));
      links.current = now;
      setKnown({ slug, list: digests });
      if (gone) added.current();
    } catch (error) {
      console.error("Reading the summaries failed:", error);
      setKnown((old) => ({ ...old }));
    }
  }, [slug]);

  useEffect(() => {
    links.current = new Set();
    refresh();
    window.addEventListener(DIGEST_EVENT, refresh);
    return () => window.removeEventListener(DIGEST_EVENT, refresh);
  }, [refresh]);

  useEffect(() => {
    if (!list.some(({ status }) => isBusy(status))) return undefined;
    const timer = setTimeout(refresh, EVERY_MS);
    return () => clearTimeout(timer);
  }, [known, refresh]);

  return {
    digests: list,
    addLink: async (url) => {
      await DigestAPI.addLink(slug, url);
      await refresh();
    },
    start: async (docpath) => {
      await DigestAPI.start(slug, { docpath });
      await refresh();
    },
    remove: async (item) => {
      if (item.id) await DigestAPI.removeLink(slug, item.id);
      else await DigestAPI.stop(slug, { docpath: item.docpath });
      await refresh();
    },
  };
}
