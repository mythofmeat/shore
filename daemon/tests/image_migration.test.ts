import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { shoreLog } from "../src/log.ts";
import * as archivedImages from "../src/storage/archived_images.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { appendDurableLine, threadFile } from "../src/storage/files.ts";
import { imageBlobDir, useImageCacheFor } from "../src/storage/image_blobs.ts";
import { attachmentCacheDir, toolImageCacheDir } from "../src/storage/image_cache.ts";
import { activeImagePaths, copyAttachment, moveCharacterImagesToCache, moveImagesToCache, repointActiveImages } from "../src/storage/image_migration.ts";
import { databasePath, readState, withStorage, writeState } from "../src/storage/store.ts";
import { testTmp } from "./support/tmp.ts";

function install() {
  const root = testTmp(`image-migration-${crypto.randomUUID()}`);
  const data = join(root, "data");
  const cache = join(root, "cache");
  initializeDatabase(data);
  useImageCacheFor(data, cache);
  return { root, data, cache, attachments: join(data, "media", "ada", "attachments"), tools: join(data, "media", "ada", "tools") };
}

function put(path: string, content: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
}

function showing(id: string, ...paths: string[]): string {
  return JSON.stringify({ msg_id: id, role: "user", content: "look", images: paths.map((path) => ({ path })) });
}

function windowText(data: string, thread: string): string | undefined {
  return readState(data, `ada/threads/${thread}/active.jsonl`);
}

function quietly<T>(run: () => T): { result: T; said: string[] } {
  const info = spyOn(shoreLog, "info").mockImplementation(() => {});
  try {
    const result = run();
    return { result, said: info.mock.calls.map((call) => String(call[0])) };
  } finally {
    info.mockRestore();
  }
}

test("moves the pictures active conversations show into the image cache with their model copies, and points every window at them", () => {
  const { data, cache, attachments, tools } = install();
  const cat = put(join(attachments, "cat.png"), "cat");
  put(join(attachments, "model", "cat.png.jpg"), "cat as jpeg");
  put(join(attachments, "model", "cat.png.webp"), "cat as webp");
  const shot = put(join(tools, "shot.png"), "shot");
  writeState(data, "ada/threads/main/active.jsonl", `${showing("u1", cat, shot)}\n${showing("u2")}\n`, "ada");
  appendDurableLine(threadFile(data, "ada", "side", "active.jsonl"), `${showing("u3", cat)}\n`);

  expect(quietly(() => moveCharacterImagesToCache(data, cache, "ada")).result).toEqual({ moved: 2, removed: 0 });

  const cachedCat = join(attachmentCacheDir(cache, "ada"), "cat.png");
  const cachedShot = join(toolImageCacheDir(cache, "ada"), "shot.png");
  expect(windowText(data, "main")).toBe(`${showing("u1", cachedCat, cachedShot)}\n${showing("u2")}\n`);
  expect(windowText(data, "side")).toBe(`${showing("u3", cachedCat)}\n`);
  expect(readdirSync(join(attachmentCacheDir(cache, "ada"), "model")).sort()).toEqual(["cat.png.jpg", "cat.png.webp"]);
  expect(readFileSync(join(attachmentCacheDir(cache, "ada"), "model", "cat.png.webp"), "utf8")).toBe("cat as webp");
  expect(readFileSync(cachedShot, "utf8")).toBe("shot");
  expect([existsSync(attachments), existsSync(tools)]).toEqual([false, false]);
});

test("deletes the older pictures nothing shows, counting files in nested folders but not their kept pictures' model copies or links that lead nowhere", () => {
  const { data, cache, attachments } = install();
  const shown = put(join(attachments, "shown.png"), "shown");
  put(join(attachments, "model", "shown.png.jpg"), "shown as jpeg");
  put(join(attachments, "unused.png"), "unused");
  put(join(attachments, "older", "nested.png"), "nested");
  symlinkSync(join(attachments, "gone.png"), join(attachments, "broken.png"));
  writeState(data, "ada/threads/main/active.jsonl", `${showing("u1", shown)}\n`, "ada");

  expect(quietly(() => moveCharacterImagesToCache(data, cache, "ada")).result).toEqual({ moved: 1, removed: 2 });
  expect(existsSync(attachments)).toBe(false);
});

test("only a thread's own active.jsonl is read as a conversation window", () => {
  const { data } = install();
  writeState(data, "ada/threads/main/active.jsonl", `${showing("u1", "/pictures/window.png")}\n`, "ada");
  writeState(data, "ada/threads/main/notes.jsonl", `${showing("u2", "/pictures/notes.png")}\n`, "ada");
  writeState(data, "ada/threads//active.jsonl", `${showing("u3", "/pictures/unnamed.png")}\n`, "ada");
  writeState(data, "ada/threads/main/backups/active.jsonl", `${showing("u4", "/pictures/backup.png")}\n`, "ada");

  expect(withStorage(data, (db) => activeImagePaths(db, "ada"))).toEqual(["/pictures/window.png"]);
});

