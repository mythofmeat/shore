import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { statSync, utimesSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { constants as zlibConstants, zstdCompressSync } from "node:zlib";

import { HISTORY_DB_FILE, HistoryStore } from "../src/engine/history_store.ts";
import { sha256Hex } from "../src/engine/picture_files.ts";
import type { ContentBlock, ImageRef, Message, MessageAlternative, Role } from "../src/engine/types.ts";
import { imageBlobDir, useImageCacheFor } from "../src/storage/image_blobs.ts";
import { noisePng } from "./support/test_images.ts";
import { testTmp } from "./support/tmp.ts";

const AT = "2026-08-13T10:00:00+10:00";
const ENTRY = { file: HISTORY_DB_FILE, compacted_at: "2026-08-13T11:00:00+10:00" };

const text = (value: string): ContentBlock => ({ type: "text", text: value });
const use = (id: string): ContentBlock => ({ type: "tool_use", id, name: "read", input: {} });
const result = (id: string): ContentBlock => ({ type: "tool_result", tool_use_id: id, content: `read ${id}` });
const picture = (data: string): ContentBlock => ({ type: "image", source: { type: "base64", media_type: "image/png", data } });

function said(id: string, role: Role, words: string | ContentBlock[], extra: Partial<Message> = {}): Message {
  const blocks = typeof words === "string" ? [text(words)] : words;
  return { msg_id: id, role, content: "", images: [], content_blocks: blocks, timestamp: AT, ...extra };
}

const option = (blocks: ContentBlock[]): MessageAlternative => ({ content: "", images: [], content_blocks: blocks, timestamp: AT });

async function storedAt(): Promise<{ store: HistoryStore; path: string; data: string }> {
  const data = testTmp(`history-rows-${crypto.randomUUID()}`);
  await mkdir(data, { recursive: true });
  const path = join(data, HISTORY_DB_FILE);
  return { store: HistoryStore.open(path), path, data };
}

function rows<T>(path: string, sql: string): T[] {
  const db = new Database(path, { readonly: true });
  try {
    return db.query(sql).all() as T[];
  } finally {
    db.close();
  }
}

const unusedBodies = (path: string): number =>
  rows<{ n: number }>(path, `SELECT COUNT(*) AS n FROM history_blobs WHERE hash NOT IN
    (SELECT blocks_hash FROM history_messages UNION SELECT blocks_hash FROM history_alternatives)`)[0]?.n ?? -1;

function slots(store: HistoryStore, idx: number): string[][] {
  const bounds = store.segmentDisplayBounds("ada", idx);
  if (bounds === undefined) return [];
  const shown: string[][] = [];
  for (let place = bounds.start; place < bounds.end; place += 1) {
    shown.push(store.readSegmentDisplayRange("ada", idx, place, place + 1).messages.map((message) => message.msg_id));
  }
  return shown;
}

describe("the order archived messages are shown in", () => {
  test("a tool loop shares one place with its results and the reply that closes it, while each user turn and plain reply has its own", () => {
    const store = HistoryStore.openInMemory();
    store.putSegment("ada", 0, ENTRY, [
      said("u1", "user", "look"),
      said("a1", "assistant", [use("t1")]),
      said("r1", "user", [result("t1")]),
      said("a2", "assistant", [use("t2")]),
      said("r2", "user", [result("t2")]),
      said("a3", "assistant", "found it"),
      said("u2", "user", "thanks"),
      said("a4", "assistant", "welcome"),
    ]);
    expect(slots(store, 0)).toEqual([["u1"], ["a1", "r1", "a2", "r2", "a3"], ["u2"], ["a4"]]);
    expect(store.segmentDisplayBounds("ada", 0)).toEqual({ start: 0, end: 4 });
  });

  test("a result with no call just before it is hidden, and a reply or a user's words after a closed loop start a place of their own", () => {
    const store = HistoryStore.openInMemory();
    store.putSegment("ada", 0, ENTRY, [
      said("u1", "user", "look"),
      said("r0", "user", [result("t0")]),
      said("a1", "assistant", "hi"),
      said("r9", "user", [result("t9")]),
      said("a2", "assistant", [use("t2")]),
      said("r2", "user", [result("t2")]),
      said("r2b", "user", [result("t2")]),
      said("u2", "user", "and?"),
      said("a3", "assistant", [use("t3")]),
      said("r3", "user", [result("t3")]),
      said("a4", "assistant", "found it"),
      said("a5", "assistant", [use("t5")]),
      said("r5", "user", [result("t5")]),
      said("u3", "user", "stop"),
      said("a6", "assistant", "stopped"),
    ]);
    expect(slots(store, 0)).toEqual([["u1"], ["a1"], ["a2", "r2"], ["u2"], ["a3", "r3", "a4"], ["a5", "r5"], ["u3"], ["a6"]]);
  });

  test("a user's message of pictures alone is a turn in a place of its own", () => {
    const store = HistoryStore.openInMemory();
    store.putSegment("ada", 0, ENTRY, [said("u1", "user", [], { images: [{ path: "/pictures/lamp.png" }] }), said("a1", "assistant", "a lamp")]);
    expect([slots(store, 0), store.segmentTurnCount("ada", 0)]).toEqual([[["u1"], ["a1"]], 1]);
  });

  test("a segment carries on the order of the one before it, keeping a loop cut across the two in one place", () => {
    const store = HistoryStore.openInMemory();
    store.putSegment("ada", 0, ENTRY, [said("u1", "user", "look"), said("a1", "assistant", [use("t1")])]);
    store.putSegment("ada", 1, ENTRY, [said("r1", "user", [result("t1")]), said("a2", "assistant", "found it"), said("u2", "user", "thanks")]);
    store.putSegment("ada", 2, ENTRY, [said("a3", "assistant", "welcome")]);
    store.putSegment("ada", 3, ENTRY, [said("u3", "user", "more"), said("a4", "assistant", [use("t4")]), said("r4", "user", [result("t4")])]);
    store.putSegment("ada", 4, ENTRY, [said("a5", "assistant", "done")]);
    expect([0, 1, 2, 3, 4].map((idx) => store.segmentDisplayBounds("ada", idx))).toEqual([
      { start: 0, end: 2 }, { start: 1, end: 3 }, { start: 3, end: 4 }, { start: 4, end: 6 }, { start: 5, end: 6 },
    ]);
    expect([1, 4].map((idx) => slots(store, idx))).toEqual([[["r1", "a2"], ["u2"]], [["a5"]]]);
  });
});

describe("the place a segment's last turns start", () => {
  test("it is the place of the user turn that many back, the end when none are asked for, and the first place when there are fewer", () => {
    const store = HistoryStore.openInMemory();
    store.putSegment("ada", 0, ENTRY, [said("u1", "user", "a"), said("a1", "assistant", "b"), said("u2", "user", "c"), said("a2", "assistant", "d"), said("u3", "user", "e"), said("a3", "assistant", "f")]);
    expect([[6, 1], [6, 2], [4, 1], [6, 0], [6, 5]].map(([end, turns]) => store.segmentStartForTurns("ada", 0, end ?? 0, turns ?? 0))).toEqual([4, 2, 2, 6, 0]);
  });
});

describe("re-archiving a segment", () => {
  test("its messages, their alternatives and the bodies only they used are replaced", async () => {
    const { store, path } = await storedAt();
    store.putSegment("ada", 0, ENTRY, [said("u1", "user", "look"), said("a1", "assistant", "old two", { alternatives: [option([text("old one")]), option([text("old two")])], alt_index: 1 })]);
    store.putSegment("ada", 0, ENTRY, [said("u1", "user", "look"), said("a1", "assistant", "new")]);
    expect(store.readSegment("ada", 0).map((message) => [message.msg_id, message.content, message.alternatives])).toEqual([["u1", "look", undefined], ["a1", "new", undefined]]);
    expect(rows<{ n: number }>(path, "SELECT COUNT(*) AS n FROM history_alternatives")).toEqual([{ n: 0 }]);
    expect(unusedBodies(path)).toBe(0);
    store.close();
  });
});

describe("what an archive keeps on disk", () => {
  test("a history file is readable by its owner alone", async () => {
    const { store, path } = await storedAt();
    expect(statSync(path).mode & 0o777).toBe(0o600);
    store.close();
  });

  test("a body under 256 bytes is kept as it is, and one of 256 or more is kept compressed with zstd at level 3", async () => {
    const { store, path } = await storedAt();
    const short = [text("a".repeat(228))];
    const long = [text("b".repeat(229))];
    const varied = [text(Array.from({ length: 400 }, (_, i) => `word${String(i % 37)} ${String((i * 7919) % 101)}`).join(" "))];
    store.putSegment("ada", 0, ENTRY, [said("u1", "user", short), said("u2", "user", long), said("u3", "user", varied)]);
    const bytes = (blocks: ContentBlock[]): Buffer => Buffer.from(JSON.stringify(blocks));
    const zstd = (blocks: ContentBlock[]): string => zstdCompressSync(bytes(blocks), { params: { [zlibConstants.ZSTD_c_compressionLevel]: 3 } }).toString("hex");
    expect(rows<{ size: number; compressed: number; data: Uint8Array }>(path, "SELECT size, compressed, data FROM history_blobs ORDER BY size").map((row) => [row.size, row.compressed, Buffer.from(row.data).toString("hex")])).toEqual([
      [255, 0, bytes(short).toString("hex")],
      [256, 1, zstd(long)],
      [bytes(varied).byteLength, 1, zstd(varied)],
    ]);
    expect(store.readSegment("ada", 0).map((message) => message.content_blocks)).toEqual([short, long, varied]);
    store.close();
  });

  test("each archived message keeps the display kind and turn mark that archives already hold", async () => {
    const { store, path } = await storedAt();
    store.putSegment("ada", 0, ENTRY, [said("u1", "user", "look"), said("a1", "assistant", [use("t1")]), said("r1", "user", [result("t1")]), said("a2", "assistant", "found it")]);
    expect(rows<{ msg_id: string; display_kind: number; is_user_turn: number }>(path, "SELECT msg_id, display_kind, is_user_turn FROM history_messages ORDER BY ordinal")).toEqual([
      { msg_id: "u1", display_kind: 0, is_user_turn: 1 },
      { msg_id: "a1", display_kind: 2, is_user_turn: 0 },
      { msg_id: "r1", display_kind: 3, is_user_turn: 0 },
      { msg_id: "a2", display_kind: 1, is_user_turn: 0 },
    ]);
    store.close();
  });
});

describe("a segment's details", () => {
  test("a committed segment can be excluded and included again, labelled and noted, and one that isn't there can't", () => {
    const store = HistoryStore.openInMemory();
    store.putSegment("ada", 0, ENTRY, [said("u1", "user", "look")]);
    expect([store.setExcluded("ada", 0, true), store.entry("ada", 0)?.excluded]).toEqual([true, true]);
    expect([store.setExcluded("ada", 0, false), store.entry("ada", 0)?.excluded]).toEqual([true, undefined]);
    expect([store.setLabel("ada", 0, "garden"), store.setNote("ada", 0, "the day we planted")]).toEqual([true, true]);
    expect([store.entry("ada", 0)?.label, store.entry("ada", 0)?.note]).toEqual(["garden", "the day we planted"]);
    expect(store.setNote("ada", 0, null)).toBe(true);
    expect(store.entry("ada", 0)).not.toHaveProperty("note");
    expect([store.setExcluded("ada", 9, true), store.setLabel("ada", 9, "gone"), store.setNote("ada", 9, "gone")]).toEqual([false, false, false]);
  });

  test("a segment's neighbours are the nearest before and after it, and a character with nothing archived is at revision 0", () => {
    const store = HistoryStore.openInMemory();
    expect(store.archiveDigest("ada")).toBe("rev:0");
    for (const idx of [0, 1, 2]) store.putSegment("ada", idx, ENTRY, [said(`u${String(idx)}`, "user", "look")]);
    expect([store.entryBefore("ada", 2)?.idx, store.entryAfter("ada", 0)?.idx, store.entryBefore("ada", 0), store.entryAfter("ada", 2)]).toEqual([1, 1, undefined, undefined]);
    expect(store.archiveDigest("ada")).not.toBe("rev:0");
  });

  test("an aborted compaction leaves its place free for the next one", () => {
    const store = HistoryStore.openInMemory();
    store.putSegment("ada", 0, ENTRY, [said("u1", "user", "look")]);
    const aborted = store.beginCompaction("ada", ENTRY, [said("u2", "user", "again")], "before\n", "after\n");
    store.abortCompaction("ada", aborted);
    expect([aborted, store.beginCompaction("ada", ENTRY, [said("u2", "user", "again")], "before\n", "after\n")]).toEqual([1, 1]);
  });

  test("a second compaction while one is pending, or recovering one whose active file is on neither side, is refused by name", () => {
    const store = HistoryStore.openInMemory();
    store.beginCompaction("ada", ENTRY, [said("u1", "user", "look")], "before\n", "after\n");
    const refusal = (run: () => unknown): string => {
      try {
        run();
      } catch (error) {
        return String(error);
      }
      return "allowed";
    };
    expect(refusal(() => store.beginCompaction("ada", ENTRY, [], "before\n", "after\n"))).toBe("PendingCompaction: history compaction is already pending for ada");
    expect(refusal(() => store.recoverPending("ada", "edited\n"))).toBe("PendingCompactionConflict: cannot recover the pending history compaction for ada: active history changed");
  });
});

describe("pictures in archived messages", () => {
  test("a picture archived without a data folder is given back as it was", () => {
    const store = HistoryStore.openInMemory();
    const images: ImageRef[] = [{ path: "/pictures/lamp.png" }, { path: "lamp.png" }];
    store.putSegment("ada", 0, ENTRY, [said("u1", "user", "look", { images })]);
    expect(store.readSegment("ada", 0)[0]?.images).toEqual(images);
  });

  test("a picture kept in the data folder is archived with its hash, while one named by a relative path stays as it was even beside a file of that name", async () => {
    const { store, data } = await storedAt();
    const lamp = join(data, "media", "ada", "lamp.png");
    await mkdir(join(lamp, ".."), { recursive: true });
    const bytes = await noisePng(4, 4, 1);
    await writeFile(lamp, bytes);
    store.putSegment("ada", 0, ENTRY, [said("u1", "user", "look", { images: [{ path: lamp }, { path: "lamp.png" }] })]);
    expect(store.readSegment("ada", 0)[0]?.images).toEqual([{ path: lamp, sha256: sha256Hex(bytes) }, { path: "lamp.png" }]);
    store.close();
  });

  test("a picture in an archived body is kept in the image cache and read back from it without counting as a use, and is gone once the cached file is", async () => {
    const { store, data } = await storedAt();
    const cache = join(data, "..", `${crypto.randomUUID()}-cache`);
    useImageCacheFor(data, cache);
    const bytes = await noisePng(4, 4, 2);
    const look = [text("look"), picture(bytes.toString("base64"))];
    store.putSegment("ada", 0, ENTRY, [said("u1", "user", look)]);
    const cached = join(imageBlobDir(cache, "ada"), `${sha256Hex(bytes)}.png`);
    const long_ago = new Date("2026-01-01T00:00:00Z");
    utimesSync(cached, long_ago, long_ago);
    expect(store.readSegment("ada", 0)[0]?.content_blocks).toEqual(look);
    expect(statSync(cached).mtimeMs).toBe(long_ago.getTime());
    await rm(cached);
    expect(store.readSegment("ada", 0)[0]?.content_blocks).toEqual([text("look"), text(`[image omitted: ${sha256Hex(bytes).slice(0, 12)}.png — no longer cached]`)]);
    store.close();
  });

  test("pictures archived before the image cache existed are moved into it, and only a pass that moved some tidies unused bodies away", async () => {
    const plain = await storedAt();
    plain.store.putSegment("ada", 0, ENTRY, [said("u1", "user", "look")]);
    const stray = (path: string): void => {
      const db = new Database(path);
      try {
        db.query("INSERT INTO history_blobs (hash, size, compressed, data) VALUES ('stray', 1, 0, ?1)").run(new Uint8Array([1]));
      } finally {
        db.close();
      }
    };
    stray(plain.path);
    const plainCache = join(plain.data, "..", `${crypto.randomUUID()}-cache`);
    expect(plain.store.referenceInlineImages(plainCache)).toBe(0);
    expect(unusedBodies(plain.path)).toBe(1);
    plain.store.close();

    const { store, path, data } = await storedAt();
    const bytes = await noisePng(4, 4, 3);
    const look = [text("look"), picture(bytes.toString("base64"))];
    store.putSegment("ada", 0, ENTRY, [said("u1", "user", "hello"), said("a1", "assistant", look, { alternatives: [option([text("before")]), option(look)], alt_index: 1 })]);
    stray(path);
    const cache = join(data, "..", `${crypto.randomUUID()}-cache`);
    useImageCacheFor(data, cache);
    expect(store.referenceInlineImages(cache)).toBe(1);
    expect(unusedBodies(path)).toBe(0);
    const reply = (): Message | undefined => store.readSegment("ada", 0)[1];
    expect([reply()?.content_blocks, reply()?.alternatives?.[1]?.content_blocks]).toEqual([look, look]);
    await rm(join(imageBlobDir(cache, "ada"), `${sha256Hex(bytes)}.png`));
    const gone = [text("look"), text(`[image omitted: ${sha256Hex(bytes).slice(0, 12)}.png — no longer cached]`)];
    expect([reply()?.content_blocks, reply()?.alternatives?.[1]?.content_blocks]).toEqual([gone, gone]);
    store.close();
  });
});
