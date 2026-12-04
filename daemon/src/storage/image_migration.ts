import type { Database } from "bun:sqlite";
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import type { ImageRef, Message } from "../engine/types.ts";
import { modelCopies } from "../llm/images.ts";
import { shoreLog } from "../log.ts";
import { imageBlobDir } from "./image_blobs.ts";
import { archivedImagePaths, rewriteArchivedImages } from "./archived_images.ts";
import { attachmentCacheDir, toolImageCacheDir } from "./image_cache.ts";
import { imageDirsFor, loadedImage, storedImage } from "./image_locations.ts";
import { characterMediaDir } from "./media.ts";
import { pack, unpack, withStorage } from "./store.ts";

const ATTACHMENTS_DIR = "attachments";
const TOOLS_DIR = "tools";
const BLOBS_DIR = "blobs";
const MODEL_COPIES_DIR = "model";

export interface ImageMove {
  moved: number;
  removed: number;
}

export const legacyAttachmentsDir = (data: string, character: string): string =>
  join(characterMediaDir(data, character), ATTACHMENTS_DIR);

export function moveImagesToCache(data: string, cache: string): ImageMove {
  const total: ImageMove = { moved: 0, removed: 0 };
  for (const character of entriesOf(join(data, "media"))) {
    const result = moveCharacterImagesToCache(data, cache, character);
    total.moved += result.moved;
    total.removed += result.removed;
  }
  if (total.moved + total.removed > 0) {
    shoreLog.info(
      `shore: moved ${String(total.moved)} images that active conversations or archived messages show into the image cache ` +
        `and deleted ${String(total.removed)} image files that nothing reads again`,
    );
  }
  return total;
}

export function moveCharacterImagesToCache(data: string, cache: string, character: string): ImageMove {
  const media = characterMediaDir(data, character);
  const result: ImageMove = { moved: moveBlobs(join(media, BLOBS_DIR), imageBlobDir(cache, character)), removed: 0 };
  const legacy = ([
    [join(media, ATTACHMENTS_DIR), attachmentCacheDir(cache, character)],
    [join(media, TOOLS_DIR), toolImageCacheDir(cache, character)],
  ] as const).filter(([from]) => existsSync(from));
  if (legacy.length === 0) return result;

  const moves = new Map<string, string>();
  withStorage(data, (db) => {
    for (const path of new Set([...activeImagePaths(db, character), ...archivedImagePaths(db, data, character)])) {
      for (const [from, to] of legacy) {
        const name = insideDir(from, path);
        if (name !== undefined && copyAttachment(path, join(to, name))) moves.set(path, join(to, name));
      }
    }
    db.transaction(() => {
      repointActiveImages(db, character, moves);
      rewriteArchivedImages(db, (image, archive) => {
        const dirs = imageDirsFor(data, archive);
        const to = moves.get(loadedImage(image, dirs).path);
        return to === undefined ? image : storedImage({ ...loadedImage(image, dirs), path: to }, dirs);
      }, character);
    })();
  });
  result.moved += moves.size;
  for (const [from] of legacy) {
    const kept = [...moves.keys()].filter((path) => insideDir(from, path) !== undefined);
    result.removed += countFiles(from) - kept.reduce((files, path) => files + 1 + modelCopies(path).length, 0);
    rmSync(from, { recursive: true, force: true });
  }
  return result;
}

export function activeImagePaths(db: Database, character: string): string[] {
  const paths = new Set<string>();
  for (const line of windowLines(db, character)) {
    for (const image of imagesOf(line.text)) paths.add(image.path);
  }
  return [...paths].sort();
}

export function repointActiveImages(db: Database, character: string, moves: ReadonlyMap<string, string>): void {
  if (moves.size === 0) return;
  for (const line of windowLines(db, character)) {
    let text = line.text;
    for (const image of new Set(imagesOf(line.text).map((ref) => ref.path))) {
      const to = moves.get(image);
      if (to !== undefined) text = text.replaceAll(JSON.stringify(image), JSON.stringify(to));
    }
    if (text !== line.text) line.write(text);
  }
}

export function copyAttachment(from: string, to: string): boolean {
  if (statSync(from, { throwIfNoEntry: false })?.isFile() !== true) return false;
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
  for (const copy of modelCopies(from)) {
    const destination = join(dirname(to), MODEL_COPIES_DIR, `${basename(to)}${copy.slice(copy.lastIndexOf("."))}`);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(copy, destination);
  }
  return true;
}

function moveBlobs(from: string, to: string): number {
  const names = entriesOf(from).filter((name) => statSync(join(from, name), { throwIfNoEntry: false })?.isFile() === true);
  if (names.length > 0) mkdirSync(to, { recursive: true });
  for (const name of names) copyFileSync(join(from, name), join(to, name));
  rmSync(from, { recursive: true, force: true });
  return names.length;
}

export function insideDir(parent: string, path: string): string | undefined {
  return path.startsWith(`${parent}/`) ? path.slice(parent.length + 1) : undefined;
}

interface WindowLine {
  text: string;
  write(text: string): void;
}

function windowLines(db: Database, character: string): WindowLine[] {
  const rows = db.query("SELECT thread, seq, content FROM conversation_lines WHERE character = ?1 ORDER BY thread, seq").all(character) as { thread: string; seq: number; content: Uint8Array }[];
  return rows.map((row) => ({
    text: unpack(row.content),
    write: (text) => {
      db.query("UPDATE conversation_lines SET content = ?1 WHERE character = ?2 AND thread = ?3 AND seq = ?4").run(pack(text), character, row.thread, row.seq);
      db.query("UPDATE conversations SET revision = revision + 1 WHERE character = ?1 AND thread = ?2").run(character, row.thread);
    },
  }));
}

function imagesOf(line: string): ImageRef[] {
  let message: Partial<Message>;
  try {
    message = JSON.parse(line) as Partial<Message>;
  } catch {
    return [];
  }
  return Array.isArray(message.images) ? message.images.filter((image) => typeof image?.path === "string") : [];
}

function entriesOf(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function countFiles(dir: string): number {
  let files = 0;
  for (const name of entriesOf(dir)) {
    const path = join(dir, name);
    const stat = statSync(path, { throwIfNoEntry: false });
    if (stat?.isDirectory() === true) files += countFiles(path);
    else if (stat?.isFile() === true) files += 1;
  }
  return files;
}