test("lines of a window that aren't messages are passed over", () => {
  const { data } = install();
  writeState(data, "ada/threads/main/active.jsonl", `${showing("u1", "/pictures/a.png")}\n\nnot json\n${showing("u2", "/pictures/b.png")}`, "ada");

  expect(withStorage(data, (db) => activeImagePaths(db, "ada"))).toEqual(["/pictures/a.png", "/pictures/b.png"]);
});

test("a window another connection deletes between listing the windows and reading it is passed over", () => {
  const { data } = install();
  const window = "ada/threads/main/active.jsonl";
  writeState(data, window, `${showing("u1", "/pictures/a.png")}\n`, "ada");
  const db = new Database(databasePath(data));
  const other = new Database(databasePath(data));
  try {
    const racing = {
      query: (sql: string) => {
        if (sql.startsWith("SELECT 1 FROM state_collections")) other.run("DELETE FROM state_files WHERE path = ?1", [window]);
        return db.query(sql);
      },
    } as unknown as Database;

    expect(activeImagePaths(racing, "ada")).toEqual([]);
  } finally {
    db.close();
    other.close();
  }
});

test("repointing when nothing moved leaves every window unread, even a damaged one", () => {
  const { data } = install();
  withStorage(data, (db) => db.query("INSERT INTO state_files(path, character, content) VALUES (?1, ?2, ?3)").run("ada/threads/main/active.jsonl", "ada", new Uint8Array([1, 2, 3])));

  expect(() => withStorage(data, (db) => repointActiveImages(db, "ada", new Map()))).not.toThrow();
});

test("copying a picture that isn't a file copies nothing and says so", () => {
  const { root } = install();
  const to = join(root, "copies", "cat.png");

  expect(copyAttachment(join(root, "missing.png"), to)).toBe(false);
  expect(copyAttachment(root, to)).toBe(false);
  expect(existsSync(dirname(to))).toBe(false);
});

test("moves stored blobs into the image cache, files only, making the folder only when there is one to move", () => {
  const { root, cache } = install();
  const data = join(root, "bare");
  put(join(data, "media", "ada", "blobs", "abc.png"), "blob");
  mkdirSync(join(data, "media", "ada", "blobs", "folder"));
  symlinkSync(join(data, "gone"), join(data, "media", "ada", "blobs", "broken.png"));
  mkdirSync(join(data, "media", "bob", "blobs", "folder"), { recursive: true });

  expect(quietly(() => moveCharacterImagesToCache(data, cache, "ada")).result).toEqual({ moved: 1, removed: 0 });
  expect(quietly(() => moveCharacterImagesToCache(data, cache, "bob")).result).toEqual({ moved: 0, removed: 0 });

  expect(readdirSync(imageBlobDir(cache, "ada"))).toEqual(["abc.png"]);
  expect(readFileSync(join(imageBlobDir(cache, "ada"), "abc.png"), "utf8")).toBe("blob");
  expect(existsSync(imageBlobDir(cache, "bob"))).toBe(false);
  expect([existsSync(join(data, "media", "ada", "blobs")), existsSync(join(data, "media", "bob", "blobs"))]).toEqual([false, false]);
  expect(existsSync(databasePath(data))).toBe(false);
});

test("says what it moved and deleted, and nothing when there was nothing to do", () => {
  const nothing = install();
  expect(quietly(() => moveImagesToCache(nothing.data, nothing.cache))).toEqual({ result: { moved: 0, removed: 0 }, said: [] });

  const unused = install();
  put(join(unused.attachments, "unused.png"), "unused");
  expect(quietly(() => moveImagesToCache(unused.data, unused.cache))).toEqual({
    result: { moved: 0, removed: 1 },
    said: ["shore: moved 0 images that active conversations or archived messages show into the image cache and deleted 1 image files that nothing reads again"],
  });

  const shown = install();
  const cat = put(join(shown.attachments, "cat.png"), "cat");
  writeState(shown.data, "ada/threads/main/active.jsonl", `${showing("u1", cat)}\n`, "ada");
  expect(quietly(() => moveImagesToCache(shown.data, shown.cache))).toEqual({
    result: { moved: 1, removed: 0 },
    said: ["shore: moved 1 images that active conversations or archived messages show into the image cache and deleted 0 image files that nothing reads again"],
  });
});

test("an older folder that another process removes partway through the move does not stop it", () => {
  const { data, cache, attachments, tools } = install();
  const cat = put(join(attachments, "cat.png"), "cat");
  put(join(tools, "shot.png"), "shot");
  writeState(data, "ada/threads/main/active.jsonl", `${showing("u1", cat)}\n`, "ada");
  const listed = archivedImages.archivedImagePaths;
  const racing = spyOn(archivedImages, "archivedImagePaths").mockImplementation((db, from, character) => {
    rmSync(tools, { recursive: true, force: true });
    return listed(db, from, character);
  });
  try {
    expect(quietly(() => moveCharacterImagesToCache(data, cache, "ada")).result).toEqual({ moved: 1, removed: 0 });
  } finally {
    racing.mockRestore();
  }
  expect(windowText(data, "main")).toBe(`${showing("u1", join(attachmentCacheDir(cache, "ada"), "cat.png"))}\n`);
});
