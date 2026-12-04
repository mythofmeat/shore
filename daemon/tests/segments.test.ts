import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { archiveKey } from "../src/config/dirs.ts";
import { HISTORY_DB_FILE, HistoryStore } from "../src/engine/history_store.ts";
import { threadArchive } from "../src/engine/segments.ts";
import type { Message } from "../src/engine/types.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { withStorage } from "../src/storage/store.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";
import { conversationOf, writeConversation } from "../src/storage/conversations.ts";

const NOW = "2026-11-24T12:00:00.000Z";

const said = (id: string, role: Message["role"]): Message => ({
  msg_id: id, role, content: id, images: [], content_blocks: [{ type: "text", text: id }], timestamp: NOW,
});

function dataDir(): string {
  const data = testTmp(`segments-${crypto.randomUUID()}`);
  mkdirSync(data, { recursive: true });
  return data;
}

function archived(segments: Message[][]): string {
  const data = dataDir();
  initializeDatabase(data);
  const history = HistoryStore.open(join(data, HISTORY_DB_FILE));
  try {
    segments.forEach((messages, idx) => { history.putSegment(archiveKey("ada", "main"), idx, { file: HISTORY_DB_FILE, compacted_at: NOW }, messages); });
  } finally {
    history.close();
  }
  return data;
}

describe("a thread's archive", () => {
  test("with no history database reads as empty, and makes none", async () => {
    const data = dataDir();
    const reader = await threadArchive(data, "ada", "main");
    try {
      expect([reader.segmentCount(), reader.turnCount(0), reader.startForTurns(0, 7, 2)]).toEqual([0, 0, 7]);
      expect(reader.readDisplayRange(0, 0, 5)).toEqual({ messages: [], metrics: { segments_read: 0, rows_read: 0, decoded_body_bytes: 0 } });
      expect(String(await rejectionOf(reader.readSegment(0)))).toBe("MessageNotFound: message not found: segment index 0");
      expect(() => reader.readSegmentOrdinals(0, [0])).toThrow("segment index 0");
    } finally {
      reader.close();
    }
    expect(existsSync(join(data, HISTORY_DB_FILE))).toBe(false);
  });

  test("knows each segment's neighbours, its turns and where its last turns start, and refuses a segment it doesn't have", async () => {
    const data = archived([
      [said("u1", "user"), said("a1", "assistant"), said("u2", "user"), said("a2", "assistant")],
      [said("u3", "user"), said("a3", "assistant")],
      [said("u4", "user"), said("a4", "assistant")],
    ]);
    const reader = await threadArchive(data, "ada", "main");
    try {
      expect([reader.entryBefore(1)?.idx, reader.entryAfter(1)?.idx, reader.entryBefore(0)?.idx, reader.entryAfter(2)?.idx]).toEqual([0, 2, undefined, undefined]);
      expect([reader.turnCount(0), reader.turnCount(1)]).toEqual([2, 1]);
      expect(reader.startForTurns(0, 4, 1)).toBe(2);
      expect(String(await rejectionOf(reader.readSegment(5)))).toBe("MessageNotFound: message not found: segment index 5");
      expect(() => reader.readSegmentOrdinals(5, [0])).toThrow("segment index 5");
    } finally {
      reader.close();
    }
  });

  test("finishes a compaction that was cut short once the conversation already holds what it left behind", async () => {
    const data = archived([]);
    const history = HistoryStore.open(join(data, HISTORY_DB_FILE));
    history.beginCompaction(archiveKey("ada", "main"), { file: HISTORY_DB_FILE, compacted_at: NOW }, [said("u1", "user")], "before\n", "after\n");
    history.close();
    writeConversation(conversationOf(data, "ada", "main"), "after\n");
    const reader = await threadArchive(data, "ada", "main");
    try {
      expect(reader.segmentCount()).toBe(1);
    } finally {
      reader.close();
    }
  });

  test("that can't be opened, or whose conversation can't be read, says why instead of reading as empty", async () => {
    const notADirectory = join(dataDir(), "data");
    writeFileSync(notADirectory, "");
    expect((await rejectionOf(threadArchive(notADirectory, "ada", "main")) as NodeJS.ErrnoException).code).toBe("ENOTDIR");

    const data = archived([]);
    withStorage(data, (db) => {
      db.run("INSERT INTO conversations VALUES ('ada', 'main', 1)");
      db.run("INSERT INTO conversation_lines VALUES ('ada', 'main', 0, ?1)", [new Uint8Array([1, 2, 3])]);
    });
    expect(await rejectionOf(threadArchive(data, "ada", "main"))).toBeInstanceOf(Error);
  });
});
