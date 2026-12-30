// What voice and dictation ask of the Atlas server.
import { API_BASE } from "@/utils/constants";
import { baseHeaders } from "@/utils/request";

/** An error whose message can be shown as it is. */
export const plainError = (message) =>
  Object.assign(new Error(message), { plain: true });

export async function ask(path, body, signal) {
  const response = await fetch(`${API_BASE}/atlas/voice/${path}`, {
    method: body ? "POST" : "GET",
    headers: { ...baseHeaders(), "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
    cache: "no-store",
    signal,
  });
  if (response.ok) return response;
  const { error } = await response.json().catch(() => ({}));
  throw error ? plainError(error) : new Error(`Voice: ${response.status}`);
}

export const getVoiceStatus = async () => (await ask("status")).json();

function toBase64(bytes) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

export async function transcribe(wav) {
  const response = await ask("transcribe", { audio_base64: toBase64(wav) });
  const result = await response.json();
  if (result.status === "stt_unavailable")
    throw Object.assign(
      plainError("Listening on this computer stopped working."),
      { unavailable: true, running: result.running }
    );
  if (result.status === "stt_error")
    throw plainError("Atlas could not write down what you said.");
  return result;
}

/**
 * What may be used now. dictation is "browser", "local" or "service". refused says why the chosen voice may not speak.
 * When it cannot be read, nothing online is used.
 */
export async function getVoiceRules() {
  try {
    return await (await ask("rules")).json();
  } catch {
    return { onlineAi: false, dictation: "local", refused: null };
  }
}

/** How the dictation button may listen now. */
export const getDictationWay = async () => (await getVoiceRules()).dictation;
