const { parse } = require("node-html-parser");
const { validYoutubeVideoUrl } = require("../../../url");
const { captionTrackFetcher } = require("./captionTracks");
const { otherLanguageIn } = require("./captionLanguage");

const decodeText = (text) =>
  parse(parse(text).text).text.replace(/\s+/g, " ").trim();

/**
 * Joins transcript segments into one string. YouTube's caption XML escapes
 * the text twice (an apostrophe arrives as &amp;#39;) and youtube-transcript-plus
 * returns it as-is, so each segment is decoded twice.
 * @param {Array<string|{text: string}>} transcriptSegments
 * @returns {string}
 */
function transcriptSegmentsToText(transcriptSegments = []) {
  return transcriptSegments
    .map((segment) =>
      typeof segment === "string" ? segment : segment.text || ""
    )
    .map(decodeText)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Node reports every failed connection as "fetch failed"; the cause says why. */
function readableReason(error) {
  const cause = error?.cause?.code || error?.cause?.message;
  return cause ? `${error.message} (${cause})` : error?.message;
}

/*
 * This is just a custom implementation of the Langchain JS YouTubeLoader class
 * as the dependency for YoutubeTranscript is quite fickle and its a rat race to keep it up
 * and instead of waiting for patches we can just bring this simple script in-house and at least
 * be able to patch it since its so flaky. When we have more connectors we can kill this because
 * it will be a pain to maintain over time.
 */
class YoutubeLoader {
  #videoId;
  #language;
  #addVideoInfo;
  #fetchTranscript;

  constructor({
    videoId = null,
    language = null,
    addVideoInfo = false,
    fetchTranscript = null,
  } = {}) {
    if (!videoId) throw new Error("Invalid video id!");
    this.#videoId = videoId;
    this.#language = language;
    this.#addVideoInfo = addVideoInfo;
    this.#fetchTranscript = fetchTranscript;
  }

  /**
   * Extracts the videoId from a YouTube video URL.
   * @param url The URL of the YouTube video.
   * @returns The videoId of the YouTube video.
   */
  static getVideoID(url) {
    const videoId = validYoutubeVideoUrl(url, true);
    if (videoId) return videoId;
    throw new Error("Failed to get youtube video id from the url");
  }

  /**
   * Creates a new instance of the YoutubeLoader class from a YouTube video
   * URL.
   * @param url The URL of the YouTube video.
   * @param config Optional configuration options for the YoutubeLoader instance, excluding the videoId.
   * @returns A new instance of the YoutubeLoader class.
   */
  static createFromUrl(url, config = {}) {
    const videoId = YoutubeLoader.getVideoID(url);
    return new YoutubeLoader({ ...config, videoId });
  }

  /**
   * Reads what YouTube states about a video.
   * @param {string} videoId
   * @param {import("youtubei.js").Innertube} youtube
   */
  static async videoInfo(videoId, youtube) {
    const { basic_info: info, page } = await youtube.getBasicInfo(videoId);
    return {
      description: info.short_description,
      title: info.title,
      view_count: info.view_count,
      author: info.author,
      published: page?.[0]?.microformat?.publish_date,
      // Only when YouTube states both.
      is_public: info.is_private === false && info.is_unlisted === false,
    };
  }

  /**
   * Loads the transcript and video metadata from the specified YouTube
   * video. It uses the youtube-transcript library to fetch the transcript
   * and the youtubei.js library to fetch the video metadata.
   * @returns Langchain like doc that is 1 element with PageContent and
   */
  async load() {
    let transcript;
    const metadata = {
      source: this.#videoId,
    };
    try {
      const fetchTranscript =
        this.#fetchTranscript ??
        (await import("youtube-transcript-plus").then(
          (module) => module.fetchTranscript
        ));
      const transcriptSegments = await fetchTranscript(this.#videoId, {
        playerFetch: captionTrackFetcher(this.#language),
      });
      if (!transcriptSegments || transcriptSegments.length === 0)
        throw new Error("Transcription not found");
      transcript = transcriptSegmentsToText(transcriptSegments);
      metadata.language = transcriptSegments[0].lang ?? null;
      const mismatch = otherLanguageIn(transcript, metadata.language);
      if (mismatch)
        throw new Error(
          `YouTube sent captions in the wrong language. The chosen captions are "${metadata.language}", but in the text ${mismatch}. Nothing was saved.`
        );
      metadata.segments = transcriptSegments
        .map(({ offset, duration, text }) => ({
          start: Number(offset) || 0,
          end: (Number(offset) || 0) + (Number(duration) || 0),
          text: decodeText(text || ""),
        }))
        .filter(({ text }) => text);
      if (this.#addVideoInfo) {
        const { Innertube } = require("youtubei.js");
        const youtube = await Innertube.create();
        Object.assign(
          metadata,
          await YoutubeLoader.videoInfo(this.#videoId, youtube)
        );
      }
    } catch (e) {
      throw new Error(
        `Failed to get YouTube video transcription: ${readableReason(e)}`
      );
    }
    return [
      {
        pageContent: transcript,
        metadata,
      },
    ];
  }
}

module.exports.YoutubeLoader = YoutubeLoader;
