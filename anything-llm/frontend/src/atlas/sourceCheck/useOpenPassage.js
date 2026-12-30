import { useCallback } from "react";
import showToast from "@/utils/toast";
import { useAtlas } from "../AtlasContext";

/**
 * Opens a source of the check in the reader, at the passage.
 * @param {string} slug - the workspace of the report
 * @param {{docId?: string, filename: string}} [report] - the saved report, for the way back
 */
export function useOpenPassage(slug, report) {
  const { openPdfPage, refreshWorkspaceDocsMeta } = useAtlas();
  const getDocs = useCallback(
    () => refreshWorkspaceDocsMeta(slug),
    [refreshWorkspaceDocsMeta, slug]
  );
  const openPassage = useCallback(
    async (docId, passage) => {
      const doc = (await getDocs()).find((d) => d.docId === docId);
      if (!doc) {
        showToast("This source is no longer in the workspace.", "info");
        return;
      }
      openPdfPage(slug, doc.filename, passage?.page ?? 1, {
        docId,
        passage: passage?.words,
        second: passage?.second,
        report,
      });
    },
    [getDocs, openPdfPage, slug, report]
  );
  return { getDocs, openPassage };
}
