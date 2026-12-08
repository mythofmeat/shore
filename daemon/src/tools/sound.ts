import { basename, extname } from "node:path";

const M4A_BRAND = /^M4[ABP] $/;
const ADTS_SYNC = /^fff[0189]$/;
const MPEG_SYNC = /^ff(?:e[2-7]|f[2-7a-f])$/;

export function soundMime(header: Buffer): string | undefined {
  const tag = (from: number, to: number): string => header.toString("latin1", from, to);
  if (tag(0, 4) === "RIFF" && tag(8, 12) === "WAVE") return "audio/wav";
  if (tag(0, 4) === "FORM" && ["AIFF", "AIFC"].includes(tag(8, 12))) return "audio/aiff";
  if (tag(0, 4) === "fLaC") return "audio/flac";
  if (tag(0, 4) === "OggS") return "audio/ogg";
  if (tag(4, 8) === "ftyp" && M4A_BRAND.test(tag(8, 12))) return "audio/mp4";
  if (tag(0, 3) === "ID3") return "audio/mpeg";
  const sync = header.toString("hex", 0, 2);
  if (ADTS_SYNC.test(sync)) return "audio/aac";
  if (MPEG_SYNC.test(sync)) return "audio/mpeg";
  return undefined;
}

const EXTENSIONS: Record<string, string> = {
  "audio/wav": ".wav",
  "audio/aiff": ".aiff",
  "audio/flac": ".flac",
  "audio/ogg": ".ogg",
  "audio/mp4": ".m4a",
  "audio/mpeg": ".mp3",
  "audio/aac": ".aac",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
};

export function mediaFileName(path: string, mime: string): string {
  return `${basename(path, extname(path))}${EXTENSIONS[mime] ?? ""}`;
}
