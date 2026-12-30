import { useEffect, useRef } from "react";

/** Long enough to look something up and go on talking. */
const HIDDEN_MS = 20_000;

/**
 * Calls stop when Atlas listens in a window or tab that nobody has seen for a while. The time counts from the moment it was hidden,
 * so listening that starts again and again does not get new time.
 * @param {boolean} listening
 * @param {() => void} stop
 * @param {() => void} [seen] - called when the window is seen again
 */
export default function useStopWhenHidden(listening, stop, seen) {
  const callsRef = useRef({ stop, seen });
  const sinceRef = useRef(null);
  useEffect(() => {
    callsRef.current = { stop, seen };
  });

  useEffect(() => {
    let timer;
    function check() {
      clearTimeout(timer);
      if (!document.hidden) {
        if (sinceRef.current !== null) callsRef.current.seen?.();
        sinceRef.current = null;
        return;
      }
      const now = Date.now();
      sinceRef.current ??= now;
      const left = HIDDEN_MS - (now - sinceRef.current);
      if (listening)
        timer = setTimeout(() => callsRef.current.stop(), Math.max(0, left));
    }
    check();
    document.addEventListener("visibilitychange", check);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [listening]);
}
