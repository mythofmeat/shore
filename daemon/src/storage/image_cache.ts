import { readdirSync, rmSync, statSync, utimesSync } from "node:fs";
import { mkdir, rename } from "node:fs/promises";
import { basename, dirname, join, parse } from "node:path";

import { characterCacheDir } from "../config/dirs.ts";
import { atomicWrite } from "../engine/atomic.ts";
import { sha256Hex } from "../engine/picture_files.ts";
import { shoreLog } from "../log.ts";
import { megabytes } from "./log_units.ts";

export const DEFAULT_IMAGE_CACHE_BYTES = 512 * 1024 * 1024;
const RECENT_USE_MS = 60 * 60 * 1000;

const CHARACTERS_DIR = "characters";
const IMAGES_DIR = "images";
const MODEL_COPIES_DIR = "model";

export const imageCacheDir = (cache: string, character: string): string =>
  join(characterCacheDir(cache, character), IMAGES_DIR);
export const attachmentCacheDir = (cache: string, character: string): string =>
  join(imageCacheDir(cache, character), "attachments");
export const toolImageCacheDir = (cache: string, character: string): string =>
  join(imageCacheDir(cache, character), "tools");

let limitBytes = DEFAULT_IMAGE_CACHE_BYTES;
const totals = new Map<string, number>();

export function setImageCacheLimit(bytes: number): void {
  limitBytes = bytes;
}

export function imageCacheLimit(): number {
  return limitBytes;
}

export function markImagesUsed(paths: readonly string[], now: Date = new Date()): void {
  for (const path of paths) {
    try {
      utimesSync(path, now, now);
    } catch {}
  }
}

export interface KeptImage {
  path: string;
  sha256: string;
  added: boolean;
}

export async function keepCachedImage(dir: string, bytes: Uint8Array, extension: string | undefined): Promise<KeptImage> {
  return await keepUnderHash(dir, sha256Hex(bytes), extension, async (path) => { await atomicWrite(path, bytes); });
}

export async function moveIntoImageCache(dir: string, file: { path: string; sha256: string }, extension: string | undefined): Promise<KeptImage> {
  return await keepUnderHash(dir, file.sha256, extension, async (path) => {
    await mkdir(dir, { recursive: true });
    await rename(file.path, path);
  });
}

async function keepUnderHash(dir: string, sha256: string, extension: string | undefined, put: (path: string) => Promise<void>): Promise<KeptImage> {
  const path = join(dir, extension === undefined ? sha256 : `${sha256}.${extension}`);
  if (statSync(path, { throwIfNoEntry: false })?.isFile() === true) {
    markImagesUsed([path]);
    return { path, sha256, added: false };
  }
  await put(path);
  return { path, sha256, added: true };
}

export function noteCachedImages(cache: string, bytes: number, nowMs: number = Date.now()): void {
  const known = totals.get(cache);
  const total = known === undefined ? cachedImageBytes(cache) : known + bytes;
  totals.set(cache, total > limitBytes ? evictCachedImages(cache, limitBytes, nowMs).remaining : total);
}

interface CachedImage {
  key: string;
  paths: string[];
  bytes: number;
  usedAt: number;
}

function cachedImages(cache: string): CachedImage[] {
  const byKey = new Map<string, CachedImage>();
  for (const character of entriesOf(join(cache, CHARACTERS_DIR))) {
    for (const file of filesUnder(join(cache, CHARACTERS_DIR, character, IMAGES_DIR))) {
      const key = imageKey(file.path);
      const image = byKey.get(key) ?? { key, paths: [], bytes: 0, usedAt: 0 };
      image.paths.push(file.path);
      image.bytes += file.bytes;
      image.usedAt = Math.max(image.usedAt, file.usedAt);
      byKey.set(key, image);
    }
  }
  return [...byKey.values()];
}

export function cachedImageBytes(cache: string): number {
  return cachedImages(cache).reduce((total, image) => total + image.bytes, 0);
}

export interface Eviction {
  removed: number;
  freed: number;
  remaining: number;
}

export function evictCachedImages(cache: string, limit: number = limitBytes, nowMs: number = Date.now()): Eviction {
  const images = cachedImages(cache).sort((a, b) => a.usedAt - b.usedAt || (a.key < b.key ? -1 : 1));
  const eviction: Eviction = { removed: 0, freed: 0, remaining: images.reduce((total, image) => total + image.bytes, 0) };
  for (const image of images) {
    if (eviction.remaining <= limit || nowMs - image.usedAt < RECENT_USE_MS) break;
    for (const path of image.paths) rmSync(path, { force: true });
    eviction.removed += 1;
    eviction.freed += image.bytes;
    eviction.remaining -= image.bytes;
  }
  if (eviction.removed > 0) {
    shoreLog.info(
      `shore: the image cache was over ${megabytes(limit)} MB; removed the ${String(eviction.removed)} least recently used images ` +
        `(${megabytes(eviction.freed)} MB), ${megabytes(eviction.remaining)} MB remain`,
    );
  }
  totals.set(cache, eviction.remaining);
  return eviction;
}

function imageKey(path: string): string {
  const parent = dirname(path);
  if (basename(parent) !== MODEL_COPIES_DIR) return path;
  return join(dirname(parent), parse(path).name);
}

function entriesOf(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function filesUnder(dir: string): { path: string; bytes: number; usedAt: number }[] {
  const files: { path: string; bytes: number; usedAt: number }[] = [];
  for (const name of entriesOf(dir)) {
    const path = join(dir, name);
    const stat = statSync(path, { throwIfNoEntry: false });
    if (stat === undefined) continue;
    if (stat.isDirectory()) files.push(...filesUnder(path));
    else if (stat.isFile()) files.push({ path, bytes: stat.size, usedAt: stat.mtimeMs });
  }
  return files;
}
