import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { archiveKey, MAIN_THREAD, threadDataDir } from "../src/config/dirs.ts";
import { forkThread } from "../src/engine/fork.ts";
import { HISTORY_DB_FILE, HistoryStore } from "../src/engine/history_store.ts";
import { openDueSeals, sealThread } from "../src/engine/sealed.ts";
import { moveThreadStorage } from "../src/engine/thread_rename.ts";
import { archiveThread, createThread, readThreadsIndex, unarchiveThread, writeThreadsIndex, type ThreadsIndex } from "../src/engine/threads.ts";
import type { Message } from "../src/engine/types.ts";
import { imageBlobDir, useImageCacheFor } from "../src/storage/image_blobs.ts";
import { conversationOf, writeConversation } from "../src/storage/conversations.ts";
import { closeStorageConnections, withStorage } from "../src/storage/store.ts";
import { handlesUnder } from "./support/handles.ts";
import { outcomeOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

afterEach(closeStorageConnections);

const T0 = "2026-10-01T09:00:00.000Z";
const line = (role: "user" | "assistant", text: string, timestamp = T0): string =>
  JSON.stringify({ msg_id: crypto.randomUUID(), role, timestamp, content_blocks: [{ type: "text", text }], images: [], alternatives: [] } satisfies Partial<Message>);

function place(pictures = true): { data: string; cache: string } {
  const root = mkdtempSync(testTmp("shore-archived-names-"));
  const data = join(root, "data");
  const cache = join(root, "cache");
  mkdirSync(data, { recursive: true });
  if (pictures) useImageCacheFor(data, cache);
  return { data, cache };
}

async function talkedIn(data: string, thread: string, text: string): Promise<void> {
  await createThread(data, "ada", thread, T0);
  writeConversation(conversationOf(data, "ada", thread), `${line("user", text)}\n${line("assistant", `reply to ${text}`)}\n`);
}

function history<T>(data: string, read: (store: HistoryStore) => T): T {
  const store = HistoryStore.open(join(data, HISTORY_DB_FILE));
  try {
    return read(store);
  } finally {
    store.close();
  }
}

const said = (data: string, thread: string): string[] =>
  history(data, (store) => store.entries(archiveKey("ada", thread)).flatMap((entry) => store.readSegment(archiveKey("ada", thread), entry.idx).map((message) => message.content)));

const rows = (data: string, table: string): string[] =>
  withStorage(data, (db) => (db.query(`SELECT thread FROM ${table} WHERE character = 'ada' ORDER BY thread`).all() as { thread: string }[]).map((row) => row.thread));

async function index(data: string): Promise<ThreadsIndex> {
  const read = await readThreadsIndex(data, "ada");
  if (read === undefined) throw new Error("no index");
  return read;
}

describe("an archived thread's name", () => {
  test("is free: a new thread of that name moves the archived one aside under its archive date, with its history, forks, marks and pictures", async () => {
    const { data, cache } = place();
    await talkedIn(data, "side", "the beans are up");
    const before = await index(data);
    await writeThreadsIndex(data, "ada", { ...before, threads: [...before.threads, { id: "kid", created_at: T0, compaction: false, forked_from: { fork_id: "fk_2", source: "side", created_at: T0, turns: 1 } }] });
    history(data, (store) => {
      store.recordThreadFork("ada", { fork_id: "fk_1", child: "side", source: MAIN_THREAD, created_at: T0, turn_count: 1 });
      store.recordThreadFork("ada", { fork_id: "fk_2", child: "kid", source: "side", created_at: T0, turn_count: 1 });
    });
    withStorage(data, (db) => {
      db.query("INSERT INTO reply_attempts(character, thread, attempt, created_at) VALUES ('ada', 'side', 'at_1', ?1)").run(T0);
      db.query("INSERT INTO reply_marks(character, thread, attempt, kind, created_at, updated_at) VALUES ('ada', 'side', 'at_1', 'like', ?1, ?1)").run(T0);
    });
    await archiveThread(data, "ada", "side", { now: () => "2026-10-02T10:00:00.000Z" });
    const pictures = imageBlobDir(cache, archiveKey("ada", "side"));
    mkdirSync(pictures, { recursive: true });
    writeFileSync(join(pictures, "abc.png"), "png");
    const digests = () => history(data, (store) => [store.archiveDigest(archiveKey("ada", "side")), store.archiveDigest(archiveKey("ada", "side.2026-10-02"))]);
    const unmoved = digests();

    const after = await createThread(data, "ada", "side", "2026-10-03T00:00:00.000Z");

    expect(after.threads.map(({ id, label, archived, archived_name, forked_from }) => [id, label ?? null, archived ?? null, archived_name ?? null, forked_from?.source ?? null])).toEqual([
      [MAIN_THREAD, null, null, null, null],
      ["side.2026-10-02", "side", "2026-10-02T10:00:00.000Z", "side", null],
      ["kid", null, null, null, "side.2026-10-02"],
      ["side", null, null, null, null],
    ]);
    expect(await index(data)).toEqual(after);
    expect([said(data, "side.2026-10-02"), said(data, "side")]).toEqual([["the beans are up", "reply to the beans are up"], []]);
    expect(history(data, (store) => store.threadForks("ada").map((fork) => [fork.fork_id, fork.child, fork.source]))).toEqual([["fk_1", "side.2026-10-02", MAIN_THREAD], ["fk_2", "kid", "side.2026-10-02"]]);
    expect([rows(data, "reply_attempts"), rows(data, "reply_marks")]).toEqual([["side.2026-10-02"], ["side.2026-10-02"]]);
    expect([readdirSync(imageBlobDir(cache, archiveKey("ada", "side.2026-10-02"))), existsSync(pictures)]).toEqual([["abc.png"], false]);
    const moved = digests();
    expect([moved[0] === unmoved[0], moved[1] === unmoved[1]], "both names' archives read as changed").toEqual([false, false]);
  });

  test("moved aside a second time the same day gets a number, and a long name is cut so the dated one still fits", async () => {
    const { data } = place();
    for (const archived of ["2026-10-02T10:00:00.000Z", "2026-10-02T11:00:00.000Z"]) {
      await createThread(data, "ada", "side", T0);
      await archiveThread(data, "ada", "side", { now: () => archived });
    }
    await createThread(data, "ada", "side", T0);
    const long = "a".repeat(64);
    await createThread(data, "ada", long, T0);
    await archiveThread(data, "ada", long, { now: () => "2026-10-04T00:00:00.000Z" });
    await createThread(data, "ada", long, T0);
    expect((await index(data)).threads.map((thread) => thread.id)).toEqual([MAIN_THREAD, "side.2026-10-02", "side.2026-10-02-2", "side", `${"a".repeat(53)}.2026-10-04`, long]);
  });

  test("comes back when the thread is unarchived, unless a thread the user still has holds it; an archived holder moves aside instead", async () => {
    const { data } = place();
    await talkedIn(data, "garden", "first beans");
    await archiveThread(data, "ada", "garden", { now: () => "2026-10-02T00:00:00.000Z" });
    await talkedIn(data, "garden", "second beans");

    const kept = await unarchiveThread(data, "ada", "garden.2026-10-02", T0);
    expect(kept.threads.map(({ id, label, archived, archived_name }) => [id, label ?? null, archived ?? null, archived_name ?? null])).toEqual([
      [MAIN_THREAD, null, null, null], ["garden.2026-10-02", "garden", null, null], ["garden", null, null, null],
    ]);

    await talkedIn(data, "pond", "first frogs");
    await archiveThread(data, "ada", "pond", { now: () => "2026-10-02T00:00:00.000Z" });
    await talkedIn(data, "pond", "second frogs");
    await archiveThread(data, "ada", "pond", { now: () => "2026-10-06T00:00:00.000Z" });
    const back = await unarchiveThread(data, "ada", "pond.2026-10-02", T0);
    expect(back.threads.filter((thread) => thread.id.startsWith("pond")).map(({ id, label, archived, archived_name }) => [id, label ?? null, archived ?? null, archived_name ?? null])).toEqual([
      ["pond", null, null, null], ["pond.2026-10-06", "pond", "2026-10-06T00:00:00.000Z", "pond"],
    ]);
    expect([said(data, "pond"), said(data, "pond.2026-10-06")]).toEqual([["first frogs", "reply to first frogs"], ["second frogs", "reply to second frogs"]]);
  });

  test("a label the user gave stays when the thread gets its name back", async () => {
    const { data } = place();
    await createThread(data, "ada", "garden", T0, { label: "Beans" });
    await archiveThread(data, "ada", "garden", { now: () => "2026-10-02T00:00:00.000Z" });
    await createThread(data, "ada", "garden", T0);
    await archiveThread(data, "ada", "garden", { now: () => "2026-10-03T00:00:00.000Z" });
    expect((await index(data)).threads.find((thread) => thread.id === "garden.2026-10-02")?.label).toBe("Beans");
    const back = await unarchiveThread(data, "ada", "garden.2026-10-02", T0);
    expect(back.threads.find((thread) => thread.id === "garden")?.label).toBe("Beans");
  });

  test("is free for a fork, but an archived thread can't be forked into its own name", async () => {
    const { data } = place();
    await talkedIn(data, "side", "hello");
    await archiveThread(data, "ada", "side", { now: () => "2026-10-02T00:00:00.000Z" });
    expect(await outcomeOf(forkThread(data, "ada", "side", "side"))).toThrow('thread "side" already exists for ada');
    await talkedIn(data, "story", "once upon");
    const forked = await forkThread(data, "ada", "story", "side", { now: () => T0 });
    expect(forked.index.threads.map((thread) => [thread.id, thread.archived === undefined])).toEqual([[MAIN_THREAD, true], ["side.2026-10-02", false], ["story", true], ["side", true]]);
  });

  test("is free for a sealed thread, and the archived thread moves aside when the seal opens", async () => {
    const { data } = place();
    await createThread(data, "ada", "letter", T0);
    await archiveThread(data, "ada", "letter", { now: () => "2026-10-02T00:00:00.000Z" });
    await sealThread(data, "ada", { id: "letter", label: "For later", unsealAt: Date.parse("2026-10-10T00:00:00.000Z") }, Date.parse("2026-10-03T00:00:00.000Z"));
    const opened = await openDueSeals(data, "ada", Date.parse("2026-10-11T00:00:00.000Z"));
    expect(opened.index?.threads.map((thread) => [thread.id, thread.label ?? null, thread.archived === undefined])).toEqual([[MAIN_THREAD, null, true], ["letter.2026-10-02", "letter", false], ["letter", "For later", true]]);
  });
});

describe("moving a thread's storage", () => {
  test("from the main thread copies its pictures, since the character's own folder holds them, and moving back merges them in", async () => {
    const { data, cache } = place();
    const own = imageBlobDir(cache, archiveKey("ada", MAIN_THREAD));
    mkdirSync(own, { recursive: true });
    writeFileSync(join(own, "one.png"), "1");
    moveThreadStorage(data, "ada", MAIN_THREAD, "main.2026-10-02");
    const moved = imageBlobDir(cache, archiveKey("ada", "main.2026-10-02"));
    expect([readdirSync(own), readdirSync(moved)]).toEqual([["one.png"], ["one.png"]]);
    writeFileSync(join(moved, "one.png"), "changed");
    writeFileSync(join(moved, "two.png"), "2");
    moveThreadStorage(data, "ada", "main.2026-10-02", MAIN_THREAD);
    expect([readdirSync(own).sort(), readFileSync(join(own, "one.png"), "utf8"), existsSync(moved)], "a picture already there is kept").toEqual([["one.png", "two.png"], "1", false]);
  });

  test("works where pictures are kept nowhere, and leaves no database open", async () => {
    const { data } = place(false);
    await talkedIn(data, "side", "hello");
    await archiveThread(data, "ada", "side", { now: () => T0 });
    moveThreadStorage(data, "ada", "side", "side.old");
    expect(said(data, "side.old")).toEqual(["hello", "reply to hello"]);
    closeStorageConnections();
    expect(handlesUnder(data)).toBe(0);
  });

  test("a thread that can't be made after the archived one moved aside still leaves the archived one listed where its history is", async () => {
    const { data } = place();
    await talkedIn(data, "side", "hello");
    await archiveThread(data, "ada", "side", { now: () => "2026-10-02T00:00:00.000Z" });
    expect(await outcomeOf(createThread(data, "ada", "side", T0, { pins: ["../out.md"] }))).toThrow();
    expect((await index(data)).threads.map((thread) => thread.id), "a refused thread moves nothing").toEqual([MAIN_THREAD, "side"]);
    writeFileSync(threadDataDir(data, "ada", "side"), "in the way");
    expect(await outcomeOf(createThread(data, "ada", "side", T0))).toThrow();
    expect([(await index(data)).threads.map((thread) => thread.id), said(data, "side.2026-10-02")]).toEqual([[MAIN_THREAD, "side.2026-10-02"], ["hello", "reply to hello"]]);
  });

  test("refuses to merge two threads' history into one", async () => {
    const { data } = place();
    await talkedIn(data, "a", "one");
    await talkedIn(data, "b", "two");
    await archiveThread(data, "ada", "a", { now: () => T0 });
    await archiveThread(data, "ada", "b", { now: () => T0 });
    expect(() => moveThreadStorage(data, "ada", "a", "b")).toThrow("archive ada/b already holds history");
    expect([said(data, "a"), said(data, "b")]).toEqual([["one", "reply to one"], ["two", "reply to two"]]);
  });
});
