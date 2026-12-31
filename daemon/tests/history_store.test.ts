import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import * as fs from "node:fs";
import { access, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { HISTORY_DB_FILE, HistoryStore } from "../src/engine/history_store.ts";
import { SegmentReader, threadArchive } from "../src/engine/segments.ts";
import type { Message } from "../src/engine/types.ts";
import { bookPathIn, readBook, sessionKey, SESSION_BOOK_VERSION, writeBook, type SessionRecord } from "../src/llm/providers/agent_sessions.ts";
import { archiveAndRetain } from "../src/memory/compaction/archive.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { chatLogRows } from "./support/chat_logs.ts";
import { testTmp } from "./support/tmp.ts";
import { outcomeOf } from "./support/outcome.ts";
import { Texts, useCharacterTexts } from "../src/texts/texts.ts";

function message(id: string, content: string): Message {
  return {
    msg_id: id,
    role: id.startsWith("u") ? "user" : "assistant",
    content,
    images: [],
    content_blocks: [{ type: "text", text: content }],
    timestamp: "2026-08-13T10:00:00+10:00",
  };
}

test("canonical history round-trips message bodies and alternatives", () => {
  const store = HistoryStore.openInMemory();
  const assistant = message("a1", "selected");
  assistant.alt_index = 1;
  assistant.alt_count = 2;
  assistant.alternatives = [
    {
      content: "first",
      images: [],
      content_blocks: [{ type: "text", text: "first" }],
      timestamp: "2026-08-13T09:59:00+10:00",
    },
    {
      content: "selected",
      images: [],
      content_blocks: [{ type: "text", text: "selected" }],
      timestamp: assistant.timestamp,
    },
  ];

  store.putSegment(
    "ada",
    0,
    {
      file: "0001.jsonl",
      compacted_at: "2026-08-13T10:01:00+10:00",
      compaction_id: "compact-1",
    },
    [message("u1", "hello"), assistant],
  );

  expect(store.readSegment("ada", 0)).toEqual([message("u1", "hello"), assistant]);
  expect(store.hasCompactionOperation("ada", "compact-1")).toBe(true);
  store.close();
});

test("a stored message's text is read back from its blocks, a tool's result included", () => {
  const store = HistoryStore.openInMemory();
  const result: Message = {
    msg_id: "r1", role: "user", content: "", images: [], timestamp: "2026-08-13T10:00:00+10:00",
    content_blocks: [{ type: "tool_result", tool_use_id: "t1", content: "the tide is out", is_error: false }],
  };
  store.putSegment("ada", 0, { file: "0001.jsonl", compacted_at: "2026-08-13T10:01:00+10:00", compaction_id: "compact-1" }, [result]);
  expect(store.readSegment("ada", 0).map((each) => each.content)).toEqual(["the tide is out"]);
  store.close();
});

test("pending compactions are hidden and recover from either side of the active-file write", () => {
  const store = HistoryStore.openInMemory();
  const entry = {
    file: HISTORY_DB_FILE,
    compacted_at: "2026-08-13T10:01:00+10:00",
  };
  const messages = [message("u1", "hello")];

  const aborted = store.beginCompaction("ada", entry, messages, "before\n", "after\n");
  expect(store.segmentCount("ada")).toBe(0);
  expect(store.userTurnTimes("ada")).toEqual([]);
  expect(store.segmentDisplayBounds("ada", aborted)).toBeUndefined();
  expect(store.segmentTurnCount("ada", aborted)).toBe(0);
  store.recoverPending("ada", "before\n");
  expect(store.hasSegment("ada", aborted)).toBe(false);

  const committed = store.beginCompaction("ada", entry, messages, "before\n", "after\n");
  expect(store.segmentCount("ada")).toBe(0);
  store.recoverPending("ada", "after\n");
  expect(store.hasSegment("ada", committed)).toBe(true);
  expect(store.readSegment("ada", committed)).toEqual(messages);
  expect(store.segmentDisplayBounds("ada", committed)).toEqual({ start: 0, end: 1 });
  expect(store.segmentTurnCount("ada", committed)).toBe(1);
  expect(store.userTurnTimes("ada")).toEqual(["2026-08-13T10:00:00+10:00"]);
  store.close();
});

test("a thread's archive is opened only where one exists, so a character without any reads as having no user turns", async () => {
  const dataDir = testTmp(`thread-archive-${crypto.randomUUID()}`);
  await mkdir(dataDir, { recursive: true });
  const archive = await threadArchive(dataDir, "ada", "side");
  try {
    expect(archive.userTurnTimes()).toEqual([]);
  } finally {
    archive.close();
  }
  expect(fs.existsSync(join(dataDir, HISTORY_DB_FILE))).toBe(false);
});

test("a finished compaction is kept, an aborted one leaves no stored bodies behind, and either is harmless twice", async () => {
  const dataDir = testTmp(`history-pending-${crypto.randomUUID()}`);
  await mkdir(dataDir, { recursive: true });
  const path = join(dataDir, HISTORY_DB_FILE);
  const store = HistoryStore.open(path);
  const entry = { file: HISTORY_DB_FILE, compacted_at: "2026-08-13T10:01:00+10:00" };
  const blobs = (): unknown => {
    const db = new Database(path, { readonly: true });
    try {
      return db.query("SELECT count(*) AS n FROM history_blobs").get();
    } finally {
      db.close();
    }
  };

  const finished = store.beginCompaction("ada", entry, [message("u1", "hello")], "before\n", "after\n");
  store.finishCompaction("ada", finished);
  store.finishCompaction("ada", finished);
  expect(store.readSegment("ada", finished).map((each) => each.msg_id)).toEqual(["u1"]);

  const stored = blobs();
  const aborted = store.beginCompaction("ada", entry, [message("u2", "a body only this pass stored")], "before\n", "after\n");
  store.abortCompaction("ada", aborted);
  store.abortCompaction("ada", aborted);
  expect(store.entries("ada").map((each) => each.idx)).toEqual([finished]);
  expect(blobs()).toEqual(stored);
  store.close();
});

test("one compaction at a time, and a pending one matching neither side of its write is left alone", () => {
  const store = HistoryStore.openInMemory();
  const entry = { file: HISTORY_DB_FILE, compacted_at: "2026-08-13T10:01:00+10:00" };
  const messages = [message("u1", "hello")];

  const pending = store.beginCompaction("ada", entry, messages, "before\n", "after\n");
  expect(() => store.beginCompaction("ada", entry, messages, "before\n", "after\n")).toThrow("already pending");
  expect(() => store.recoverPending("ada", "edited by hand\n")).toThrow("active history changed");
  expect(store.pendingCompactionSegment("ada")).toBe(pending);
  expect(store.beginCompaction("bo", entry, messages, "before\n", "after\n")).toBe(0);
  store.close();
});

test("archiving a thread's history starts that thread's Agent SDK sessions afresh, and only that thread's", async () => {
  const dataDir = testTmp(`history-sessions-${crypto.randomUUID()}`);
  initializeDatabase(dataDir);
  const threadDir = join(dataDir, "ada", "threads", "main");
  await mkdir(threadDir, { recursive: true });
  const record = (sessionId: string): SessionRecord => ({ version: SESSION_BOOK_VERSION, sessionId, entries: [] });
  const book = bookPathIn(dataDir);
  writeBook(book, {
    [sessionKey("ada", "", "main")]: record("archived"),
    [sessionKey("ada", "", "side")]: record("side"),
    [sessionKey("bo", "", "main")]: record("bo"),
  });
  const active = [message("u1", "hello"), message("a1", "hi")].map((entry) => JSON.stringify(entry)).join("\n") + "\n";

  await archiveAndRetain(threadDir, { dbPath: join(dataDir, HISTORY_DB_FILE), archiveKey: "ada" }, 0, active);

  expect(Object.values(readBook(book)).map((r) => r.sessionId).sort()).toEqual(["bo", "side"]);
});

test("a compaction remains readable after its JSONL recovery copy is removed", async () => {
  const dataDir = testTmp(`history-durable-${crypto.randomUUID()}`);
  const characterDir = join(dataDir, "ada");
  const dbPath = join(dataDir, HISTORY_DB_FILE);
  await mkdir(join(characterDir, "threads", "main"), { recursive: true });
  const messages = [message("u1", "hello"), message("a1", "hi")];
  const active = messages.map((entry) => JSON.stringify(entry)).join("\n") + "\n";

  await archiveAndRetain(
    join(characterDir, "threads", "main"),
    { dbPath, archiveKey: "ada" },
    0,
    active,
    () => "2026-08-13T10:01:00+10:00",
    () => "conversation-2",
    "compact-2",
  );

  expect(await outcomeOf(access(join(characterDir, "threads", "main", "segments")))).toThrow();
  expect(await outcomeOf(access(join(characterDir, "threads", "main", "compaction.json")))).toThrow();
  const reader = await SegmentReader.load({
    dir: join(characterDir, "threads", "main"),
    dbPath,
    archiveKey: "ada",
    createHistoryDb: true,
  });
  expect(reader.segmentCount()).toBe(1);
  expect(await reader.readSegment(0)).toEqual(messages);
  reader.close();

  expect(await chatLogRows(dataDir, "ada", "SELECT message_id, speaker, at, text FROM messages", "Australia/Canberra")).toEqual([
    { message_id: "u1", speaker: "user", at: "2026-08-13 10:00:00", text: "hello" },
    { message_id: "a1", speaker: "character", at: "2026-08-13 10:00:00", text: "hi" },
  ]);
});

test("chat logs show where each picture the user sent is kept, or just its name when the file is gone, and leave out a tool's pictures", async () => {
  const dataDir = testTmp(`history-pictures-${crypto.randomUUID()}`);
  const characterDir = join(dataDir, "ada");
  const dbPath = join(dataDir, HISTORY_DB_FILE);
  await mkdir(join(characterDir, "threads", "main"), { recursive: true });
  const sha256 = `3f2a91c0${"0".repeat(56)}`;
  const kept = join(dataDir, "attachments", `${sha256}.jpeg`);
  await mkdir(join(dataDir, "attachments"));
  await writeFile(kept, "jpeg");
  const messages: Message[] = [
    { ...message("u1", ""), content_blocks: [], images: [{ path: kept, name: "IMG_0955.jpeg", sha256 }] },
    { ...message("u2", "look at this one"), images: [{ path: "/cache/attachments/20261021_163901_IMG_0956.jpeg" }] },
    { ...message("a1", "mine ![[cat.png]]"), images: [{ path: "/cache/cat.png", embed: "![[cat.png]]", name: "cat.png" }] },
    {
      ...message("u3", ""),
      content_blocks: [{ type: "tool_result", tool_use_id: "t1", content: "shown" }],
      images: [{ path: "/cache/tool.png", sha256: `9b${"1".repeat(62)}` }],
    },
  ];
  const active = messages.map((entry) => JSON.stringify(entry)).join("\n") + "\n";
  await archiveAndRetain(
    join(characterDir, "threads", "main"),
    { dbPath, archiveKey: "ada" },
    0,
    active,
    () => "2026-08-13T10:01:00+10:00",
    () => "conversation-2",
    "compact-2",
  );

  const said = async () => await chatLogRows<{ message_id: string; text: string }>(dataDir, "ada", "SELECT message_id, text FROM messages");
  expect(await said()).toEqual([
    { message_id: "u1", text: `[picture: ${kept}]` },
    { message_id: "u2", text: "[picture: IMG_0956.jpeg]\nlook at this one" },
    { message_id: "a1", text: "mine [picture: cat.png]" },
  ]);
  expect(await chatLogRows(dataDir, "ada", "SELECT m.message_id FROM messages m JOIN messages_fts f ON f.rowid = m.id WHERE messages_fts MATCH 'IMG_0956'")).toEqual([{ message_id: "u2" }]);
  await rm(kept);
  expect((await said())[0]).toEqual({ message_id: "u1", text: "[picture: IMG_0955.jpeg]" });
});

test("chat logs show pictures in the user's wording of picture, embed_sent and embed_not_sent, and leave out what is switched off", async () => {
  const dirs = historyDirs();
  const kept = join(dirs.dataDir, "attachments", "lamp.jpeg");
  await mkdir(join(dirs.dataDir, "attachments"), { recursive: true });
  await writeFile(kept, "jpeg");
  await archiveMain(dirs, [
    { ...message("u1", "the lamp"), images: [{ path: kept, name: "lamp.jpeg" }, { path: join(dirs.dataDir, "gone.png"), name: "gone.png" }] },
    {
      ...message("a1", "mine ![[cat.png]], ![[purr.mp3]] and ![[walk.mp4]] but not ![[lost.png]], ![[lost.ogg]] or ![[lost.webm]]"),
      images: [
        { path: "/cache/cat.png", embed: "![[cat.png]]", name: "cat.png" },
        { path: "/cache/purr.mp3", embed: "![[purr.mp3]]", name: "purr.mp3" },
        { path: "/cache/walk.mp4", embed: "![[walk.mp4]]", name: "walk.mp4" },
        { path: "", embed: "![[lost.png]]", problem: "no picture matches" },
        { path: "", embed: "![[lost.ogg]]", problem: "no audio matches" },
        { path: "", embed: "![[lost.webm]]", problem: "no video matches" },
      ],
    },
  ]);
  const config = join(dirs.dataDir, "config");
  await mkdir(config);
  await writeFile(join(config, "picture.md"), "(photo {{path}})\n");
  await writeFile(join(config, "sent.md"), "(sent {{#if audio}}song{{else}}{{#if video}}clip{{else}}photo{{/if}}{{/if}} {{name}})\n");
  await writeFile(join(config, "unsent.md"), "(missing {{#if audio}}song{{else}}{{#if video}}clip{{else}}photo{{/if}}{{/if}} {{name}})\n");
  const using = (texts: Texts): Texts => {
    useCharacterTexts((character) => character === "ada" ? texts : new Texts());
    return texts;
  };
  try {
    const theirs = using(new Texts({ picture: "picture.md", embed_sent: "sent.md", embed_not_sent: "unsent.md" }, config));
    const read = async (_texts: Texts) => (await chatLogRows<{ text: string }>(dirs.dataDir, "ada", "SELECT text FROM messages")).flatMap((row) => row.text.split("\n"));
    expect(await read(theirs)).toEqual([`(photo ${kept})`, "(photo gone.png)", "the lamp", "mine (sent photo cat.png), (sent song purr.mp3) and (sent clip walk.mp4) but not (missing photo lost.png), (missing song lost.ogg) or (missing clip lost.webm)"]);

    await writeFile(join(config, "picture.md"), "(snap {{path}})\n");
    const changed = using(new Texts({ picture: "picture.md", embed_sent: false, embed_not_sent: false }, config));
    expect(await read(changed)).toEqual([`(snap ${kept})`, "(snap gone.png)", "the lamp", "mine ,  and  but not ,  or "]);
    expect(await read(using(new Texts({ picture: false }, config)))).toEqual(["the lamp", "mine [picture: cat.png], [audio: purr.mp3] and [video: walk.mp4] but not [picture not sent: lost.png], [audio not sent: lost.ogg] or [video not sent: lost.webm]"]);
  } finally {
    useCharacterTexts(() => new Texts());
  }
});

function historyDirs(): { dataDir: string; characterDir: string; dbPath: string } {
  const dataDir = testTmp(`history-${crypto.randomUUID().slice(0, 8)}`);
  return { dataDir, characterDir: join(dataDir, "ada"), dbPath: join(dataDir, HISTORY_DB_FILE) };
}

async function archiveMain(dirs: { characterDir: string; dbPath: string }, messages: readonly Message[]): Promise<void> {
  await mkdir(join(dirs.characterDir, "threads", "main"), { recursive: true });
  await archiveAndRetain(
    join(dirs.characterDir, "threads", "main"),
    { dbPath: dirs.dbPath, archiveKey: "ada" },
    0,
    messages.map((entry) => JSON.stringify(entry)).join("\n") + "\n",
    () => "2026-08-13T10:01:00+10:00",
    () => "conversation-2",
    "compact-2",
  );
}

test("each archived conversation is listed with its turns, its first and last times, and only the details it was given", () => {
  const store = HistoryStore.openInMemory();
  store.putSegment("ada", 0, { file: HISTORY_DB_FILE, compacted_at: "2026-08-13T11:00:00Z" }, [
    { ...message("u1", "first question"), timestamp: "2026-08-13T10:00:00Z" },
    { ...message("a1", "first answer"), timestamp: "2026-08-13T10:01:00Z" },
  ]);
  store.putSegment("ada", 1, {
    file: HISTORY_DB_FILE, compacted_at: "2026-08-14T11:00:00Z", compaction_id: "pass-1",
    memory_before: "before", memory_after: "after", handover: "They settled the second question.", excluded: true, label: "Second", note: "kept for later",
  }, [
    { ...message("u2", "second question"), timestamp: "2026-08-14T10:00:00Z" },
    { ...message("a2", "second answer"), timestamp: "2026-08-14T10:01:00Z" },
    { ...message("u3", "third question"), timestamp: "2026-08-14T10:02:00Z" },
  ]);
  store.putSegment("ada/side", 0, { file: HISTORY_DB_FILE, compacted_at: "2026-08-15T11:00:00Z" }, [
    { ...message("u4", "elsewhere"), timestamp: "2026-08-15T10:00:00Z" },
  ]);
  const bare = { idx: 0, file: HISTORY_DB_FILE, compacted_at: "2026-08-13T11:00:00Z", turn_count: 1, first_message_at: "2026-08-13T10:00:00Z", last_message_at: "2026-08-13T10:01:00Z" };
  const full = {
    idx: 1, file: HISTORY_DB_FILE, compacted_at: "2026-08-14T11:00:00Z", compaction_id: "pass-1", memory_before: "before", memory_after: "after", handover: "They settled the second question.",
    excluded: true, label: "Second", note: "kept for later", turn_count: 2, first_message_at: "2026-08-14T10:00:00Z", last_message_at: "2026-08-14T10:02:00Z",
  };
  expect(store.entries("ada")).toEqual([bare, full]);
  expect(store.entry("ada", 1)).toEqual(full);
  expect(store.entries("ada/side").map((entry) => entry.turn_count)).toEqual([1]);
  store.close();
});

test("purging messages from a segment keeps the rest with its label and note, a whole segment is emptied and excluded, and their bodies go", () => {
  const dir = testTmp(`history-purge-${crypto.randomUUID()}`);
  fs.mkdirSync(dir, { recursive: true });
  const path = join(dir, HISTORY_DB_FILE);
  const store = HistoryStore.open(path);
  const entry = { file: HISTORY_DB_FILE, compacted_at: "2026-08-13T11:00:00+10:00", label: "Storm", note: "keep" };
  const blobs = (): number => {
    const db = new Database(path, { readonly: true });
    try {
      return (db.query("SELECT count(*) AS n FROM history_blobs").get() as { n: number }).n;
    } finally {
      db.close();
    }
  };
  store.putSegment("ada", 0, entry, [message("u1", "one"), message("a1", "two words"), message("u2", "three"), message("a2", "four")]);
  store.putSegment("ada", 1, { ...entry, excluded: true }, [message("u3", "five"), message("a3", "six")]);
  store.putSegment("ada", 2, entry, [message("u4", "seven"), message("a4", "eight")]);
  store.putSegment("ada", 3, entry, []);
  const stored = blobs();
  const ids = (messages: readonly Message[]): string[] => messages.map((each) => each.msg_id);
  expect(ids(store.purgeSegmentMessages("ada", 0, ["a1", "u2", "zz"]))).toEqual(["a1", "u2"]);
  expect([ids(store.readSegment("ada", 0)), store.entry("ada", 0)]).toMatchObject([["u1", "a2"], { label: "Storm", note: "keep", turn_count: 1 }]);
  expect(store.entry("ada", 0)?.excluded).toBeUndefined();
  expect(blobs()).toBeLessThan(stored);
  expect(ids(store.purgeSegmentMessages("ada", 1, ["a3"]))).toEqual(["a3"]);
  expect(store.entry("ada", 1)?.excluded).toBe(true);
  expect(ids(store.purgeSegmentMessages("ada", 2))).toEqual(["u4", "a4"]);
  const emptied = store.entry("ada", 2);
  expect([store.readSegment("ada", 2), emptied?.excluded, emptied?.label, emptied?.note, emptied?.compacted_at]).toEqual([[], true, undefined, undefined, entry.compacted_at]);
  expect([store.purgeSegmentMessages("ada", 3), store.entry("ada", 3)?.label, store.entry("ada", 3)?.excluded]).toEqual([[], "Storm", undefined]);
  expect([store.purgeSegmentMessages("ada", 0, ["gone"]), store.purgeSegmentMessages("ada", 9)]).toEqual([[], []]);
  const left = blobs();
  store.replaceSegmentMessages("ada", 0, [message("a2", "4")]);
  expect([store.readSegment("ada", 0).map((each) => each.content), store.entry("ada", 0)], "a replaced message's old body goes too").toMatchObject([["one", "4"], { label: "Storm", note: "keep", turn_count: 1 }]);
  expect(blobs()).toBe(left);
  store.close();
});

test("a sent picture is still shown while any archived message or response of the character names it", () => {
  const store = HistoryStore.openInMemory();
  const picture = (name: string) => ({ path: `/data/media/ada/sent/${name}`, media_type: "image/png" });
  const reply = { ...message("a1", "look"), images: [picture("one.png")], alt_index: 0, alt_count: 2, alternatives: [{ content: "look", images: [picture("two.png")], content_blocks: [], timestamp: "2026-08-13T10:00:00+10:00" }, { content: "or", images: [], content_blocks: [], timestamp: "2026-08-13T10:00:00+10:00" }] };
  store.putSegment("ada/garden", 0, { file: HISTORY_DB_FILE, compacted_at: "2026-08-13T11:00:00+10:00" }, [reply]);
  store.putSegment("bo", 0, { file: HISTORY_DB_FILE, compacted_at: "2026-08-13T11:00:00+10:00" }, [{ ...message("a9", "mine"), images: [picture("three.png")] }]);
  const shown = { archiveKey: "ada/garden", segment: 0, msg_id: "a1" };
  expect(["one.png", "two.png", "three.png", "four.png"].map((name) => store.messagesWithImage("ada", name))).toEqual([[shown], [shown], [], []]);
  expect(store.messagesWithImage("bo", "three.png")).toEqual([{ archiveKey: "bo", segment: 0, msg_id: "a9" }]);
});

test("a database made before handovers gains a place for them, and keeps what it holds", () => {
  const path = join(testTmp(`history-handover-${crypto.randomUUID()}`), HISTORY_DB_FILE);
  fs.mkdirSync(join(path, ".."), { recursive: true });
  const entry = { file: "0001.jsonl", compacted_at: "2026-08-13T10:01:00+10:00" };
  const fork = { fork_id: "fk_1", child: "side", source: "main", created_at: "2026-08-13T10:02:00+10:00", turn_count: 1 };
  const made = HistoryStore.open(path);
  made.putSegment("ada", 0, entry, [message("u1", "hello")]);
  made.recordThreadFork("ada", fork);
  made.close();
  const old = new Database(path);
  for (const table of ["history_segments", "history_thread_forks"]) old.run(`ALTER TABLE ${table} DROP COLUMN handover`);
  old.close();

  const store = HistoryStore.open(path);
  try {
    expect([store.entry("ada", 0), store.threadForks("ada"), store.forkHandover("ada/side")]).toMatchObject([entry, [fork], undefined]);
    expect(store.entry("ada", 0)).not.toHaveProperty("handover");
    expect([store.setHandover("ada", 0, "They said hello."), store.setHandover("ada", 1, "Nothing."), store.setForkHandover("ada/side", "They went on.")]).toEqual([true, false, true]);
    expect([store.entry("ada", 0)?.handover, store.forkHandover("ada/side"), store.forkHandover("ada")]).toEqual(["They said hello.", "They went on.", undefined]);
  } finally {
    store.close();
  }
});
