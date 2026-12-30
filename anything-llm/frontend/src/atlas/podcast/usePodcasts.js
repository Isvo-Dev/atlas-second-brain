import { useCallback, useEffect, useRef, useState } from "react";
import AtlasAPI from "../api";

const EVERY_MS = 1000;
const isBusy = ({ status }) =>
  ["checking", "waiting", "working"].includes(status);

/**
 * The podcast episodes that are being added to this workspace. Asks for news only while Atlas works on one.
 * @param {string|null} slug
 * @param {(podcast: object) => void} onAdded - Called once when an episode is ready
 */
export default function usePodcasts(slug, onAdded) {
  const [known, setKnown] = useState({ slug, list: [] });
  const list = known.slug === slug ? known.list : [];
  const working = useRef(new Set());
  const added = useRef(onAdded);
  useEffect(() => {
    added.current = onAdded;
  });

  const refresh = useCallback(async () => {
    if (!slug) return;
    try {
      const { podcasts } = await AtlasAPI.getPodcasts(slug);
      setKnown({ slug, list: podcasts });
    } catch (error) {
      // The next request may work again.
      console.error("Reading the podcasts failed:", error);
      setKnown((old) => ({ ...old }));
    }
  }, [slug]);

  useEffect(() => {
    working.current = new Set();
    refresh();
  }, [refresh]);

  useEffect(() => {
    if (!list.some(isBusy)) return undefined;
    const timer = setTimeout(refresh, EVERY_MS);
    return () => clearTimeout(timer);
  }, [known, refresh]);

  useEffect(() => {
    for (const podcast of list) {
      if (isBusy(podcast)) working.current.add(podcast.id);
      else if (working.current.delete(podcast.id) && podcast.status === "done")
        added.current(podcast);
    }
  }, [known]);

  const change = useCallback(
    async (request) => {
      const answer = await request;
      await refresh();
      return answer;
    },
    [refresh]
  );

  return {
    podcasts: list,
    add: (given) => change(AtlasAPI.addPodcast(slug, given)),
    pick: (id, number) => change(AtlasAPI.pickPodcastEpisode(slug, id, number)),
    start: (id, title) => change(AtlasAPI.startPodcast(slug, id, title)),
    remove: (id) => change(AtlasAPI.removePodcast(slug, id)),
  };
}
