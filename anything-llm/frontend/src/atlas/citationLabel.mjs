// How the sources under an answer are named.
import { clock } from "./podcast/podcastText.mjs";

export const MAX_CITATIONS = 4;

// Each source once: the passages of one file are joined under its title, with
// the first page that is really known.
export function mergeCitations(entries) {
  const byFile = new Map();
  for (const { source, target, title } of entries) {
    const file = String(target?.filename || title).toLowerCase();
    const key = `${source?.workspace?.slug ?? ""}/${file}`;
    const seen = byFile.get(key);
    if (!seen) {
      byFile.set(key, { source, target, title });
      continue;
    }
    seen.source = {
      ...seen.source,
      chunks: [...(seen.source.chunks ?? []), ...(source.chunks ?? [])],
      references: (seen.source.references ?? 1) + (source.references ?? 1),
    };
    if (!seen.target?.hasExplicitPage && target?.hasExplicitPage)
      seen.target = target;
  }
  return [...byFile.values()];
}

// The page, or the time in a recording, is shown and announced only when it is known.
export function citationText({
  title,
  hasExplicitPage,
  pageNumber,
  lastPage = pageNumber,
  moment = null,
  workspace = null,
}) {
  if (workspace) title = `${title} in ${workspace.name}`;
  if (moment !== null)
    return { page: clock(moment), name: `Open ${title} at ${clock(moment)}` };
  if (!hasExplicitPage) return { page: null, name: `Open ${title}` };
  if (lastPage > pageNumber)
    return {
      page: `pp. ${pageNumber}\u2013${lastPage}`,
      name: `Open ${title}, pages ${pageNumber} to ${lastPage}`,
    };
  return {
    page: `p. ${pageNumber}`,
    name: `Open ${title} at page ${pageNumber}`,
  };
}
