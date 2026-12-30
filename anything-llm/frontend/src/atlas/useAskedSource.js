import { useCallback, useEffect, useRef, useState } from "react";
import AtlasAPI from "./api";
import { heldIn, sourceRequest, toAttachment } from "./askedSource.mjs";

/**
 * The source attached with "Ask about this", for the next message of this chat.
 * It goes away when the message is sent or another chat or workspace is opened.
 */
export default function useAskedSource(workspaceSlug, threadSlug) {
  const [held, setHeld] = useState(null);
  const count = useRef(0);
  const source = heldIn(held, workspaceSlug);

  const remove = useCallback(() => setHeld(null), []);
  // A talk with one source goes on until the person takes the source away.
  const sent = useCallback(
    () => setHeld((now) => (now?.only ? now : null)),
    []
  );
  useEffect(() => remove, [workspaceSlug, threadSlug]);

  const attach = useCallback(
    async (doc) => {
      const id = ++count.current;
      const request = sourceRequest(doc, workspaceSlug);
      // An answer about a source that was replaced or removed meanwhile is late.
      const update = (news) =>
        setHeld((now) => (now?.id === id ? { ...now, ...news } : now));
      setHeld({ ...request, id, status: "checking" });
      try {
        const found = await AtlasAPI.checkAskedSource(workspaceSlug, request);
        update({ ...found, status: "ready" });
      } catch (error) {
        update({ status: "failed", error: error.message });
      }
    },
    [workspaceSlug]
  );

  return {
    source,
    attach,
    remove,
    sent,
    /** The attachments of a message, with the source when there is one. */
    withSource: (attachments = []) =>
      source ? [...attachments, toAttachment(source)] : attachments,
  };
}
