import { readFileSync } from "node:fs";
import { join } from "node:path";

import { extensionForMediaType, sniffMediaType } from "../handler/images.ts";
import { isSentVideo } from "../storage/sent_pictures.ts";
import { fileSha256, pictureFileMatches, sha256Hex } from "./picture_files.ts";
import type { ContentBlock, ImageRef, Message } from "./types.ts";
import { shownPath } from "./wire_images.ts";

export const LINKED_PICTURE = /^([0-9a-f]{64})\.(png|jpg|gif|webp)$/;

type InlineSource = Extract<ContentBlock, { type: "image" }>["source"];

const inlineDigests = new WeakMap<InlineSource, string>();

export const pictureDigest = (data: string): string => sha256Hex(Buffer.from(data, "base64"));

export function inlinePictureFile(source: { media_type: string; data: string }): string | undefined {
  const extension = extensionForMediaType(source.media_type);
  return extension === undefined ? undefined : `${pictureDigest(source.data)}.${extension}`;
}

export function shownPictureFile(data: string): string | undefined {
  const bytes = Buffer.from(data, "base64");
  const extension = extensionForMediaType(sniffMediaType(bytes) ?? "");
  return extension === undefined ? undefined : `${sha256Hex(bytes)}.${extension}`;
}

function inlineDigest(source: InlineSource): string {
  const known = inlineDigests.get(source);
  if (known !== undefined) return known;
  const digest = pictureDigest(source.data);
  inlineDigests.set(source, digest);
  return digest;
}

function inlinePicture(blocks: readonly ContentBlock[], digest: string): Buffer | undefined {
  for (const block of blocks) {
    if (block.type === "image" && inlineDigest(block.source) === digest) return Buffer.from(block.source.data, "base64");
    if (block.type !== "tool_result" || typeof block.content === "string") continue;
    const nested = inlinePicture(block.content, digest);
    if (nested !== undefined) return nested;
  }
  return undefined;
}

function attachedPicture(image: ImageRef, digest: string): Buffer | undefined {
  if (image.file === true || image.path === "") return undefined;
  try {
    const path = shownPath(image.path);
    return !isSentVideo(path) && fileSha256(path) === digest && pictureFileMatches(image) ? readFileSync(path) : undefined;
  } catch {
    return undefined;
  }
}

function archivedPicture(blobs: string, file: string): Buffer | undefined {
  try {
    return readFileSync(join(blobs, file));
  } catch {
    return undefined;
  }
}

export function findLinkedPicture(messages: readonly Message[], blobs: string, file: string): Buffer | undefined {
  const digest = LINKED_PICTURE.exec(file)?.[1];
  if (digest === undefined) return undefined;
  const bodies = messages.flatMap((message) => [message, ...(message.alternatives ?? [])]);
  for (const body of bodies) {
    const found = inlinePicture(body.content_blocks, digest);
    if (found !== undefined) return found;
  }
  for (const image of bodies.flatMap((body) => body.images)) {
    const found = attachedPicture(image, digest);
    if (found !== undefined) return found;
  }
  return archivedPicture(blobs, file);
}
