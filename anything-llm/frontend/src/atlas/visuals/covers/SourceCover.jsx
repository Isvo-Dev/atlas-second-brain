import React, { memo, useEffect, useRef, useState } from "react";
import { isOwnAddress } from "@/utils/ownAddress.mjs";
import { getCachedThumbnail, subscribePdfThumbnail } from "../pdfWorker";
import { atlasFetchHeaders, cleanPreviewSnippet } from "../utils";
import { COVER_BOX } from "./coverArt.mjs";

const canWatch = () => typeof IntersectionObserver !== "undefined";

// True while the cover is on the screen or a little above or below it.
function useNearScreen(hostRef) {
  const [near, setNear] = useState(() => !canWatch());
  useEffect(() => {
    const el = hostRef.current;
    if (!el || !canWatch()) return undefined;
    const observer = new IntersectionObserver(
      (entries) => setNear(entries[entries.length - 1].isIntersecting),
      // The margin only counts for the element that scrolls.
      { root: el.closest(".av-shelf-scroll"), rootMargin: "300px 0px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [hostRef]);
  return near;
}

// The first page of a PDF as an image. Null until it is ready, and for good
// when the file cannot be read.
function usePdfPage(doc, near) {
  const cacheKey = `${doc.docId}:${doc.sha256 || doc.originalFilename}`;
  const url = doc.docType === "pdf" ? doc.originalUrl : null;
  const [page, setPage] = useState(() =>
    url ? getCachedThumbnail(cacheKey) : null
  );
  const [failed, setFailed] = useState(false);
  const wanted = Boolean(url && near && !page && !failed);

  // A page that is scrolled away before its turn is not drawn at all.
  useEffect(() => {
    if (!wanted) return undefined;
    return subscribePdfThumbnail({
      cacheKey,
      url,
      httpHeaders: atlasFetchHeaders(),
      targetWidth: 320,
      onResult: (result) => (result ? setPage(result) : setFailed(true)),
    });
  }, [wanted, cacheKey, url]);
  return page;
}

function imageOf(doc) {
  let address = null;
  if (doc.docType === "video") address = doc.thumbnailUrl;
  if (doc.docType === "screenshot")
    address = doc.thumbnailUrl || doc.originalUrl;
  return address && isOwnAddress(address) ? address : null;
}

function DrawnCover({ doc, title, art }) {
  if (doc.docType === "note") {
    return (
      <span className="av-cover-page" data-ruling={art.motif} dir="auto">
        <span className="av-cover-words">
          {cleanPreviewSnippet(doc.excerpt) || title}
        </span>
      </span>
    );
  }
  return (
    <>
      <span className="av-cover-name" dir="auto">
        {title}
      </span>
      <svg
        className="av-cover-motif"
        viewBox={`0 0 ${COVER_BOX.width} ${COVER_BOX.height}`}
        preserveAspectRatio="xMidYMax slice"
      >
        {art.shapes.map(({ el: Shape, mark, ...size }, i) => (
          <Shape
            key={i}
            className={mark ? "av-cover-mark" : undefined}
            {...size}
          />
        ))}
      </svg>
    </>
  );
}

/**
 * The cover of one source: its picture when there is one, otherwise a cover
 * drawn from its type and title (`art`, from coverArt). The drawn cover is
 * always there, so a picture that is late or broken leaves no gap. It is not
 * drawn again while someone types in the search.
 */
export const SourceCover = memo(function SourceCover({ doc, title, art }) {
  const hostRef = useRef(null);
  const near = useNearScreen(hostRef);
  const page = usePdfPage(doc, near);
  const [image, setImage] = useState("waiting");
  const src = page || imageOf(doc);
  const ready = image === "ready";

  return (
    <span
      ref={hostRef}
      className="av-cover"
      style={{
        "--cover-paper": art.tone.paper,
        "--cover-ink": art.tone.ink,
        "--cover-mark": art.tone.mark,
      }}
      aria-hidden="true"
    >
      <DrawnCover doc={doc} title={title} art={art} />
      {src && image !== "failed" && (near || ready) && (
        <img
          className={`av-cover-picture${ready ? " av-cover-picture-ready" : ""}`}
          src={src}
          alt=""
          decoding="async"
          draggable={false}
          onLoad={() => setImage("ready")}
          onError={() => setImage("failed")}
        />
      )}
    </span>
  );
});
