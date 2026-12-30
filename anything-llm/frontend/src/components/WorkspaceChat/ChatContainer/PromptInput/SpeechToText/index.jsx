import { useEffect, useState } from "react";
import { getDictationWay } from "@/atlas/voice/voiceServer.js";
import BrowserNativeSTT from "./BrowserNative";
import LocalDictation from "./LocalDictation";
import ServerSTT from "./ServerSTT";

/**
 * The dictation button. The server says who may listen: the browser only while
 * online AI is on, otherwise this computer, or the service chosen in Settings.
 * @param {Object} props - The component props
 * @param {(textToAppend: string, autoSubmit: boolean) => void} props.sendCommand - The function to send the command
 * @returns {React.ReactElement|null} The SpeechToText component
 */
export default function SpeechToText({ sendCommand }) {
  const [way, setWay] = useState(null);

  useEffect(() => {
    let cancelled = false;
    getDictationWay().then((next) => !cancelled && setWay(next));
    return () => {
      cancelled = true;
    };
  }, []);

  if (way === null) return null;
  if (way === "browser")
    return (
      <BrowserNativeSTT
        sendCommand={sendCommand}
        onRefused={() => setWay("local")}
      />
    );
  if (way === "service") return <ServerSTT sendCommand={sendCommand} />;
  return <LocalDictation sendCommand={sendCommand} />;
}
