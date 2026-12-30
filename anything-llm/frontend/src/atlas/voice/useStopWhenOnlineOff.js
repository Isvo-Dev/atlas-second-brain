import { useEffect, useRef } from "react";
import { getVoiceRules } from "@/atlas/voice/voiceServer.js";

const LOOK_MS = 1000;

/**
 * Calls stop once when online AI is turned off while the browser listens, also from another window. Also when Atlas cannot be asked.
 * @param {boolean} listening - whether the browser's listening, which can be online, is in use
 * @param {() => void} stop
 */
export default function useStopWhenOnlineOff(listening, stop) {
  const stopRef = useRef(stop);
  useEffect(() => {
    stopRef.current = stop;
  });

  useEffect(() => {
    if (!listening) return;
    let gone = false;
    let timer;
    async function look() {
      const { onlineAi } = await getVoiceRules();
      if (gone) return;
      if (onlineAi !== true) return stopRef.current();
      timer = setTimeout(look, LOOK_MS);
    }
    look();
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [listening]);
}
