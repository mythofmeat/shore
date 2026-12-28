import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { MAX_LISTED_MEDIA_NOTES } from "./media.ts";
import { openRegularFile } from "./file_access.ts";
import { imageMime, MAX_READ_IMAGE_BYTES } from "./read_image.ts";
import { soundMime } from "./sound.ts";
import { MEDIA_HEADER_BYTES, videoMime } from "./video.ts";
import { embeddedPicture, SENT_FILES, workspaceNames, type WorkspaceNames } from "./workspace_names.ts";
import { MAX_SENT_VIDEO_BYTES } from "../storage/sent_pictures.ts";
import { Texts, type TextOverrides } from "../texts/texts.ts";

export interface PictureTarget {
  target: string;
  wikilink: boolean;
}

export interface FoundPicture { path: string; sound?: true }

export type PictureLookup = FoundPicture | { problem: string } | null;

async function exists(path: string): Promise<boolean> {
  return await stat(path).then(() => true, () => false);
}

async function checked(texts: Texts, path: string): Promise<FoundPicture> {
  const file = await openRegularFile(path);
  if (file === undefined) throw new Error(texts.always("file_not_regular", { path }));
  try {
    const size = (await file.stat()).size;
    const header = Buffer.alloc(MEDIA_HEADER_BYTES);
    const head = await file.read(header, 0, header.length, 0);
    const sniffed = header.subarray(0, head.bytesRead);
    if (soundMime(sniffed) !== undefined) return { path, sound: true };
    const video = videoMime(sniffed) !== undefined;
    const limit = video ? MAX_SENT_VIDEO_BYTES : MAX_READ_IMAGE_BYTES;
    if (size > limit) throw new Error(texts.always("picture_send_too_big", { bytes: String(size), limit: String(limit), video: video ? "yes" : undefined }));
    if (!video && imageMime(sniffed) === undefined) throw new Error(texts.always("picture_send_type"));
    return { path };
  } finally {
    await file.close();
  }
}

export async function lookUpPictures(
  { workspaceDir, targets, texts: overrides }: { workspaceDir: string; targets: PictureTarget[]; texts: TextOverrides },
  signal?: AbortSignal,
): Promise<PictureLookup[]> {
  const texts = Texts.from(overrides);
  let names: Promise<WorkspaceNames> | undefined;
  const found = () => names ??= workspaceNames(workspaceDir, signal);
  const results: PictureLookup[] = [];
  for (const { target, wikilink } of targets) {
    signal?.throwIfAborted();
    try {
      const requested = resolve(workspaceDir, target);
      if (!wikilink && await exists(requested)) {
        results.push(await checked(texts, requested));
        continue;
      }
      const path = await embeddedPicture(texts, await found(), target, MAX_LISTED_MEDIA_NOTES, SENT_FILES);
      results.push(path === undefined ? null : await checked(texts, path));
    } catch (error) {
      signal?.throwIfAborted();
      results.push({ problem: error instanceof Error ? error.message : String(error) });
    }
  }
  return results;
}
