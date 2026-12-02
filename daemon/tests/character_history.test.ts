import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { archiveKey, threadDataDir } from "../src/config/dirs.ts";
import { CharacterHistoryReader } from "../src/engine/character_history.ts";
import { HISTORY_DB_FILE, HistoryStore } from "../src/engine/history_store.ts";
import type { Message } from "../src/engine/types.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { closeStorageConnections } from "../src/storage/store.ts";
import { handlesUnder } from "./support/handles.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

const NOW = "2026-11-24T12:00:00.000Z";

const said = (id: string, role: Message["role"] = "user"): Message => ({
  msg_id: id, role, content: id, images: [], content_blocks: [{ type: "text", text: id }], timestamp: NOW,
});

function dataDir(): string {
  const data = testTmp(`character-history-${crypto.randomUUID()}`);
  mkdirSync(data, { recursive: true });
  return data;
}

const refFor = (data: string) => ({ character: "ada", dbPath: join(data, HISTORY_DB_FILE), mainConversationDir: threadDataDir(data, "ada", "main") });

function archived(threads: Record<string, Message[]>): string {
  const data = dataDir();
  initializeDatabase(data);
  const history = HistoryStore.open(join(data, HISTORY_DB_FILE));
  try {
    for (const [thread, messages] of Object.entries(threads)) history.putSegment(archiveKey("ada", thread), 0, { file: HISTORY_DB_FILE, compacted_at: NOW }, messages);
  } finally {
    history.close();
  }
  return data;
}

describe("a character's whole archive", () => {
  const opened: CharacterHistoryReader[] = [];
  afterEach(() => {
    for (const reader of opened.splice(0)) reader.close();
  });

  test("reads the home thread's segments from its own archive and another thread's from the store, by ordinal too", async () => {
    const data = archived({ main: [said("u-home"), said("a-home", "assistant")], side: [said("u-side"), said("a-side", "assistant")] });
    const reader = await CharacterHistoryReader.load(refFor(data));
    opened.push(reader);
    expect((await reader.readSegment("ada", 0)).map((message) => message.msg_id)).toEqual(["u-home", "a-home"]);
    expect([...reader.readSegmentOrdinals("ada", 0, [1]).values()].map((message) => message.msg_id)).toEqual(["a-home"]);
    expect([...reader.readSegmentOrdinals("ada/side", 0, [0]).values()].map((message) => message.msg_id)).toEqual(["u-side"]);
    expect(() => reader.readSegmentOrdinals("ada", 4, [0])).toThrow("segment index 4");
  });

  test("refuses an archive that belongs to another character", async () => {
    const data = archived({ main: [said("u-home")] });
    const reader = await CharacterHistoryReader.load(refFor(data));
    opened.push(reader);
    expect(String(await rejectionOf(reader.readSegment("bob/side", 0)))).toBe("Error: archive bob/side does not belong to ada");
    expect(() => reader.readSegmentOrdinals("bob/side", 0, [0])).toThrow("archive bob/side does not belong to ada");
  });

  test("sums up the home thread and each other thread once", async () => {
    const data = archived({ main: [said("u-home")], side: [said("u-side")] });
    const reader = await CharacterHistoryReader.load(refFor(data));
    opened.push(reader);
    expect((JSON.parse(reader.archiveDigest()) as [string, string][]).map(([key]) => key)).toEqual(["ada", "ada/side"]);
  });

  test("with no history database reads as empty and makes none", async () => {
    const data = dataDir();
    const reader = await CharacterHistoryReader.load(refFor(data));
    opened.push(reader);
    expect([reader.entries(), await reader.readSegment("ada/side", 0), reader.readSegmentOrdinals("ada/side", 0, [0]).size]).toEqual([[], [], 0]);
    expect(existsSync(join(data, HISTORY_DB_FILE))).toBe(false);
  });

  test("that can't open the store leaves nothing open behind it", async () => {
    const data = archived({ main: [said("u-home")] });
    const open = HistoryStore.open.bind(HistoryStore);
    let opens = 0;
    const failing = spyOn(HistoryStore, "open").mockImplementation((path) => {
      opens += 1;
      if (opens === 2) throw new Error("the store is locked");
      return open(path);
    });
    try {
      expect(String(await rejectionOf(CharacterHistoryReader.load(refFor(data))))).toBe("Error: the store is locked");
    } finally {
      failing.mockRestore();
    }
    closeStorageConnections();
    expect(handlesUnder(data)).toBe(0);
  });
});
