export type MediaKind = "picture" | "video" | "audio";

const VIDEO_FILE = /\.(?:mp4|webm)$/i;

const AUDIO_FILE = /\.(?:mp3|m4a|m4b|wav|flac|ogg|oga|opus|aac|aif|aiff|aifc)$/i;

export function mediaKind(path: string): MediaKind {
  if (VIDEO_FILE.test(path)) return "video";
  return AUDIO_FILE.test(path) ? "audio" : "picture";
}
