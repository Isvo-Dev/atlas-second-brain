import * as pdfjsLib from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { createQueue } from "./covers/workQueue.mjs";

let workerConfigured = false;
let workerGuardInstalled = false;
let pendingWorkerTerminations = 0;
const MAX_THUMB_CACHE = 400;
// Every PDF opens its own worker, so a full Shelf must not open them all.
const enqueueRender = createQueue(2);
const thumbnailCache = new Map();
const inFlightRenders = new Map();

export function markPdfWorkerTermination() {
  pendingWorkerTerminations += 1;
  setTimeout(() => {
    pendingWorkerTerminations = Math.max(0, pendingWorkerTerminations - 1);
  }, 2500);
}

/**
 * Returns pdfjs-dist configured strictly with the locally bundled worker.
 * Zero external CDN calls.
 */
export function getPdfJs() {
  if (!workerConfigured) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;
    workerConfigured = true;
  }
  if (!workerGuardInstalled && typeof window !== "undefined") {
    workerGuardInstalled = true;
    const isBenignTermination = (raw) =>
      pendingWorkerTerminations > 0 &&
      String(raw || "").includes("Worker was terminated");
    window.addEventListener("unhandledrejection", (event) => {
      const msg = event?.reason?.message || event?.reason || "";
      if (isBenignTermination(msg)) {
        event.preventDefault();
      }
    });
    window.addEventListener("error", (event) => {
      if (isBenignTermination(event?.message || event?.error?.message)) {
        event.preventDefault();
      }
    });
  }
  return pdfjsLib;
}

export function getCachedThumbnail(cacheKey) {
  return thumbnailCache.get(cacheKey) || null;
}

function storeCachedThumbnail(cacheKey, dataUrl) {
  if (thumbnailCache.size >= MAX_THUMB_CACHE) {
    const oldestKey = thumbnailCache.keys().next().value;
    if (oldestKey !== undefined) thumbnailCache.delete(oldestKey);
  }
  thumbnailCache.set(cacheKey, dataUrl);
}

/**
 * Renders page 1 of a local PDF into a bounded JPEG data URL with clean
 * cancellation and shared in-flight deduplication for MacBook Air efficiency.
 * Only a few PDFs render at a time. One that is cancelled while it waits is
 * never opened.
 */
export function subscribePdfThumbnail({
  cacheKey,
  url,
  httpHeaders,
  targetWidth = 260,
  onResult,
}) {
  const cached = thumbnailCache.get(cacheKey);
  if (cached) {
    onResult(cached);
    return () => {};
  }

  let cancelled = false;
  let entry = inFlightRenders.get(cacheKey);

  if (!entry) {
    let aborted = false;
    let activeRenderTask = null;
    let activePdfDoc = null;
    let activeLoadingTask = null;

    const cancel = () => {
      if (aborted) return;
      aborted = true;
      if (!activeLoadingTask) return;
      markPdfWorkerTermination();
      if (activeRenderTask) {
        try {
          activeRenderTask.cancel();
        } catch {}
      }
      if (activePdfDoc) {
        activePdfDoc.destroy().catch(() => {});
      } else if (activeLoadingTask) {
        activeLoadingTask.destroy().catch(() => {});
      }
    };

    const promise = enqueueRender(async () => {
      if (aborted) return null;
      const pdfjs = getPdfJs();
      const loadingTask = pdfjs.getDocument({
        url,
        httpHeaders: httpHeaders || undefined,
        isEvalSupported: false,
        useSystemFonts: true,
      });
      activeLoadingTask = loadingTask;
      loadingTask.promise.catch(() => {});

      let pdfDoc = null;
      try {
        pdfDoc = await loadingTask.promise;
        activePdfDoc = pdfDoc;
        if (aborted) return null;

        const page = await pdfDoc.getPage(1);
        if (aborted) {
          page.cleanup();
          return null;
        }

        const baseViewport = page.getViewport({ scale: 1 });
        const scale = Math.max(
          0.4,
          Math.min(1.6, targetWidth / Math.max(1, baseViewport.width))
        );
        const viewport = page.getViewport({ scale });

        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        const ctx = canvas.getContext("2d", { alpha: false });
        if (!ctx || aborted) {
          page.cleanup();
          return null;
        }

        ctx.fillStyle = "#FDFCF9";
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        const renderTask = page.render({ canvasContext: ctx, viewport });
        activeRenderTask = renderTask;
        renderTask.promise.catch(() => {});
        await renderTask.promise;
        activeRenderTask = null;

        if (aborted) {
          page.cleanup();
          return null;
        }

        const dataUrl = canvas.toDataURL("image/jpeg", 0.86);
        page.cleanup();
        return dataUrl;
      } catch {
        return null;
      } finally {
        activeRenderTask = null;
        try {
          if (pdfDoc) {
            await pdfDoc.destroy();
          } else {
            await loadingTask.destroy();
          }
        } catch {}
        activePdfDoc = null;
        activeLoadingTask = null;
      }
    });

    const wrappedPromise = promise
      .then((result) => {
        if (inFlightRenders.get(cacheKey)?.promise === wrappedPromise) {
          inFlightRenders.delete(cacheKey);
        }
        if (result) storeCachedThumbnail(cacheKey, result);
        return result;
      })
      .catch(() => {
        if (inFlightRenders.get(cacheKey)?.promise === wrappedPromise) {
          inFlightRenders.delete(cacheKey);
        }
        return null;
      });

    entry = {
      promise: wrappedPromise,
      cancel,
      subscribers: 0,
    };
    inFlightRenders.set(cacheKey, entry);
  }

  entry.subscribers += 1;
  const currentEntry = entry;

  currentEntry.promise.then((result) => {
    if (!cancelled) onResult(result);
  });

  return () => {
    cancelled = true;
    currentEntry.subscribers = Math.max(0, currentEntry.subscribers - 1);
    if (currentEntry.subscribers === 0 && !thumbnailCache.has(cacheKey)) {
      if (inFlightRenders.get(cacheKey) === currentEntry) {
        inFlightRenders.delete(cacheKey);
      }
      currentEntry.cancel();
    }
  };
}
