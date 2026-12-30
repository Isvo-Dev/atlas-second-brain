// The source of "Ask about this": how it is named, sent and shown.

const SOURCE_MIME = "application/x-atlas-source";

/** What the server needs to find the source again, in this workspace only. */
export function sourceRequest(doc, workspace) {
  return {
    workspace,
    docId: doc.docId ?? null,
    filename: doc.filename ?? null,
    title: doc.title || doc.originalFilename || doc.filename || "This source",
    ...(doc.only && { only: true }),
  };
}

/** The source as an attachment of a message, so that it goes along with it. */
export function toAttachment(held) {
  const { workspace, docId, filename, title, part, only } = held;
  return {
    name: title,
    mime: SOURCE_MIME,
    source: {
      workspace,
      docId,
      filename,
      title,
      part: part ?? null,
      // The answer rests on this source alone, and so do the next ones.
      ...(only && { only: true }),
    },
  };
}

/** Only a source of the open workspace may be shown or sent. */
export function heldIn(held, workspace) {
  return held && held.workspace === workspace ? held : null;
}

const isSource = (attachment) => attachment?.mime === SOURCE_MIME;

/** Without the images. */
export const onlySource = (attachments = []) => attachments.filter(isSource);

/** Takes the attached source out of the images of a message. */
export function splitAttachments(attachments = []) {
  return {
    images: attachments.filter((attachment) => !isSource(attachment)),
    source: attachments.find(isSource)?.source ?? null,
  };
}

/** The source of a talk with one source: that of the last question of a saved chat, or null. */
export function talkSource(history = []) {
  const last = history.findLast(({ role }) => role === "user");
  const { source } = splitAttachments(last?.attachments ?? []);
  return source?.only ? source : null;
}

/** The words after the title: how much of the source is read. */
export function sourceNote({ status, part, error, only }) {
  if (only && !["checking", "failed"].includes(status))
    return "Atlas answers from this source only";
  if (status === "checking") return "Checking the length";
  if (status === "failed") return error;
  if (part === true) return "Too long to read in full: best parts only";
  if (part === false) return "Read in full";
  return "";
}
