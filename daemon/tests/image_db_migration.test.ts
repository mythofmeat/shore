import { afterEach, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { HistoryStore } from "../src/engine/history_store.ts";
import { shoreLog } from "../src/log.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { imageBlobDir } from "../src/storage/image_blobs.ts";
import { moveImagesOutOfDatabase } from "../src/storage/image_db_migration.ts";
import { closeStorageConnections, databasePath, pack, unpack, withStorage } from "../src/storage/store.ts";
import { ONE_PIXEL_GIF } from "./support/test_images.ts";
import { testTmp } from "./support/tmp.ts";

const REFERENCED = { type: "image", source: { type: "shore_image", sha256: createHash("sha256").update(Buffer.from(ONE_PIXEL_GIF, "base64")).digest("hex"), media_type: "image/gif", bytes: 43 } };

afterEach(() => {
  closeStorageConnections();
});

function install() {
  const root = testTmp(`image-db-migration-${crypto.randomUUID()}`);
  const data = join(root, "data");
  initializeDatabase(data);
  return { root, data, cache: join(root, "cache") };
}

function picture(data: string): unknown {
  return { type: "image", source: { type: "base64", media_type: "image/gif", data } };
}

function transcript(data: string, entries: string[]): void {
  withStorage(data, (db) => db.transaction(() => {
    const next = (db.query("SELECT coalesce(max(seq), -1) + 1 AS seq FROM agent_transcripts WHERE character = 'ada' AND session_id = 'session'").get() as { seq: number }).seq;
    const insert = db.query("INSERT INTO agent_transcripts(character, session_id, subpath, seq, uuid, entry) VALUES ('ada', 'session', '', ?1, NULL, ?2)");
    entries.forEach((text, index) => insert.run(next + index, pack(text)));
  })());
  withStorage(data, (db) => db.run("PRAGMA wal_checkpoint(TRUNCATE)"));
}

function transcriptLines(data: string): string[] {
  return withStorage(data, (db) => (db.query("SELECT entry FROM agent_transcripts WHERE character = 'ada' AND session_id = 'session' ORDER BY seq").all() as { entry: Uint8Array }[]).map((row) => unpack(row.entry)));
}

function transcriptEntries(data: string): unknown[] {
  return transcriptLines(data).map((line) => JSON.parse(line) as unknown);
}

function logged(run: () => void): string[] {
  const info = spyOn(shoreLog, "info").mockImplementation(() => {});
  const warn = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    run();
    return [...info.mock.calls, ...warn.mock.calls].map((call) => String(call[0]));
  } finally {
    info.mockRestore();
    warn.mockRestore();
  }
}

function timed(run: () => void): string[] {
  const clock = spyOn(performance, "now");
  clock.mockReturnValueOnce(1000).mockReturnValue(3250);
  try {
    return logged(run);
  } finally {
    clock.mockRestore();
  }
}

test("moves inline pictures out of SDK transcripts into the image cache once, says what it moved, gives the space back and leaves no connection open", () => {
  const { data, cache } = install();
  const big = Buffer.from(crypto.getRandomValues(new Uint8Array(60_000))).toString("base64");
  const plain = { type: "text", text: "no pictures" };
  transcript(data, [
    JSON.stringify({ uuid: "a", message: { content: [picture(ONE_PIXEL_GIF)] } }),
    JSON.stringify(plain),
    "not json",
    ...Array.from({ length: 30 }, (_, index) => JSON.stringify({ uuid: `big-${String(index)}`, message: { content: [picture(`${big.slice(0, -8)}${String(index).padStart(4, "0")}AAAA`)] } })),
  ]);
  const path = databasePath(data);
  const before = statSync(path).size;

  const said = timed(() => moveImagesOutOfDatabase(data, cache));
  const after = statSync(path).size;

  expect(after).toBeLessThan(before / 2);
  expect(said).toEqual([
    `shore: moving image data out of ${path} into the image cache; this happens once`,
    `shore: moved image data out of 31 SDK transcript entries and 0 archived message bodies in 2.3 s: ${(before / 1_048_576).toFixed(1)} MB -> ${(after / 1_048_576).toFixed(1)} MB`,
  ]);
  const lines = transcriptLines(data);
  expect(lines[2]).toBe("not json");
  const entries = [lines[0], lines[1]].map((line) => JSON.parse(line ?? "") as unknown);
  expect(entries[0]).toEqual({ uuid: "a", message: { content: [REFERENCED] } });
  expect(entries[1]).toEqual(plain);
  expect(readdirSync(imageBlobDir(cache, "ada"))).toHaveLength(31);

  expect(logged(() => moveImagesOutOfDatabase(data, cache))).toEqual([]);
  closeStorageConnections();
  expect(existsSync(`${path}-wal`)).toBe(false);
});

test("an image cache that can't be made leaves the pictures where they are, and a later start moves them", () => {
  const { root, data, cache } = install();
  transcript(data, [JSON.stringify(picture(ONE_PIXEL_GIF))]);
  writeFileSync(cache, "a file where the cache should be");

  const said = logged(() => moveImagesOutOfDatabase(data, cache));

  expect(said).toHaveLength(1);
  expect(said[0]).toStartWith(`shore: the image cache at ${cache} cannot be written, so image data stays in ${databasePath(data)} until a later start: `);
  expect(transcriptEntries(data)).toEqual([picture(ONE_PIXEL_GIF)]);

  const later = join(root, "later");
  expect(logged(() => moveImagesOutOfDatabase(data, later))).toHaveLength(2);
  expect(transcriptEntries(data)).toEqual([REFERENCED]);
});

test.skipIf(process.getuid?.() === 0)("an image cache that can't be written to leaves the pictures where they are, and a later start moves them", () => {
  const { data, cache } = install();
  transcript(data, [JSON.stringify(picture(ONE_PIXEL_GIF))]);
  mkdirSync(cache, { recursive: true });
  chmodSync(cache, 0o500);
  let said: string[];
  try {
    said = logged(() => moveImagesOutOfDatabase(data, cache));
  } finally {
    chmodSync(cache, 0o700);
  }

  expect(said).toHaveLength(1);
  expect(said[0]).toStartWith(`shore: the image cache at ${cache} cannot be written`);
  expect(transcriptEntries(data)).toEqual([picture(ONE_PIXEL_GIF)]);

  expect(logged(() => moveImagesOutOfDatabase(data, cache))).toHaveLength(2);
  expect(existsSync(imageBlobDir(cache, "ada"))).toBe(true);
});

test("a move that fails partway keeps what it moved and does the rest on a later start", () => {
  const { data, cache } = install();
  transcript(data, [JSON.stringify(picture(ONE_PIXEL_GIF))]);
  const failing = spyOn(HistoryStore.prototype, "referenceInlineImages").mockImplementation(() => {
    throw new Error("the disk went away");
  });
  let said: string[];
  try {
    said = logged(() => moveImagesOutOfDatabase(data, cache));
  } finally {
    failing.mockRestore();
  }

  expect(said).toEqual([
    `shore: moving image data out of ${databasePath(data)} into the image cache; this happens once`,
    `shore: could not finish moving image data out of ${databasePath(data)}; what was moved stays moved and a later start does the rest: Error: the disk went away`,
  ]);
  expect(transcriptEntries(data)).toEqual([REFERENCED]);

  expect(logged(() => moveImagesOutOfDatabase(data, cache))).toHaveLength(2);
});
