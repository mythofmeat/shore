import { copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, rmdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { archiveKey, MAIN_THREAD } from "../config/dirs.ts";
import { imageBlobDir, imageCacheFor } from "../storage/image_blobs.ts";
import { withStorage } from "../storage/store.ts";
import { HISTORY_DB_FILE, HistoryStore } from "./history_store.ts";

const THREAD_TABLES = ["reply_attempts", "reply_marks", "prompt_snapshots", "deferred_edits", "conversations", "conversation_lines"];

function blobFolders(data: string, character: string, from: string, to: string): { source: string; target: string } | undefined {
  const cache = imageCacheFor(data);
  if (cache === undefined) return undefined;
  const source = imageBlobDir(cache, archiveKey(character, from));
  return existsSync(source) ? { source, target: imageBlobDir(cache, archiveKey(character, to)) } : undefined;
}

function copyBlobs(folders: { source: string; target: string }): void {
  mkdirSync(folders.target, { recursive: true });
  for (const name of readdirSync(folders.source)) {
    const there = join(folders.target, name);
    if (existsSync(there)) continue;
    try {
      linkSync(join(folders.source, name), there);
    } catch {
      copyFileSync(join(folders.source, name), there);
    }
  }
}

function removeBlobs(source: string): void {
  for (const name of readdirSync(source)) rmSync(join(source, name), { force: true });
  try {
    rmdirSync(source);
  } catch {}
}

export function moveThreadStorage(data: string, character: string, from: string, to: string): void {
  const folders = blobFolders(data, character, from, to);
  if (folders !== undefined) copyBlobs(folders);
  const store = HistoryStore.open(join(data, HISTORY_DB_FILE));
  try {
    store.moveArchive(character, { thread: from, key: archiveKey(character, from) }, { thread: to, key: archiveKey(character, to) });
  } finally {
    store.close();
  }
  withStorage(data, (db) => db.transaction(() => {
    for (const table of THREAD_TABLES) {
      db.query(`DELETE FROM ${table} WHERE character = ?1 AND thread = ?2`).run(character, to);
      db.query(`UPDATE ${table} SET thread = ?3 WHERE character = ?1 AND thread = ?2`).run(character, from, to);
    }
  })());
  if (folders !== undefined && from !== MAIN_THREAD) removeBlobs(folders.source);
}
