import { attachmentCacheDir, keepCachedImage, markImagesUsed, moveIntoImageCache, noteCachedImages, type KeptImage } from "../storage/image_cache.ts";
import { shoreLog } from "../log.ts";

import { readFile } from "node:fs/promises";

import type { ContentBlock, ImageRef } from "../engine/types.ts";
import { base64Rejection } from "../util/base64.ts";
import { findModelCopy, modelCopyPath, omissionNotice, resolveImage, type Omission } from "../llm/images.ts";
import type { Texts } from "../texts/texts.ts";
import { prepareImageBlock, reduceImage } from "../llm/prepare_images.ts";
import { DEFAULT_IMAGE_SETTINGS, type ImageSettings } from "../llm/image_settings.ts";
import { atomicWrite } from "../engine/atomic.ts";
import { required } from "../util/required.ts";

export interface ReceivedFile {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
}

export type ImageUpload = { filename: string; mime_type?: string } & ({ data: string } | { file: ReceivedFile });

export function mediaTypeForPath(path: string): string | undefined {
  const ext = asciiLowercase(path.split(".").pop() ?? "");
  switch (ext) {
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "png":
      return "image/png";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    default:
      return undefined;
  }
}

function asciiLowercase(s: string): string {
  return s.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

export function sniffMediaType(bytes: Uint8Array): string | undefined {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, ascii("GIF87a")) || startsWith(bytes, ascii("GIF89a"))) return "image/gif";
  if (startsWith(bytes, ascii("RIFF")) && matchesAt(bytes, 8, ascii("WEBP"))) return "image/webp";
  return undefined;
}

function ascii(s: string): number[] {
  return Array.from(s, (c) => c.charCodeAt(0));
}

function startsWith(bytes: Uint8Array, prefix: readonly number[]): boolean {
  return matchesAt(bytes, 0, prefix);
}

function matchesAt(bytes: Uint8Array, offset: number, expected: readonly number[]): boolean {
  return expected.every((b, i) => bytes[offset + i] === b);
}

export function extensionForMediaType(mediaType: string): string | undefined {
  const essence = asciiLowercase((mediaType.split(";")[0] ?? mediaType).trim());
  switch (essence) {
    case "image/jpeg":
    case "image/jpg":
      return "jpg";
    case "image/png":
      return "png";
    case "image/gif":
      return "gif";
    case "image/webp":
      return "webp";
    default:
      return undefined;
  }
}

export function sanitizeFilename(name: string): string {
  const last = name.split(/[/\\]/).pop() ?? name;
  const base = last.replaceAll("\u0000", "");
  return base === "" || base === "." || base === ".." ? "image" : base;
}

export function pictureFileName(
  filename: string,
  declaredMime: string | undefined,
  bytes: Uint8Array,
): string | undefined {
  const safe = sanitizeFilename(filename);
  if (mediaTypeForPath(safe) !== undefined) return safe;

  const sniffed = sniffMediaType(bytes);
  const extension =
    (sniffed === undefined ? undefined : extensionForMediaType(sniffed)) ??
    (declaredMime === undefined ? undefined : extensionForMediaType(declaredMime));
  return extension === undefined ? undefined : `${safe}.${extension}`;
}

export function fileExtension(name: string): string | undefined {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return undefined;
  const extension = asciiLowercase(name.slice(dot + 1));
  return /^[a-z0-9]{1,16}$/.test(extension) ? extension : undefined;
}

interface Saved {
  ref: ImageRef;
  mediaType: string | undefined;
  added: number;
}

async function saveAttachment(attachmentsDir: string, upload: ImageUpload, start: Uint8Array, bytes: number, put: (extension: string | undefined) => Promise<KeptImage>): Promise<Saved | undefined> {
  const picture = pictureFileName(upload.filename, upload.mime_type, start);
  const name = sanitizeFilename(upload.filename);
  const extension = picture === undefined ? fileExtension(name) : asciiLowercase(picture.slice(picture.lastIndexOf(".") + 1));
  let kept: KeptImage;
  try {
    kept = await put(extension);
  } catch (e) {
    shoreLog.warn(`shore: failed to save ${upload.filename} to attachments: ${String(e)}`);
    return undefined;
  }
  if (kept.added) shoreLog.info(`shore: saved incoming ${picture === undefined ? "file" : "image"} to attachments: ${upload.filename} -> ${kept.path}`);
  return { ref: { path: kept.path, name, sha256: kept.sha256, ...(picture === undefined ? { file: true } : {}) }, mediaType: sniffMediaType(start), added: kept.added ? bytes : 0 };
}

