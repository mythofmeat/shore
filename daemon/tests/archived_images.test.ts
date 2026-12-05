import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { HistoryStore } from "../src/engine/history_store.ts";
import type { ImageRef, Message } from "../src/engine/types.ts";
import { repointArchivedImageRows, rewriteArchivedImages } from "../src/storage/archived_images.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { useImageCacheFor } from "../src/storage/image_blobs.ts";
import { withStorage } from "../src/storage/store.ts";
import { testTmp } from "./support/tmp.ts";

function install() {
  const root = testTmp(`archived-images-${crypto.randomUUID()}`);
  const data = join(root, "data");
  const cache = join(root, "cache");
  initializeDatabase(data);
  useImageCacheFor(data, cache);
  return { root, data, cache };
}

function shown(images: ImageRef[]): Message {
  return {
    msg_id: crypto.randomUUID(), role: "user", content: "look", images,
    content_blocks: [{ type: "text", text: "look" }], timestamp: "2026-10-01T10:00:00+10:00",
  };
}

function archive(data: string, images: ImageRef[][]): void {
  const store = HistoryStore.open(join(data, "shore.db"));
  try {
    store.putSegment("ada", 0, { file: "0001.jsonl", compacted_at: "2026-10-01T11:00:00+10:00" }, images.map((refs) => shown(refs)));
  } finally {
    store.close();
  }
}

function revision(data: string): number {
  return withStorage(data, (db) => (db.query("SELECT revision FROM history_archive_revision WHERE character = 'ada'").get() as { revision: number }).revision);
}

function put(path: string, content: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
}

test("rewriting archived pictures counts a new revision only for a character whose pictures changed", () => {
  const { data } = install();
  archive(data, [[{ path: "/pictures/a.png" }]]);
  const before = revision(data);

  withStorage(data, (db) => rewriteArchivedImages(db, (image) => image));
  expect(revision(data)).toBe(before);

  withStorage(data, (db) => rewriteArchivedImages(db, (image) => ({ ...image, path: "/pictures/b.png" })));
  expect(revision(data)).toBe(before + 1);
});

test("only pictures stored by a full path are looked for: ones already stored against a folder, or with no path, are left alone", () => {
  const { data, cache } = install();
  put(join(cache, "characters", "ada", "images", "attachments", "a.png"), "a picture");
  archive(data, [[{ path: "characters/ada/images/attachments/a.png", root: "cache" } as ImageRef, { path: "" }]]);

  expect(withStorage(data, (db) => repointArchivedImageRows(db, data))).toEqual({ kept: 0, repointed: 0, missing: 0 });
});

