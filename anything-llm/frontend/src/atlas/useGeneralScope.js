import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { REFETCH_WORKSPACES_EVENT } from "@/components/Sidebar/ActiveWorkspaces";
import AtlasAPI from "./api";
import { ATLAS_MODEL_CHANGED_EVENT } from "./events";
import {
  loadChoice,
  saveChoice,
  scopeLabel,
  scopeState,
  toAttachment,
} from "./generalScope.mjs";

/**
 * The workspaces that a normal chat reads.
 * @param {Object} params
 * @param {boolean} params.enabled - false in a workspace and in a temporary chat
 * @param {string} params.chat - where the choice is kept
 */
export default function useGeneralScope({ enabled, chat }) {
  const [info, setInfo] = useState(null);
  const [held, setHeld] = useState(() => ({ chat, choice: loadChoice(chat) }));
  // Another chat has its own choice, also in the first render that shows it.
  const choice = held.chat === chat ? held.choice : loadChoice(chat);
  const loading = useRef(null);

  const load = useCallback(() => {
    loading.current = AtlasAPI.getGeneralScope()
      .catch(() => ({ error: true }))
      .then((next) => {
        setInfo(next);
        return next;
      });
    return loading.current;
  }, []);

  useEffect(() => {
    if (!enabled) return;
    load();
    const events = [
      ATLAS_MODEL_CHANGED_EVENT,
      REFETCH_WORKSPACES_EVENT,
      "focus",
    ];
    events.forEach((name) => window.addEventListener(name, load));
    return () =>
      events.forEach((name) => window.removeEventListener(name, load));
  }, [enabled, load]);

  const choose = useCallback(
    (next) => {
      saveChoice(chat, next);
      setHeld({ chat, choice: next });
    },
    [chat]
  );

  const state = scopeState(info, choice);
  const latest = useRef(null);
  // Before any other effect, because one of them can send a waiting question.
  useLayoutEffect(() => {
    latest.current = { enabled, info, choice };
  });

  return {
    enabled,
    info,
    choice,
    choose,
    state,
    label: scopeLabel(state, choice, info?.workspaces?.length ?? 0),
    /** The attachments of a message, with the scope when it reads workspaces. */
    withScope: useCallback(async (attachments = []) => {
      if (!latest.current.enabled) return attachments;
      // A message sent while the page opens waits for the list.
      const known = latest.current.info ?? (await loading.current);
      const { choice } = latest.current;
      const entry = toAttachment(scopeState(known, choice), choice);
      return entry ? [...attachments, entry] : attachments;
    }, []),
  };
}