export async function ingestImages(
  texts: Texts,
  cacheDir: string,
  charName: string,
  imagePaths: readonly string[],
  imageData: readonly ImageUpload[],
  settings: Readonly<ImageSettings> = DEFAULT_IMAGE_SETTINGS,
): Promise<{ images: ImageRef[]; blocks: ContentBlock[] }> {
  const attachmentsDir = attachmentCacheDir(cacheDir, charName);
  const images: ImageRef[] = [];
  const blocks: ContentBlock[] = [];

  const omit = (label: string, omission: Omission): void => {
    const text = omissionNotice(texts, label, omission);
    if (text !== undefined) blocks.push({ type: "text", text });
  };
  const keep = async (label: string, saved: Saved | undefined): Promise<void> => {
    if (saved === undefined) {
      omit(label, { reason: "image_not_saved" });
      return;
    }
    const { ref, mediaType, added } = saved;
    const hadCopy = findModelCopy(ref.path) !== undefined;
    const copied = hadCopy || mediaType === undefined ? 0 : await saveModelCopy(ref.path, mediaType, settings);
    images.push(hadCopy || copied !== 0 || "image" in resolveImage(ref) ? ref : { ...ref, file: true });
    if (added + copied !== 0) noteCachedImages(cacheDir, added + copied);
  };

  for (const upload of imageData) {
    await keep(upload.filename, await ingestUpload(attachmentsDir, upload));
  }

  let uploadIndex = 0;
  for (const src of imagePaths) {
    const label = src.split(/[/\\]/).pop() ?? src;
    if (imageData[uploadIndex]?.filename === label) {
      uploadIndex += 1;
    } else {
      omit(label, { reason: "image_not_uploaded" });
    }
  }

  return { images, blocks };
}

async function ingestUpload(attachmentsDir: string, upload: ImageUpload): Promise<Saved | undefined> {
  if ("file" in upload) {
    const { file } = upload;
    const start = await Bun.file(file.path).slice(0, 12).bytes();
    return await saveAttachment(attachmentsDir, upload, start, file.bytes, (extension) => moveIntoImageCache(attachmentsDir, file, extension));
  }
  const rejection = base64Rejection(upload.data);
  if (rejection !== undefined) {
    shoreLog.warn(
      `shore: failed to decode base64 attachment data for ${upload.filename}: ${rejection}`,
    );
    return undefined;
  }
  const bytes = decodeBase64(upload.data);
  return await saveAttachment(attachmentsDir, upload, bytes, bytes.byteLength, (extension) => keepCachedImage(attachmentsDir, bytes, extension));
}

async function saveModelCopy(original: string, mediaType: string, settings: Readonly<ImageSettings>): Promise<number> {
  try {
    await new Bun.Image(original).metadata();
    const reduced = await reduceImage({ type: "base64", media_type: mediaType, data: (await readFile(original)).toString("base64") }, settings);
    const copy = Buffer.from(reduced.source.data, "base64");
    await atomicWrite(required(modelCopyPath(original, reduced.source.media_type)), copy);
    return copy.byteLength;
  } catch (e) {
    shoreLog.warn(`shore: could not reduce ${original} for the model; it will be sent the way older attachments are: ${String(e)}`);
    return 0;
  }
}

function decodeBase64(data: string): Uint8Array {
  return Uint8Array.from(Buffer.from(data, "base64"));
}

export async function encodeImageBlock(
  img: ImageRef,
): Promise<{ type: "base64"; media_type: string; data: string } | undefined> {
  const copy = findModelCopy(img.path);
  markImagesUsed([img.path]);
  if (copy !== undefined) {
    try {
      return { type: "base64", media_type: copy.mediaType, data: (await readFile(copy.path)).toString("base64") };
    } catch (e) {
      shoreLog.warn(`shore: failed to read the model's copy of ${img.path}; sending the original instead: ${String(e)}`);
    }
  }

  const mediaType = mediaTypeForPath(img.path);
  if (mediaType === undefined) {
    shoreLog.warn(`shore: skipping image with unsupported extension: ${img.path}`);
    return undefined;
  }

  let bytes: Uint8Array;
  try {
    bytes = await readFile(img.path);
  } catch (e) {
    shoreLog.warn(`shore: failed to read image file for LLM: ${img.path}: ${String(e)}`);
    return undefined;
  }

  try {
    const prepared = await prepareImageBlock({
      type: "image",
      source: { type: "base64", media_type: mediaType, data: Buffer.from(bytes).toString("base64") },
    });
    return prepared.type === "image" ? prepared.source : undefined;
  } catch (e) {
    shoreLog.warn(`shore: failed to prepare image for LLM: ${img.path}: ${String(e)}`);
    return undefined;
  }
}
