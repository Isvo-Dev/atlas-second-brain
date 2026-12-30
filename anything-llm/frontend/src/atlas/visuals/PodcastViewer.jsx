import React, { useEffect, useMemo, useRef, useState } from "react";
import { useAtlas } from "../AtlasContext";
import { clock, lineAt, readEpisode } from "../podcast/podcastText.mjs";
import { useSavedText } from "./SavedArticle";
import "../podcast/podcast.css";

/** The saved text belongs to the document of the search index, which has a file name of its own. */
function useEpisodeText(workspaceSlug, filename) {
  const { docsMetaBySlug } = useAtlas();
  const meta = docsMetaBySlug?.[workspaceSlug];
  const doc = meta?.documents?.find((d) => d.filename === filename);
  const saved = doc?.docpath?.split("/").pop();
  const { loading, source } = useSavedText(
    workspaceSlug,
    saved,
    Boolean(saved)
  );
  return { loading: saved ? loading : Boolean(meta?.loading), source };
}

/**
 * Plays a recording and shows its text. Every time is a button that jumps there.
 * @param {number|null} props.moment - The second that an answer was taken from
 */
export default function PodcastViewer({
  originalUrl,
  workspaceSlug,
  filename,
  moment = null,
}) {
  const audioRef = useRef(null);
  const currentRef = useRef(null);
  const [second, setSecond] = useState(moment ?? 0);
  const [failed, setFailed] = useState(false);
  const { loading, source } = useEpisodeText(workspaceSlug, filename);
  const sections = useMemo(
    () => (source ? readEpisode(source.text) : []),
    [source]
  );

  const seek = (to) => {
    setSecond(to);
    if (audioRef.current) audioRef.current.currentTime = to;
  };

  // The same episode can be open already when another answer points to it.
  useEffect(() => {
    if (moment === null) return;
    if (audioRef.current?.readyState > 0) seek(moment);
    else setSecond(moment);
  }, [moment]);

  useEffect(() => {
    if (moment !== null)
      currentRef.current?.scrollIntoView({ block: "center" });
  }, [moment, sections]);

  const play = (seconds) => {
    seek(seconds);
    audioRef.current?.play().catch(() => {});
  };

  return (
    <div className="av-podcast" data-testid="atlas-podcast-reader">
      {failed ? (
        <p role="alert">
          This recording cannot be played here. Its text is below.
        </p>
      ) : (
        <audio
          ref={audioRef}
          src={originalUrl}
          controls
          preload="metadata"
          onLoadedMetadata={() => moment !== null && seek(moment)}
          onTimeUpdate={(e) => setSecond(e.currentTarget.currentTime)}
          onError={() => setFailed(true)}
        />
      )}
      {loading && <div className="av-skeleton" style={{ height: 340 }} />}
      {!loading && !source && (
        <p className="atlas-help">There is no text for this recording.</p>
      )}
      {sections.map(({ title, isTranscript, lines }, index) => {
        const current = isTranscript ? lineAt(lines, second) : -1;
        return (
          <section key={index}>
            {title && <h3>{title}</h3>}
            {lines.map(({ seconds, text }, i) => (
              <p
                key={i}
                ref={i === current ? currentRef : undefined}
                className="av-podcast-line"
                aria-current={i === current ? "true" : undefined}
              >
                {seconds !== null && (
                  <button
                    type="button"
                    onClick={() => play(seconds)}
                    aria-label={`Play from ${clock(seconds)}`}
                  >
                    {clock(seconds)}
                  </button>
                )}
                <span dir="auto">{text}</span>
              </p>
            ))}
          </section>
        );
      })}
    </div>
  );
}
