import type { FileHandle } from "node:fs/promises";

import { MAX_MEDIA_BYTES } from "../llm/media_support.ts";
import { MAX_SENT_AUDIO_BYTES } from "../storage/sent_pictures.ts";
import type { Texts } from "../texts/texts.ts";
import { ToolIoError } from "./errors.ts";
import { openFileToRead } from "./file_access.ts";
import { carryToolMedia } from "./media.ts";
import { MEDIA_HEADER_BYTES } from "./video.ts";

const M4A_BRAND = /^M4[ABP] $/;
const ADTS_SYNC = /^fff[0189]$/;
const MPEG_SYNC = /^ff(?:e[2-7]|f[2-7a-f])$/;

const CONVERT_TIMEOUT_MS = 120_000;

const PLAYED_BY_BROWSERS = ["audio/mpeg", "audio/mp4", "audio/wav", "audio/flac"];

export interface PlayableSound { mime: string; data: Buffer }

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

export async function soundAsMp3(path: string, signal?: AbortSignal): Promise<Buffer | undefined> {
  const command = ["ffmpeg", "-nostdin", "-loglevel", "error", "-protocol_whitelist", "file", "-i", path, "-map", "0:a:0", "-c:a", "libmp3lame", "-b:a", "128k", "-f", "mp3", "-"];
  const stop = AbortSignal.any([AbortSignal.timeout(CONVERT_TIMEOUT_MS), ...(signal === undefined ? [] : [signal])]);
  try {
    const ffmpeg = Bun.spawn(command, { stdin: "ignore", stdout: "pipe", stderr: "ignore", signal: stop });
    const [sound, status] = await Promise.all([new Response(ffmpeg.stdout).arrayBuffer(), ffmpeg.exited]);
    return status === 0 && sound.byteLength > 0 ? Buffer.from(sound) : undefined;
  } catch {
    signal?.throwIfAborted();
    return undefined;
  }
}

export async function playableSound(texts: Texts, path: string, signal?: AbortSignal): Promise<PlayableSound> {
  const file = await openFileToRead(texts, path);
  try {
    const header = Buffer.alloc(MEDIA_HEADER_BYTES);
    const type = soundMime(header.subarray(0, (await file.read(header, 0, header.length, 0)).bytesRead));
    if (type === undefined) throw new Error(texts.always("picture_send_type"));
    const { size } = await file.stat();
    if (PLAYED_BY_BROWSERS.includes(type) && size <= MAX_SENT_AUDIO_BYTES) return { mime: type, data: await file.readFile() };
    const mp3 = await soundAsMp3(path, signal);
    if (mp3 === undefined) throw new Error(texts.always("read_sound_unconverted", { path, type, bytes: String(size) }));
    return { mime: "audio/mpeg", data: mp3 };
  } finally {
    await file.close();
  }
}

export async function readSound(texts: Texts, file: FileHandle, path: string, type: string, taken: readonly string[], signal?: AbortSignal): Promise<unknown> {
  const values = { path, type, bytes: String((await file.stat()).size) };
  if (taken.length === 0) throw new ToolIoError(texts.always("read_sound_off", values));
  const sent = (mime: string, data: Buffer, converted: boolean): unknown => carryToolMedia({
    value: texts.render("read_sound", { ...values, converted: converted ? "yes" : undefined }) ?? "",
    media: [{ mime_type: mime, data: data.toString("base64"), label: path, path }],
    extra: [],
  });
  if (taken.includes(type) && Number(values.bytes) <= MAX_MEDIA_BYTES) return sent(type, await file.readFile(), false);
  const mp3 = await soundAsMp3(path, signal);
  if (mp3 === undefined) throw new ToolIoError(texts.always("read_sound_unconverted", values));
  if (mp3.length > MAX_MEDIA_BYTES) throw new ToolIoError(texts.always("read_sound_too_big", { ...values, limit: String(MAX_MEDIA_BYTES) }));
  return sent("audio/mpeg", mp3, true);
}
