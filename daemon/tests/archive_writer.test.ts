import { describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { archiveAndRetain, conversationManager } from "../src/memory/compaction/archive.ts";
import { ConversationEngine } from "../src/engine/conversation.ts";
import { HistoryStore } from "../src/engine/history_store.ts";
import type { Message } from "../src/engine/types.ts";
import { closeStorageConnections } from "../src/storage/store.ts";
import { handlesUnder } from "./support/handles.ts";
import { outcomeOf } from "./support/outcome.ts";
import { conversationOf, readConversation, writeConversation } from "../src/storage/conversations.ts";
import * as conversations from "../src/storage/conversations.ts";

const stamp = "2026-09-20T00:00:00Z";
const messages: Message[] = Array.from({ length: 4 }, (_, i) => ({
  msg_id: `m${i}`, role: i % 2 === 0 ? "user" : "assistant", timestamp: stamp,
  content: `turn ${i}`, content_blocks: [{ type: "text", text: `turn ${i}` }], images: [], version: `mv_${i}`,
}));
const jsonl = (rows: Message[]) => rows.map(row => JSON.stringify(row) + "\n").join("");

for (const keep of [0, 1, 4, 10]) {
  test(`archiving with ${keep} retained messages survives a conversation restart`, async () => {
    const data = await mkdtemp(join(tmpdir(), "shore-archive-writer-"));
    const dir = join(data, "ada/threads/main");
    await mkdir(dir, { recursive: true });
    const active = conversationOf(data, "ada", "main");
    writeConversation(active, jsonl(messages));
    const location = { dbPath: join(data, "shore.db"), archiveKey: "ada" };
    const id = await archiveAndRetain(dir, location, keep, jsonl(messages), () => stamp, () => "next", "archive-once");
    expect(id).toBe("next");
    const retained = Math.min(keep, messages.length);
    expect(readConversation(active)).toBe(jsonl(messages.slice(messages.length - retained)));
    const engine = await ConversationEngine.load("ada", data);
    expect(engine.messages().map(row => row.msg_id)).toEqual(messages.slice(messages.length - retained).map(row => row.msg_id));
    const history = HistoryStore.open(location.dbPath);
    try {
      expect(history.segmentCount("ada")).toBe(retained < messages.length ? 1 : 0);
      if (retained < messages.length) {
        expect(history.readSegment("ada", 0).map(row => row.msg_id)).toEqual(messages.slice(0, messages.length - retained).map(row => row.msg_id));
        expect(history.hasCompactionOperation("ada", "archive-once")).toBe(true);
      }
    } finally { history.close(); }
  });
}

test("blank lines between messages are not counted as messages to keep", async () => {
  const data = await mkdtemp(join(tmpdir(), "shore-archive-blank-"));
  const dir = join(data, "ada/threads/main");
  await mkdir(dir, { recursive: true });
  const active = conversationOf(data, "ada", "main");
  const spaced = messages.map(row => JSON.stringify(row) + "\n\n").join("");
  writeConversation(active, spaced);
  await archiveAndRetain(dir, { dbPath: join(data, "shore.db"), archiveKey: "ada" }, 2, spaced, () => stamp, () => "next", "spaced");
  expect(readConversation(active)).toBe(jsonl(messages.slice(2)));
});

test("a log saved with Windows line endings archives and keeps the same messages, and is written back with plain ones", async () => {
  const data = await mkdtemp(join(tmpdir(), "shore-archive-crlf-"));
  const dir = join(data, "ada/threads/main");
  await mkdir(dir, { recursive: true });
  const active = conversationOf(data, "ada", "main");
  const crlf = messages.map(row => JSON.stringify(row) + "\r\n").join("");
  writeConversation(active, crlf);
  const location = { dbPath: join(data, "shore.db"), archiveKey: "ada" };
  await archiveAndRetain(dir, location, 2, crlf, () => stamp, () => "next", "crlf");
  expect(readConversation(active)).toBe(jsonl(messages.slice(2)));
  const history = HistoryStore.open(location.dbPath);
  try { expect(history.readSegment("ada", 0).map(row => row.content)).toEqual(["turn 0", "turn 1"]); }
  finally { history.close(); }
});

test("retrying a completed compaction does not create another archive segment", async () => {
  const data = await mkdtemp(join(tmpdir(), "shore-archive-retry-"));
  const dir = join(data, "ada/threads/main");
  await mkdir(dir, { recursive: true });
  const location = { dbPath: join(data, "shore.db"), archiveKey: "ada" };
  writeConversation(conversationOf(data, "ada", "main"), jsonl(messages));
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await archiveAndRetain(dir, location, 2, jsonl(messages), () => stamp, () => "next", "same-operation");
  }
  const history = HistoryStore.open(location.dbPath);
  try { expect(history.segmentCount("ada")).toBe(1); }
  finally { history.close(); }
});

