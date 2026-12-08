import { Database } from "bun:sqlite";
import { afterEach, describe, expect, jest, mock, setSystemTime, spyOn, test } from "bun:test";
import { chmodSync, existsSync, rmSync, statSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { archiveKey, threadDataDir } from "../src/config/dirs.ts";
import { HISTORY_DB_FILE, HistoryStore, type SegmentEntry } from "../src/engine/history_store.ts";
import { sealThread } from "../src/engine/sealed.ts";
import { createThread } from "../src/engine/threads.ts";
import { serializeMessages } from "../src/engine/message_store.ts";
import type { Message } from "../src/engine/types.ts";
import { ledgerFor } from "../src/ledger/record.ts";
import { indexedMessages, messageText, refreshHistoryIndex, withHistoryIndexLock } from "../src/memory/history_index.ts";
import { HistoryIndexService, type HistoryIndexRegistration } from "../src/memory/history_index_service.ts";
import { shoreLog } from "../src/log.ts";
import { conversationOf, writeConversation } from "../src/storage/conversations.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { insertEvent, withStorage } from "../src/storage/store.ts";
import { Texts, useCharacterTexts } from "../src/texts/texts.ts";
import { outcomeOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

function message(id: string, text: string, minute: number | string, extra: Partial<Message> = {}): Message {
  const timestamp = typeof minute === "string" ? minute : new Date(Date.parse("2026-11-01T09:00:00Z") + minute * 60_000).toISOString();
  return { msg_id: id, role: id.startsWith("u") ? "user" : "assistant", content: text, images: [], content_blocks: [{ type: "text", text }], timestamp, ...extra };
}

interface Archive {
  root: string;
  data: string;
  cache: string;
  indexPath: string;
  ref: { character: string; dbPath: string; mainConversationDir: string };
  put: (thread: string, idx: number, messages: Message[], entry?: Partial<SegmentEntry>) => void;
  live: (thread: string, messages: Message[]) => void;
  refresh: (zone?: string) => Promise<boolean>;
  rows: <T>(sql: string, ...params: (string | number)[]) => T[];
}

async function archive(): Promise<Archive> {
  const root = testTmp(`history-index-${crypto.randomUUID()}`);
  const data = join(root, "data");
  const cache = join(root, "cache");
  await mkdir(join(data, "frank"), { recursive: true });
  await mkdir(cache, { recursive: true });
  initializeDatabase(data);
  const dbPath = join(data, HISTORY_DB_FILE);
  const indexPath = join(cache, "chat_logs.db");
  const ref = { character: "frank", dbPath, mainConversationDir: threadDataDir(data, "frank", "main") };
  return {
    root,
    data,
    cache,
    indexPath,
    ref,
    put: (thread, idx, messages, entry = {}) => {
      const store = HistoryStore.open(dbPath);
      try {
        store.putSegment(archiveKey("frank", thread), idx, { file: HISTORY_DB_FILE, compacted_at: "2026-11-05T10:00:00Z", ...entry }, messages);
      } finally {
        store.close();
      }
    },
    live: (thread, messages) => { writeConversation(conversationOf(data, "frank", thread), serializeMessages(messages)); },
    refresh: async (zone = "UTC") => await refreshHistoryIndex(ref, indexPath, { zone }),
    rows: <T>(sql: string, ...params: (string | number)[]): T[] => {
      const db = new Database(indexPath, { readonly: true });
      try {
        return db.query(sql).all(...params) as T[];
      } finally {
        db.close();
      }
    },
  };
}

function thought(id: string, minute: number, thinking: string, calls: { id: string; name: string; input: Record<string, unknown> }[], text = ""): Message {
  return message(id, text, minute, {
    content_blocks: [
      { type: "thinking", thinking, signature: "s" },
      ...calls.map((call) => ({ type: "tool_use" as const, ...call })),
      ...(text === "" ? [] : [{ type: "text" as const, text }]),
    ],
  });
}

function results(id: string, minute: number, answers: { id: string; content: string; failed?: boolean }[]): Message {
  return message(id, "", minute, {
    content_blocks: answers.map((answer) => ({ type: "tool_result" as const, tool_use_id: answer.id, content: answer.content, ...(answer.failed === true ? { is_error: true } : {}) })),
  });
}

const record = (w: Archive, thread = "main") =>
  w.rows<{ kind: string; conversation: number | null; message_id: string; text: string | null; tool: string | null }>(
    "SELECT kind, conversation, message_id, text, tool FROM record WHERE thread = ?1", thread,
  ).map((row) => [row.kind, row.conversation, row.message_id, row.text ?? row.tool]);

describe("what the chat logs hold", () => {
  test("each archived conversation's messages, thinking and tool calls with their results, in order, then the conversation going on now", async () => {
    const w = await archive();
    w.put("main", 0, [
      message("u1", "is the lamp lit?", 0),
      thought("a1", 1, "I should look.", [{ id: "t1", name: "bash", input: { command: "cat lamp" } }, { id: "t2", name: "read", input: { file_path: "gone.md" } }]),
      results("u2", 2, [{ id: "t1", content: "lit" }, { id: "t2", content: "no such file", failed: true }]),
      message("a2", "It is lit.", 3),
    ], { label: "The lamp", note: "kept" });
    w.live("main", [message("u3", "and the door?", 10), message("a3", "Shut.", 11)]);
    expect(await w.refresh()).toBe(true);
    expect(record(w)).toEqual([
      ["message", 0, "u1", "is the lamp lit?"],
      ["thinking", 0, "a1", "I should look."],
      ["tool_call", 0, "a1", "bash"],
      ["tool_call", 0, "a1", "read"],
      ["message", 0, "a2", "It is lit."],
      ["message", null, "u3", "and the door?"],
      ["message", null, "a3", "Shut."],
    ]);
    expect(w.rows("SELECT tool, input, result, failed, message_id FROM tool_calls")).toEqual([
      { tool: "bash", input: '{"command":"cat lamp"}', result: "lit", failed: 0, message_id: "a1" },
      { tool: "read", input: '{"file_path":"gone.md"}', result: "no such file", failed: 1, message_id: "a1" },
    ]);
    expect(w.rows("SELECT speaker, at FROM messages WHERE message_id IN ('u1', 'a2')")).toEqual([
      { speaker: "user", at: "2026-11-01 09:00:00" },
      { speaker: "character", at: "2026-11-01 09:03:00" },
    ]);
    expect(w.rows("SELECT thread, number, label, note, started_at, turns FROM conversations")).toEqual([
      { thread: "main", number: 0, label: "The lamp", note: "kept", started_at: "2026-11-01 09:00:00", turns: 1 },
    ]);
    expect(await w.refresh()).toBe(false);
  });

  test("finds words in what was said, and not in thinking or tool calls", async () => {
    const w = await archive();
    w.live("main", [
      message("u1", "The lighthouse keeper's café", 0),
      thought("a1", 1, "lighthouse thoughts", [{ id: "t1", name: "bash", input: { command: "grep lighthouse" } }], "Morning."),
    ]);
    await w.refresh();
    const found = (words: string) => w.rows<{ message_id: string }>(
      "SELECT m.message_id FROM messages m JOIN messages_fts f ON f.rowid = m.id WHERE messages_fts MATCH ?1", words,
    ).map((row) => row.message_id);
    expect(found("lighthouse")).toEqual(["u1"]);
    expect(found("cafe")).toEqual(["u1"]);
    expect(found("morning")).toEqual(["a1"]);
  });

  test("leaves out excluded conversations, keeps what opened a wake as a wake, and marks what a wake said", async () => {
    const w = await archive();
    w.put("main", 0, [message("u1", "hidden", 0)], { excluded: true });
    w.put("main", 1, [
      message("u2", "[Wake: check the tide]", 5, { origin: "autonomous" }),
      message("a2", "The tide is out.", 6, { origin: "autonomous" }),
    ]);
    await w.refresh();
    expect(record(w)).toEqual([["wake", 1, "u2", "[Wake: check the tide]"], ["message", 1, "a2", "The tide is out."]]);
    expect(w.rows("SELECT text FROM wakes")).toEqual([{ text: "[Wake: check the tide]" }]);
    expect(w.rows("SELECT message_id, wake FROM messages")).toEqual([{ message_id: "a2", wake: 1 }]);
  });

  test("holds a message archived and still in the conversation going on now once, and takes in again only a conversation that changed", async () => {
    const w = await archive();
    const first = [message("u1", "one", 0), message("a1", "two", 1)];
    w.put("main", 0, first);
    w.put("main", 1, [message("u2", "three", 2)]);
    w.live("main", [...first, message("u3", "four", 3)]);
    await w.refresh();
    expect(record(w).map(([, conversation, id]) => [conversation, id])).toEqual([[0, "u1"], [0, "a1"], [1, "u2"], [null, "u3"]]);
    const ids = () => w.rows<{ id: number; message_id: string }>("SELECT id, message_id FROM entries ORDER BY id");
    const before = ids();
    w.put("main", 1, [message("u2", "three, again", 2)]);
    await w.refresh();
    expect(record(w).map(([, , id, text]) => [id, text])).toEqual([["u1", "one"], ["a1", "two"], ["u2", "three, again"], ["u3", "four"]]);
    expect(ids().filter((row) => row.message_id === "u1" || row.message_id === "a1")).toEqual(before.filter((row) => row.message_id === "u1" || row.message_id === "a1"));
  });

  test("replaces the conversation going on now from its first change, and keeps what came before it", async () => {
    const w = await archive();
    w.live("main", [message("u1", "one", 0), message("a1", "two", 1), message("u2", "three", 2)]);
    await w.refresh();
    const kept = w.rows<{ id: number }>("SELECT id FROM entries WHERE message_id = 'u1'");
    w.live("main", [message("u1", "one", 0), message("a1", "two, edited", 1)]);
    await w.refresh();
    expect(record(w).map(([, , id, text]) => [id, text])).toEqual([["u1", "one"], ["a1", "two, edited"]]);
    expect(w.rows("SELECT id FROM entries WHERE message_id = 'u1'")).toEqual(kept);
  });

  test("gives times in the zone asked for, and is made again when the zone changes", async () => {
    const w = await archive();
    w.live("main", [message("u1", "one", 0)]);
    await w.refresh("Australia/Canberra");
    expect(w.rows("SELECT at FROM messages")).toEqual([{ at: "2026-11-01 20:00:00" }]);
    await w.refresh("America/New_York");
    expect(w.rows("SELECT at FROM messages")).toEqual([{ at: "2026-11-01 04:00:00" }]);
  });

  test("is made again when the character's wording for a picture changes", async () => {
    const w = await archive();
    w.live("main", [message("u1", "look", 0, { images: [{ path: join(w.root, "gone", "lamp.png"), name: "lamp.png" }] })]);
    await w.refresh();
    expect(record(w)).toEqual([["message", null, "u1", "[picture: lamp.png]\nlook"]]);
    try {
      useCharacterTexts((character) => character === "frank" ? Texts.from({ picture: "(a picture: {{path}})" }) : new Texts());
      await w.refresh();
      expect(record(w)).toEqual([["message", null, "u1", "(a picture: lamp.png)\nlook"]]);
    } finally {
      useCharacterTexts(() => new Texts());
    }
  });

  test("names a picture the user's own words placed only where they placed it", async () => {
    const w = await archive();
    w.live("main", [message("u1", "![[lamp.png]]", 0, { images: [{ path: join(w.root, "gone", "abc.png"), name: "IMG_1.png", embed: "![[lamp.png]]" }] })]);
    await w.refresh();
    expect(record(w)).toEqual([["message", null, "u1", "[picture: IMG_1.png]"]]);
  });

  test("names a file the user sent, giving its path only while Shore keeps it", async () => {
    const w = await archive();
    const kept = join(w.root, "notes.md");
    writeFileSync(kept, "words");
    const sent = message("u1", "look", 0, { images: [{ path: kept, name: "notes.md", file: true }, { path: join(w.root, "gone.pdf"), name: "plan.pdf", file: true }] });
    w.live("main", [sent]);
    await w.refresh();
    expect(record(w)).toEqual([["message", null, "u1", `[attachment: notes.md at ${kept}]\n[attachment: plan.pdf]\nlook`]]);
    rmSync(kept);
    expect(messageText(sent, new Texts())).toBe("[attachment: notes.md]\n[attachment: plan.pdf]\nlook");
    writeFileSync(kept, "words");
    expect(messageText(message("u2", "a picture", 1, { images: [{ path: kept, name: "lamp.png" }] }), new Texts())).toBe(`[picture: ${kept}]\na picture`);
  });

  test("lists the threads, and a sealed thread by its label and opening time, holding nothing said in it until it opens", async () => {
    const w = await archive();
    await createThread(w.data, "frank", "ring", "2026-11-01T00:00:00Z");
    w.live("ring", [message("u1", "a ring", 0)]);
    await w.refresh();
    expect(record(w, "ring")).toEqual([["message", null, "u1", "a ring"]]);
    await sealThread(w.data, "frank", { id: "gift", label: "Something for you", unsealAt: Date.parse("2026-12-24T08:00:00Z") }, Date.parse("2026-11-01T00:00:00Z"));
    w.live("gift", [message("u2", "a secret", 1)]);
    await w.refresh();
    expect(w.rows("SELECT id, kind FROM threads ORDER BY id")).toEqual([{ id: "main", kind: "home" }, { id: "ring", kind: null }]);
    expect(w.rows("SELECT id, label, unseal_at FROM sealed")).toEqual([{ id: "gift", label: "Something for you", unseal_at: "2026-12-24 08:00:00" }]);
    expect(w.rows("SELECT count(*) AS n FROM entries WHERE thread = 'gift'")).toEqual([{ n: 0 }]);
    expect(w.rows("SELECT last_user_message_at FROM threads WHERE id = 'ring'")).toEqual([{ last_user_message_at: "2026-11-01 09:00:00" }]);
  });

  test("holds the character's model calls from the ledger, and no other character's", async () => {
    const w = await archive();
    const ledger = ledgerFor(w.ref.dbPath);
    if (ledger === null) throw new Error("the ledger did not open");
    const call = (character: string, model: string): void => {
      ledger.record({
        provider: "anthropic", model, call_type: "message", character, finish_reason: "end_turn", thinking_enabled: false,
        usage: { input_tokens: 10, output_tokens: 5, cache_read_tokens: 0, cache_creation_tokens: 0 }, timing: { total_ms: 1500, time_to_first_token_ms: 1 },
      }, () => new Date("2026-11-01T09:00:00Z"));
    };
    call("frank", "claude-one");
    call("ada", "claude-other");
    await w.refresh();
    call("frank", "claude-two");
    await w.refresh();
    expect(w.rows("SELECT at, model, kind, input_tokens, output_tokens, seconds FROM usage")).toEqual([
      { at: "2026-11-01 09:00:00", model: "claude-one", kind: "message", input_tokens: 10, output_tokens: 5, seconds: 1.5 },
      { at: "2026-11-01 09:00:00", model: "claude-two", kind: "message", input_tokens: 10, output_tokens: 5, seconds: 1.5 },
    ]);
  });

  test("is a file anyone can read, and one from an older Shore is made afresh", async () => {
    const w = await archive();
    w.live("main", [message("u1", "one", 0)]);
    await w.refresh();
    expect(statSync(w.indexPath).mode & 0o777).toBe(0o644);
    const db = new Database(w.indexPath, { readwrite: true });
    db.run("UPDATE metadata SET value = 'old' WHERE key = 'version'");
    db.run("DELETE FROM entries");
    db.close();
    expect(await w.refresh()).toBe(true);
    expect(indexedMessages(w.indexPath)).toBe(1);
    chmodSync(w.indexPath, 0o600);
    await w.refresh();
    expect(statSync(w.indexPath).mode & 0o777).toBe(0o644);
  });

  test("says whether anything changed: what was said, the thread list, the ledger or the wake log", async () => {
    const w = await archive();
    w.live("main", [message("u1", "one", 0)]);
    expect(await w.refresh()).toBe(true);
    expect(await w.refresh()).toBe(false);
    w.live("main", [message("u1", "one", 0), message("a1", "two", 1)]);
    expect(await w.refresh()).toBe(true);
    await sealThread(w.data, "frank", { id: "gift", label: "For you", unsealAt: Date.parse("2099-12-24T08:00:00Z") }, Date.parse("2026-11-01T00:00:00Z"));
    w.put("gift", 0, [message("u9", "a secret", 0)]);
    expect(await w.refresh()).toBe(true);
    expect(await w.refresh()).toBe(false);
    ledgerFor(w.ref.dbPath)?.record({
      provider: "anthropic", model: "claude-one", call_type: "message", character: "frank", finish_reason: "end_turn", thinking_enabled: false,
      usage: { input_tokens: 10, output_tokens: 5, cache_read_tokens: 0, cache_creation_tokens: 0 }, timing: { total_ms: 1500, time_to_first_token_ms: 1 },
    }, () => new Date("2026-11-01T09:00:00Z"));
    expect(await w.refresh()).toBe(true);
    expect(await w.refresh()).toBe(false);
    withStorage(w.data, (db) => { insertEvent(db, { character: "frank", kind: "wake", timestamp: "2026-11-01T09:00:00Z", content: JSON.stringify({ kind: "fired", detail: "Trim the lamp." }) }); });
    expect(await w.refresh()).toBe(true);
    expect(await w.refresh()).toBe(false);
  });

  test("holds the wake log's events, passing over any it can't make out", async () => {
    const w = await archive();
    withStorage(w.data, (db) => {
      for (const content of [
        JSON.stringify({ kind: "fired", detail: "Trim the lamp." }), "not json", JSON.stringify({ kind: "fired" }), JSON.stringify({ detail: "no kind" }),
        JSON.stringify({ kind: 3, detail: "a number" }), JSON.stringify({ kind: "fired", detail: 4 }),
      ]) insertEvent(db, { character: "frank", kind: "wake", timestamp: "2026-11-01T09:00:00Z", content });
      insertEvent(db, { character: "ada", kind: "wake", timestamp: "2026-11-01T09:00:00Z", content: JSON.stringify({ kind: "fired", detail: "Not frank's." }) });
    });
    await w.refresh();
    expect(w.rows("SELECT at, kind, detail FROM wake_events")).toEqual([{ at: "2026-11-01 09:00:00", kind: "fired", detail: "Trim the lamp." }]);
  });

  test("a thread sealed after it was taken in is forgotten, and the list of sealed threads is replaced whole", async () => {
    const w = await archive();
    w.put("gift", 0, [message("u1", "a secret", 0)]);
    await w.refresh();
    expect(record(w, "gift")).toEqual([["message", 0, "u1", "a secret"]]);
    await sealThread(w.data, "frank", { id: "gift", label: "For you", unsealAt: Date.parse("2099-12-24T08:00:00Z") }, Date.parse("2026-11-01T00:00:00Z"));
    await w.refresh();
    await sealThread(w.data, "frank", { id: "ring", label: "A ring", unsealAt: Date.parse("2099-12-25T08:00:00Z") }, Date.parse("2026-11-01T00:00:00Z"));
    await w.refresh();
    expect(w.rows("SELECT count(*) AS n FROM entries WHERE thread = 'gift'")).toEqual([{ n: 0 }]);
    expect(w.rows("SELECT thread FROM conversations")).toEqual([]);
    expect(w.rows("SELECT thread FROM sources WHERE thread = 'gift'")).toEqual([]);
    expect(w.rows("SELECT id FROM sealed ORDER BY id")).toEqual([{ id: "gift" }, { id: "ring" }]);
  });

  test("a message archived in two conversations is held once, in the first", async () => {
    const w = await archive();
    w.put("main", 0, [message("u1", "one", 0)]);
    w.put("main", 1, [message("u1", "one", 0), message("a1", "two", 1)]);
    await w.refresh();
    expect(record(w).map(([, conversation, id]) => [conversation, id])).toEqual([[0, "u1"], [1, "a1"]]);
  });

  test("a character with no database yet has what it said taken in", async () => {
    const root = testTmp(`history-index-${crypto.randomUUID()}`);
    const data = join(root, "data");
    await mkdir(join(data, "frank"), { recursive: true });
    const ref = { character: "frank", dbPath: join(data, HISTORY_DB_FILE), mainConversationDir: threadDataDir(data, "frank", "main") };
    writeConversation(conversationOf(data, "frank", "main"), serializeMessages([message("u1", "one", 0)]));
    const indexPath = join(root, "cache", "chat_logs.db");
    expect(await refreshHistoryIndex(ref, indexPath, { zone: "UTC" })).toBe(true);
    expect(await refreshHistoryIndex(ref, indexPath, { zone: "UTC" })).toBe(false);
    expect(indexedMessages(indexPath)).toBe(1);
  });

  test("takes in a thread that has only an archive, under its own name, and again when its archive changes", async () => {
    const w = await archive();
    w.put("old", 0, [message("u1", "old words", 0)]);
    await w.refresh();
    expect(record(w, "old")).toEqual([["message", 0, "u1", "old words"]]);
    w.put("old", 0, [message("u1", "older words", 0)]);
    await w.refresh();
    expect(record(w, "old")).toEqual([["message", 0, "u1", "older words"]]);
  });

  test("a message's thinking and calls come before what it said, and one with no time of its own is put first", async () => {
    const w = await archive();
    w.live("main", [
      message("u1", "undated", "not a time"),
      thought("a1", 1, "hmm", [{ id: "t1", name: "bash", input: { command: "true" } }], "Done."),
    ]);
    await w.refresh();
    expect(record(w).map(([kind, , id]) => [kind, id])).toEqual([["message", "u1"], ["thinking", "a1"], ["tool_call", "a1"], ["message", "a1"]]);
    expect(w.rows("SELECT at, instant FROM entries WHERE message_id = 'u1'")).toEqual([{ at: "", instant: 0 }]);
  });

  test("keeps what went before in the conversation going on now, past messages that show nothing, and answers its calls later", async () => {
    const w = await archive();
    await createThread(w.data, "frank", "ring", "2026-11-01T00:00:00Z");
    w.live("ring", [message("u9", "a ring", 0)]);
    const first = [
      message("u1", "one", 0),
      results("u2", 1, [{ id: "t_stray", content: "nobody asked" }]),
      thought("a1", 2, "I should look.", [{ id: "t1", name: "bash", input: { command: "cat lamp" } }]),
      message("u3", "two", 3),
    ];
    w.live("main", first);
    await w.refresh();
    const ids = () => w.rows<{ id: number; message_id: string }>("SELECT id, message_id FROM entries WHERE thread = 'main' AND message_id IN ('u1', 'a1', 'u3') ORDER BY id");
    const before = ids();
    w.live("main", [...first, results("u4", 4, [{ id: "t1", content: "lit" }]), message("u5", "three", 5)]);
    await w.refresh();
    expect(ids()).toEqual(before);
    expect(w.rows("SELECT tool, result FROM tool_calls")).toEqual([{ tool: "bash", result: "lit" }]);
    expect(record(w).map(([, , id]) => id)).toEqual(["u1", "a1", "a1", "u3", "u5"]);
  });

  test("a thread with nothing left in it is no longer counted as taken in", async () => {
    const w = await archive();
    await createThread(w.data, "frank", "ring", "2026-11-01T00:00:00Z");
    w.live("main", [message("u1", "one", 0)]);
    w.live("ring", [message("u2", "a ring", 1)]);
    await w.refresh();
    expect(w.rows("SELECT thread FROM sources ORDER BY thread")).toEqual([{ thread: "main" }, { thread: "ring" }]);
    w.live("ring", []);
    await w.refresh();
    expect(w.rows("SELECT thread FROM sources ORDER BY thread")).toEqual([{ thread: "main" }]);
    expect(record(w, "ring")).toEqual([]);
  });

  test("a thread that can't be read fails the refresh, after the other threads are taken in", async () => {
    const w = await archive();
    await createThread(w.data, "frank", "ring", "2026-11-01T00:00:00Z");
    w.put("main", 0, [message("u1", "one", 0)]);
    w.live("ring", [message("u2", "a ring", 1)]);
    const store = new Database(w.ref.dbPath, { readwrite: true });
    store.run("UPDATE history_blobs SET data = x'00', compressed = 1");
    store.close();
    expect(await outcomeOf(w.refresh())).toThrow();
    expect(record(w, "ring")).toEqual([["message", null, "u2", "a ring"]]);
    expect(w.rows("SELECT count(*) AS n FROM entries WHERE thread = 'main'")).toEqual([{ n: 0 }]);
  });
});

describe("work on one chat log index", () => {
  test("waits for the work already holding the index, and starts at once when nothing holds it, also once earlier work is done", async () => {
    const path = join(testTmp(`history-index-lock-${crypto.randomUUID()}`), "chat_logs.db");
    const events: string[] = [];
    await withHistoryIndexLock(path, async () => { events.push("alone"); });
    let release = (): void => {};
    const first = withHistoryIndexLock(path, async () => {
      events.push("first starts");
      await new Promise<void>((resolve) => { release = resolve; });
      events.push("first ends");
    });
    expect(events).toEqual(["alone", "first starts"]);
    const second = withHistoryIndexLock(path, async () => { events.push("second starts"); });
    expect(events).toEqual(["alone", "first starts"]);
    release();
    await Promise.all([first, second]);
    expect(events).toEqual(["alone", "first starts", "first ends", "second starts"]);
    const third = withHistoryIndexLock(path, async () => { events.push("third starts"); });
    expect(events.at(-1)).toBe("third starts");
    await third;
  });
});

describe("keeping each character's chat log index up to date", () => {
  afterEach(() => {
    jest.useRealTimers();
    setSystemTime();
    mock.restore();
  });

  const registration = (w: Archive, indexPath = w.indexPath): HistoryIndexRegistration => ({ character: "frank", conversationDir: w.ref.mainConversationDir, dbPath: w.ref.dbPath, indexPath });

  const messagesIn = (path: string): number | undefined => existsSync(path) ? indexedMessages(path) : undefined;

  const blockedIndex = (w: Archive): string => {
    const blocker = join(w.root, "blocked");
    writeFileSync(blocker, "");
    return join(blocker, "chat_logs.db");
  };

  test("a character registered for the first time starts with a clean record and is indexed by the next pass, and one never registered has no record", async () => {
    const w = await archive();
    w.put("main", 0, [message("u1", "the lighthouse", 0)]);
    const service = new HistoryIndexService();
    service.register(registration(w));
    expect(service.progress("frank")).toStrictEqual({ ...registration(w), failures: 0, retryAt: 0, lastError: undefined });
    expect(service.progress("ada")).toBeUndefined();
    await service.runOnce();
    expect(messagesIn(w.indexPath)).toBe(1);
  });

  test("a pass leaves an index alone until a change to its character is noted", async () => {
    const w = await archive();
    w.put("main", 0, [message("u1", "the lighthouse", 0)]);
    const service = new HistoryIndexService();
    service.register(registration(w));
    await service.runOnce();
    w.put("main", 1, [message("u2", "the harbour", 2)]);
    await service.runOnce();
    expect(messagesIn(w.indexPath)).toBe(1);
    service.noteMutation("frank");
    await service.runOnce();
    expect(messagesIn(w.indexPath)).toBe(2);
  });

  test("a rebuild that fails is tried again after a wait that doubles with each failure up to a minute, and one that then works clears the record", async () => {
    const w = await archive();
    w.put("main", 0, [message("u1", "the lighthouse", 0)]);
    const blocked = blockedIndex(w);
    const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
    const start = Date.parse("2026-11-01T09:00:00Z");
    setSystemTime(start);
    const service = new HistoryIndexService();
    service.register(registration(w, blocked));
    await service.runOnce();
    expect(service.progress("frank")).toMatchObject({ failures: 1, retryAt: start + 1_000, lastError: `EEXIST: file already exists, mkdir '${join(w.root, "blocked")}'` });
    expect(warned.mock.calls).toEqual([[`shore: chat log index rebuild failed for frank; retrying later: EEXIST: file already exists, mkdir '${join(w.root, "blocked")}'`]]);
    setSystemTime(start + 999);
    await service.runOnce();
    expect(service.progress("frank")?.failures).toBe(1);
    const waits: number[] = [];
    for (let failures = 1; failures < 8; failures += 1) {
      const now = service.progress("frank")?.retryAt ?? 0;
      setSystemTime(now);
      await service.runOnce();
      waits.push((service.progress("frank")?.retryAt ?? 0) - now);
    }
    expect(waits).toEqual([2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]);
    expect(service.progress("frank")?.failures).toBe(8);
    rmSync(join(w.root, "blocked"));
    setSystemTime(service.progress("frank")?.retryAt ?? 0);
    await service.runOnce();
    expect(service.progress("frank")).toMatchObject({ failures: 0, retryAt: 0, lastError: undefined });
    expect(messagesIn(blocked)).toBe(1);
  });

  test("registering a character again in the same places keeps its record, and moving any one of them starts it afresh", async () => {
    const w = await archive();
    w.put("main", 0, [message("u1", "the lighthouse", 0)]);
    const blocked = blockedIndex(w);
    spyOn(shoreLog, "warn").mockImplementation(() => {});
    const service = new HistoryIndexService();
    const failing = registration(w, blocked);
    service.register(failing);
    await service.runOnce();
    const failed = service.progress("frank");
    expect(failed?.failures).toBe(1);
    service.register({ ...failing });
    expect(service.progress("frank")).toStrictEqual(failed);
    for (const moved of [{ conversationDir: join(w.root, "elsewhere") }, { dbPath: join(w.root, "elsewhere.db") }]) {
      service.register(failing);
      await service.runOnce();
      service.register({ ...failing, ...moved });
      expect(service.progress("frank")).toStrictEqual({ ...failing, ...moved, failures: 0, retryAt: 0, lastError: undefined });
    }
    service.register(failing);
    await service.runOnce();
    service.register(registration(w));
    expect(service.progress("frank")).toMatchObject({ indexPath: w.indexPath, failures: 0, retryAt: 0, lastError: undefined });
    await service.runOnce();
    expect(messagesIn(w.indexPath)).toBe(1);
  });

  test("no pass runs while a reply is in the foreground, and ending the same reply twice counts once", async () => {
    const w = await archive();
    w.put("main", 0, [message("u1", "the lighthouse", 0)]);
    const service = new HistoryIndexService();
    service.register(registration(w));
    const endFirst = service.beginForeground();
    const endSecond = service.beginForeground();
    await service.runOnce();
    expect(messagesIn(w.indexPath)).toBeUndefined();
    endFirst();
    endFirst();
    await service.runOnce();
    expect(messagesIn(w.indexPath)).toBeUndefined();
    endSecond();
    await service.runOnce();
    expect(messagesIn(w.indexPath)).toBe(1);
  });

  test("starting indexes every registered character at once, and starting again, or after shutting down, does nothing", async () => {
    const w = await archive();
    w.put("main", 0, [message("u1", "the lighthouse", 0)]);
    const service = new HistoryIndexService();
    service.register(registration(w));
    await service.start();
    expect(messagesIn(w.indexPath)).toBe(1);
    w.put("main", 1, [message("u2", "the harbour", 2)]);
    await service.start();
    await service.shutdown();
    expect(messagesIn(w.indexPath)).toBe(1);
    const closed = new HistoryIndexService();
    closed.register(registration(w));
    await closed.shutdown();
    await closed.start();
    expect(messagesIn(w.indexPath)).toBe(1);
  });

  test("once started, the service looks for noted changes every second without keeping the process alive, and shutting down stops it", async () => {
    const w = await archive();
    w.put("main", 0, [message("u1", "the lighthouse", 0)]);
    const intervals = spyOn(globalThis, "setInterval");
    const awake = new HistoryIndexService();
    try {
      await awake.start();
      expect(intervals.mock.results.map((result) => (result.value as Timer).hasRef())).toEqual([false]);
    } finally {
      intervals.mockRestore();
      await awake.shutdown();
    }
    jest.useFakeTimers();
    const service = new HistoryIndexService();
    service.register(registration(w));
    await service.start();
    w.put("main", 1, [message("u2", "the harbour", 2)]);
    service.noteMutation("frank");
    jest.advanceTimersByTime(1_000);
    await service.shutdown();
    expect(messagesIn(w.indexPath)).toBe(2);
    expect(jest.getTimerCount()).toBe(0);
  });

  test("a character no longer registered has no record and is left out of passes", async () => {
    const w = await archive();
    w.put("main", 0, [message("u1", "the lighthouse", 0)]);
    const service = new HistoryIndexService();
    service.register({ ...registration(w), character: "ada", indexPath: join(w.cache, "ada.db") });
    service.register(registration(w));
    service.unregister("frank");
    expect(service.registeredCharacters()).toEqual(["ada"]);
    expect(service.progress("frank")).toBeUndefined();
    await service.runOnce();
    expect([messagesIn(join(w.cache, "ada.db")), messagesIn(w.indexPath)]).toEqual([0, undefined]);
  });

  test("a pass asked for while another runs waits for that one, and one asked for after shutting down does nothing", async () => {
    const w = await archive();
    w.put("main", 0, [message("u1", "the lighthouse", 0)]);
    const service = new HistoryIndexService();
    service.register(registration(w));
    let release = (): void => {};
    const held = withHistoryIndexLock(w.indexPath, () => new Promise<void>((resolve) => { release = resolve; }));
    const first = service.runOnce();
    const second = service.runOnce();
    release();
    await second;
    expect(messagesIn(w.indexPath)).toBe(1);
    await Promise.all([first, held]);
    w.put("main", 1, [message("u2", "the harbour", 2)]);
    service.noteMutation("frank");
    await service.shutdown();
    await service.runOnce();
    expect(messagesIn(w.indexPath)).toBe(1);
  });

  test("a command waits up to two seconds for its character's chat logs, then goes on, leaving no timer behind", async () => {
    const w = await archive();
    w.put("main", 0, [message("u1", "the lighthouse", 0)]);
    jest.useFakeTimers();
    const service = new HistoryIndexService();
    service.register(registration(w));
    await service.bringUpToDate("frank");
    expect(messagesIn(w.indexPath)).toBe(1);
    expect(jest.getTimerCount()).toBe(0);
    let release = (): void => {};
    const held = withHistoryIndexLock(w.indexPath, () => new Promise<void>((resolve) => { release = resolve; }));
    service.noteMutation("frank");
    let done = false;
    const waiting = service.bringUpToDate("frank").then(() => { done = true; });
    jest.advanceTimersByTime(1_999);
    await Promise.resolve();
    expect(done).toBe(false);
    jest.advanceTimersByTime(1);
    await waiting;
    release();
    await held;
  });

  test("waiting for the chat logs doesn't keep the process alive, and there is none for a character not registered or once shut down", async () => {
    const w = await archive();
    w.put("main", 0, [message("u1", "the lighthouse", 0)]);
    const service = new HistoryIndexService();
    service.register(registration(w));
    const timeouts = spyOn(globalThis, "setTimeout");
    let release = (): void => {};
    const held = withHistoryIndexLock(w.indexPath, () => new Promise<void>((resolve) => { release = resolve; }));
    try {
      const waiting = service.bringUpToDate("frank");
      const waits = timeouts.mock.calls.flatMap((call, index) => call[1] === 2_000 ? [timeouts.mock.results[index]?.value as Timer] : []);
      expect(waits.map((timer) => timer.hasRef())).toEqual([false]);
      release();
      await Promise.all([waiting, held]);
    } finally {
      release();
      timeouts.mockRestore();
    }
    await service.bringUpToDate("ada");
    w.put("main", 1, [message("u2", "the harbour", 2)]);
    service.noteMutation("frank");
    await service.shutdown();
    await service.bringUpToDate("frank");
    expect(messagesIn(w.indexPath)).toBe(1);
  });

  test("shutting down waits for a pass already under way", async () => {
    const w = await archive();
    w.put("main", 0, [message("u1", "the lighthouse", 0)]);
    const service = new HistoryIndexService();
    service.register(registration(w));
    let release = (): void => {};
    const held = withHistoryIndexLock(w.indexPath, () => new Promise<void>((resolve) => { release = resolve; }));
    const pass = service.runOnce();
    const closing = service.shutdown();
    release();
    await closing;
    expect(messagesIn(w.indexPath)).toBe(1);
    await Promise.all([pass, held]);
  });
});
