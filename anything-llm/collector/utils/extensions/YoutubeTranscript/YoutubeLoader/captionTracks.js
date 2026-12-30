const baseLanguage = (code) =>
  String(code || "")
    .toLowerCase()
    .split(/[-_]/)[0];
const isAutomatic = (track) => track?.kind === "asr";

/**
 * The language spoken in the video. YouTube makes automatic captions in that
 * language, so without an automatic track it is not known.
 */
function spokenLanguage({
  captionTracks = [],
  audioTracks = [],
  defaultAudioTrackIndex = 0,
} = {}) {
  const ownTracks =
    audioTracks[defaultAudioTrackIndex]?.captionTrackIndices ?? [];
  const track =
    ownTracks.map((index) => captionTracks[index]).find(isAutomatic) ??
    captionTracks.find(isAutomatic);
  return track?.languageCode ?? null;
}

/**
 * Chooses the caption track: the language asked for, then the language spoken
 * in the video, then English, then whatever there is. "en" also matches
 * "en-US". Captions written by a person go before automatic ones.
 * @param {object} tracklist - YouTube's playerCaptionsTracklistRenderer
 * @param {string|null} wanted - Language code asked for by the caller
 */
function pickCaptionTrack(tracklist, wanted = null) {
  const tracks = [...(tracklist?.captionTracks ?? [])].sort(
    (a, b) => isAutomatic(a) - isAutomatic(b)
  );
  for (const language of [wanted, spokenLanguage(tracklist), "en"]) {
    if (!language) continue;
    const match =
      tracks.find(
        (t) => t.languageCode?.toLowerCase() === language.toLowerCase()
      ) ??
      tracks.find(
        (t) => baseLanguage(t.languageCode) === baseLanguage(language)
      );
    if (match) return match;
  }
  return tracks[0] ?? null;
}

/**
 * Replaces the request in youtube-transcript-plus that lists the captions. The
 * package takes the first track when no language is given, so the chosen track
 * is the only one it gets to see.
 * @param {string|null} wanted - Language code asked for by the caller
 */
function captionTrackFetcher(wanted = null) {
  return async ({ url, method, body, headers, userAgent }) => {
    const response = await fetch(url, {
      method,
      body,
      headers: { "User-Agent": userAgent, ...headers },
    });
    if (!response.ok)
      throw new Error(`YouTube answered with HTTP ${response.status}.`);

    const player = await response.json();
    const tracklist = player?.captions?.playerCaptionsTracklistRenderer;
    const { status, reason } = player?.playabilityStatus ?? {};
    if (!tracklist && status && status !== "OK")
      throw new Error(`YouTube does not play this video: ${reason || status}`);

    const track = pickCaptionTrack(tracklist, wanted);
    if (track) tracklist.captionTracks = [track];
    return { ok: true, status: response.status, json: async () => player };
  };
}

module.exports = { spokenLanguage, pickCaptionTrack, captionTrackFetcher };
