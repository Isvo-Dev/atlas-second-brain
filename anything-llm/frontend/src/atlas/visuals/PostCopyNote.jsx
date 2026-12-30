import React from "react";

// The link reader gives every saved post this name.
const POST_FILE = /^url-x\.com_\w+_status_\d/;

/** Says beside a saved post from X that Atlas keeps a copy of its own. */
export default function PostCopyNote({ doc }) {
  if (!POST_FILE.test(doc?.filename ?? "")) return null;
  const day =
    doc.createdAt &&
    new Date(doc.createdAt).toLocaleDateString("en-GB", {
      day: "numeric",
      month: "long",
      year: "numeric",
    });
  return (
    <p className="atlas-meta" data-testid="atlas-post-copy">
      A copy{day ? ` from ${day}` : ""}. It stays here also when it is deleted
      on X.
    </p>
  );
}
