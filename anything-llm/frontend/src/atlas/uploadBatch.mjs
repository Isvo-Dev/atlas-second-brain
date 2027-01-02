/**
 * Upload files one after the other. A file that fails is noted and the rest
 * still go up.
 * @param {{name: string}[]} files
 * @param {(file: object) => Promise<object>} uploadOne
 * @param {(progress: string) => void} [onProgress] - gets "2 of 5" as each file starts
 * @returns {Promise<{added: number, failed: {name: string, reason: string}[], partly: {name: string, reason: string}[]}>}
 *   `partly` lists files that were added although some pages have no text
 */
export async function uploadBatch(files, uploadOne, onProgress = () => {}) {
  const failed = [];
  const partly = [];
  for (const [index, file] of files.entries()) {
    onProgress(`${index + 1} of ${files.length}`);
    try {
      const result = await uploadOne(file);
      // The server keeps the file even when it could not index it.
      if (result?.embedded === false)
        failed.push({
          name: file.name,
          reason: result.readNotice || "saved, but Atlas cannot search it",
        });
      else if (result?.readNotice)
        partly.push({ name: file.name, reason: result.readNotice });
    } catch (error) {
      console.error(`Upload of ${file.name} failed:`, error);
      failed.push({
        name: file.name,
        reason: error?.data?.readNotice || "could not be added",
      });
    }
  }
  return { added: files.length - failed.length, failed, partly };
}

/** What was saved for a workspace that is not there is in no list, so a person has to hear of it. */
export function withoutWorkspace(res) {
  const names = [
    ...new Set(
      (res?.embedResults ?? [])
        .filter((one) => one.noWorkspace)
        .map((one) => one.workspace)
    ),
  ];
  if (!names.length) return null;
  return `The files are saved on this computer, but you cannot see them yet: no workspace is called ${names.join(" or ")}. Create a workspace with that name.`;
}

/** The message after a check of the watched folders. `ok` is false when a file needs a look. */
export function describeScan(res) {
  const count = res?.embeddedCount ?? res?.ingested_count ?? 0;
  const results = res?.embedResults ?? [];
  const names = (label, list) =>
    list.length
      ? `${label}: ${list.map((f) => f.originalFilename || f.original_filename).join(", ")}.`
      : "";
  const problems = [
    names(
      "Not readable",
      results.filter((r) => r.readNotice && !r.embedded)
    ),
    names(
      "Only partly readable",
      results.filter((r) => r.readNotice && r.embedded)
    ),
    names(
      "Could not be added",
      (res?.items ?? []).filter((item) => item?.status === "failed")
    ),
    withoutWorkspace(res),
  ].filter(Boolean);
  const added =
    count > 0
      ? `${count} new ${count === 1 ? "file" : "files"} added from your folders.`
      : problems.length
        ? ""
        : "No new files in your folders.";
  return {
    text: [added, ...problems].filter(Boolean).join(" "),
    ok: problems.length === 0,
  };
}
