import { useCallback, useEffect, useRef, useState } from "react";
import AtlasAPI from "../api";

const IDLE = { phase: "idle", result: null, error: "" };

// The last result, for the way back from a passage to the report.
let last = { key: null, state: IDLE };

/** When the workspace, the chat or the person changes. */
export const forgetLastCheck = () => {
  last = { key: null, state: IDLE };
};

/**
 * Runs "Check sources" for one report. Only a click starts it.
 * @param {string} key - names the report; another key starts afresh
 * @param {boolean} restore - show the last result of this report again
 * @param {() => Promise<{slug: string, docId?: string, chatId?: number}>} getReport
 */
export function useSourceCheck({ key, restore = false, getReport }) {
  const [state, setState] = useState(IDLE);
  const running = useRef(null);

  const stop = useCallback(() => {
    running.current?.abort();
    running.current = null;
  }, []);

  useEffect(() => {
    setState(restore && last.key === key ? last.state : IDLE);
    return stop;
  }, [key, restore, stop]);

  const start = useCallback(async () => {
    stop();
    const controller = new AbortController();
    running.current = controller;
    setState({ ...IDLE, phase: "running" });
    const finish = (next) => {
      if (running.current !== controller) return;
      running.current = null;
      last = { key, state: next };
      setState(next);
    };
    try {
      const { slug, ...report } = await getReport();
      const result = await AtlasAPI.checkReport(
        slug,
        report,
        controller.signal
      );
      finish({ phase: "done", result, error: "" });
    } catch (error) {
      finish({
        phase: "failed",
        result: null,
        error: error.status
          ? error.message
          : "Atlas could not be reached. Try again.",
      });
    }
  }, [key, getReport, stop]);

  const cancel = useCallback(() => {
    stop();
    setState({ ...IDLE, phase: "stopped" });
  }, [stop]);

  return { ...state, start, cancel, close: () => setState(IDLE) };
}