describe("what the archive writer records and refuses", () => {
  async function conversation(name: string, content = jsonl(messages)): Promise<{ data: string; dir: string; active: ReturnType<typeof conversationOf>; dbPath: string }> {
    const data = await mkdtemp(join(tmpdir(), `shore-archive-${name}-`));
    const dir = join(data, "ada/threads/main");
    await mkdir(dir, { recursive: true });
    const active = conversationOf(data, "ada", "main");
    writeConversation(active, content);
    return { data, dir, active, dbPath: join(data, "shore.db") };
  }

  test("the conversation manager passes on an exclusion and a note, and an archive without them has neither", async () => {
    const { dir, active, dbPath } = await conversation("manager");
    const manager = conversationManager(dir, { dbPath, archiveKey: "ada" }, () => stamp, () => "next");
    await manager.archiveAndRetain("ada", { keepLastN: 2, activeContent: jsonl(messages), excluded: true, note: "a note" });
    const after = readConversation(active);
    writeConversation(active, after + jsonl([{ ...messages[0] as Message, msg_id: "m4" }]));
    await manager.archiveAndRetain("ada", { keepLastN: 1, activeContent: (readConversation(active) ?? "") });
    const history = HistoryStore.open(dbPath);
    try {
      expect(history.entry("ada", 0)).toMatchObject({ excluded: true, note: "a note" });
      expect(history.entry("ada", 1)?.excluded).not.toBe(true);
      expect(history.entry("ada", 1)).not.toHaveProperty("note");
    } finally {
      history.close();
    }
  });

  test("with nothing to archive the conversation is still rewritten without its blank lines, and a loaded conversation sees it", async () => {
    const spaced = messages.map((row) => JSON.stringify(row) + "\n\n").join("");
    const { data, dir, active, dbPath } = await conversation("nothing", spaced);
    const engine = await ConversationEngine.load("ada", data);
    await archiveAndRetain(dir, { dbPath, archiveKey: "ada" }, 10, spaced, () => stamp, () => "next");
    expect(readConversation(active)).toBe(jsonl(messages));
    const kept = await conversation("loaded");
    const loaded = await ConversationEngine.load("ada", kept.data);
    await archiveAndRetain(kept.dir, { dbPath: kept.dbPath, archiveKey: "ada" }, 1, jsonl(messages), () => stamp, () => "next");
    expect(loaded.messages().map((row) => row.msg_id)).toEqual(["m3"]);
    expect(engine.messages()).toHaveLength(4);
  });

  test("a retained-messages write that fails is reported, and the archive it began is taken back", async () => {
    for (const keep of [2, 10]) {
      const { dir, dbPath } = await conversation(`unwritable-${String(keep)}`);
      const write = spyOn(conversations, "writeConversation").mockImplementation(() => {
        throw new Error("disk full");
      });
      try {
        expect(await outcomeOf(archiveAndRetain(dir, { dbPath, archiveKey: "ada" }, keep, jsonl(messages), () => stamp, () => "next"))).toThrow("failed to write retained messages: disk full");
      } finally {
        write.mockRestore();
      }
      const history = HistoryStore.open(dbPath);
      try {
        expect(history.segmentCount("ada")).toBe(0);
        expect(history.pendingCompactionSegment("ada")).toBeUndefined();
      } finally {
        history.close();
      }
    }
  });

  test("a compaction a crash left pending is settled before the next one, and nothing stays open", async () => {
    const { data, dir, dbPath } = await conversation("pending");
    const crashed = HistoryStore.open(dbPath);
    crashed.beginCompaction("ada", { file: "shore.db", compacted_at: stamp }, [messages[0] as Message], jsonl(messages), jsonl(messages.slice(1)));
    crashed.close();
    closeStorageConnections();
    const before = handlesUnder(data);
    await archiveAndRetain(dir, { dbPath, archiveKey: "ada" }, 2, jsonl(messages), () => stamp, () => "next");
    closeStorageConnections();
    expect(handlesUnder(data)).toBe(before);
    const history = HistoryStore.open(dbPath);
    try {
      expect(history.segmentCount("ada")).toBe(1);
      expect(history.readSegment("ada", 0).map((row) => row.msg_id)).toEqual(["m0", "m1"]);
      expect(history.pendingCompactionSegment("ada")).toBeUndefined();
    } finally {
      history.close();
    }
  });
});
