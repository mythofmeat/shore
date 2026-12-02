import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { CharacterRegistry } from "../src/characters.ts";
import { CommandError } from "../src/commands/errors.ts";
import {
  forkThread,
  markRead,
  newThread,
  switchThread,
  threadCompaction,
  threadEffort,
  threadFolderCreate,
  threadFolderDelete,
  threadFolderMove,
  threadFolderRename,
  threadFolderSort,
  threadLabel,
  threadLock,
  threadModel,
  threadMove,
  threadPurpose,
  threadSort,
  type ThreadContext,
} from "../src/commands/threads.ts";
import { defaultAppConfig } from "../src/config/app.ts";
import type { LoadedConfig } from "../src/config/loader.ts";
import { emptyCatalog } from "../src/config/models.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { MessageStore } from "../src/engine/message_store.ts";
import { ensureThreads } from "../src/engine/threads.ts";
import type { Message } from "../src/engine/types.ts";
import { ThreadUnreadTracker } from "../src/handler/thread_unread.ts";
import { tryBeginCompaction } from "../src/memory/compaction/manager.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { threadFile } from "../src/storage/files.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

const at = (minute: number): string => `2026-12-01T10:${String(minute).padStart(2, "0")}:00.000Z`;

function message(minute: number, role: Message["role"], text: string): Message {
  return { msg_id: `m${String(minute)}`, role, content: text, images: [], content_blocks: [{ type: "text", text }], timestamp: at(minute) };
}

async function ada(): Promise<{ user: ThreadContext; dataDir: string }> {
  const root = testTmp(`thread-commands-${crypto.randomUUID()}`);
  const configDir = join(root, "config");
  const dataDir = join(root, "data");
  mkdirSync(join(configDir, "characters", "ada", "workspace"), { recursive: true });
  writeFileSync(join(configDir, "characters", "ada", "workspace", "SOUL.md"), "Ada");
  mkdirSync(dataDir, { recursive: true });
  initializeDatabase(dataDir);
  await ensureThreads(dataDir, "ada", at(0));
  const store = await MessageStore.load(threadFile(dataDir, "ada", "main", "active.jsonl"));
  for (const line of [message(1, "user", "q1"), message(2, "assistant", "a1"), message(3, "user", "q2"), message(4, "assistant", "a2")]) await store.append(line);
  const config: LoadedConfig = {
    app: defaultAppConfig(),
    models: emptyCatalog(),
    providers: ProviderRegistry.empty(),
    dirs: { config: configDir, data: dataDir, runtime: join(root, "runtime"), cache: join(root, "cache") },
    rawTable: undefined,
  };
  const registry = await CharacterRegistry.create(configDir, dataDir, config);
  return { user: { registry, character: "ada", current: "main" }, dataDir };
}

async function refusal(run: () => unknown): Promise<unknown> {
  const error = await rejectionOf(Promise.resolve().then(run));
  return error instanceof CommandError ? [error.code, error.message] : error;
}

const ids = (listing: { threads: readonly { id: string }[] }): string[] => listing.threads.map((thread) => thread.id);

describe("switching threads", () => {
  test("to the thread already current changes nothing, to another one changes to it, and to one that isn't there is refused", async () => {
    const { user } = await ada();
    await newThread(user, { name: "side" });
    expect(switchThread(user, { name: "main" })).toEqual({ character: "ada", thread: "main", changed: false });
    expect(switchThread({ ...user, current: "gone" }, { name: "gone" })).toEqual({ character: "ada", thread: "gone", changed: false });
    expect(switchThread(user, { name: "side" })).toEqual({ character: "ada", thread: "side", changed: true });
    expect(await refusal(() => switchThread(user, { name: "nowhere" }))).toEqual(["not_found", "Thread not found: nowhere"]);
    expect(await refusal(() => switchThread(user, {}))).toEqual(["invalid_request", "Missing required argument: name"]);
  });
});

describe("changing a thread's settings", () => {
  test("a purpose is kept, and set on a thread that isn't there is refused as not found", async () => {
    const { user } = await ada();
    await newThread(user, { name: "side" });
    const listing = await threadPurpose(user, { name: "side", purpose: " Keep the light " });
    expect(listing.threads.find((thread) => thread.id === "side")?.purpose).toBe("Keep the light");
    expect(await refusal(() => threadPurpose(user, { name: "nowhere", purpose: "x" }))).toEqual(["not_found", 'no thread "nowhere" for ada']);
  });

  test("a label that isn't text is refused by name", async () => {
    const { user } = await ada();
    expect(await refusal(() => threadLabel(user, { name: "main", label: 5 }))).toEqual(["invalid_request", "label must be a string"]);
    expect(await refusal(() => newThread(user, { name: "side", purpose: ["x"] }))).toEqual(["invalid_request", "purpose must be a string"]);
  });

  test("a lock or compaction setting must be true or false, and is refused as not found for a thread that isn't there", async () => {
    const { user } = await ada();
    expect(await refusal(() => threadLock(user, { name: "main" }))).toEqual(["invalid_request", "locked must be true or false"]);
    expect(await refusal(() => threadLock(user, { name: "main", locked: "yes" }))).toEqual(["invalid_request", "locked must be true or false"]);
    expect(await refusal(() => threadLock(user, { name: "nowhere", locked: true }))).toEqual(["not_found", 'no thread "nowhere" for ada']);
    expect((await threadLock(user, { name: "main", locked: true })).threads.find((thread) => thread.id === "main")?.locked).toBe(true);
    expect(await refusal(() => threadCompaction(user, { name: "main" }))).toEqual(["invalid_request", "compaction must be true or false"]);
    expect((await threadCompaction(user, { name: "main", compaction: false })).threads.find((thread) => thread.id === "main")?.compaction).toBe(false);
  });

  test("a model set on a thread that isn't there is refused as not found", async () => {
    const { user } = await ada();
    expect(await refusal(() => threadModel(user, { name: "nowhere", model: "chat.fixture" }))).toEqual(["not_found", 'no thread "nowhere" for ada']);
  });

  test("an effort is kept trimmed and cleared when empty, must be text, and set on a thread that isn't there is refused as not found", async () => {
    const { user } = await ada();
    const effort = (listing: { threads: readonly { id: string; reasoning_effort?: string }[] }) => listing.threads.find((thread) => thread.id === "main")?.reasoning_effort;
    expect(effort(await threadEffort(user, { name: "main", effort: " high " }))).toBe("high");
    expect(effort(await threadEffort(user, { name: "main", effort: "  " }))).toBeUndefined();
    await threadEffort(user, { name: "main", effort: "low" });
    expect(effort(await threadEffort(user, { name: "main" }))).toBeUndefined();
    expect(await refusal(() => threadEffort(user, { name: "main", effort: 3 }))).toEqual(["invalid_request", "effort must be a string"]);
    expect(await refusal(() => threadEffort(user, { name: "nowhere", effort: "high" }))).toEqual(["not_found", 'no thread "nowhere" for ada']);
  });

  test("a change that is cancelled fails with the cancellation itself", async () => {
    const { user } = await ada();
    const cancelled = new AbortController();
    cancelled.abort();
    expect(await rejectionOf(threadLabel({ ...user, signal: cancelled.signal }, { name: "main", label: "Lamp" }))).toBe(cancelled.signal.reason);
  });
});

describe("arranging threads", () => {
  test("threads are listed by activity or in the order they were put in, and the choice must be true or false", async () => {
    const { user } = await ada();
    expect((await threadSort(user, { by_activity: false })).manual_order).toBe(true);
    expect((await threadSort(user, { by_activity: true })).manual_order).toBeUndefined();
    expect(await refusal(() => threadSort(user, {}))).toEqual(["invalid_request", "by_activity must be true or false"]);
  });

  test("a thread moved above another is listed above it, and one moved with no place goes to the end", async () => {
    const { user } = await ada();
    for (const name of ["a", "b", "c"]) await newThread(user, { name });
    await threadSort(user, { by_activity: false });
    for (const name of ["a", "b", "c"]) await threadMove(user, { name });
    expect(ids(await threadMove(user, { name: "c", before: "a" }))).toEqual(["main", "c", "a", "b"]);
    expect(ids(await threadMove(user, { name: "c" }))).toEqual(["main", "a", "b", "c"]);
  });

  test("a folder can be made, renamed, moved, sorted by activity and deleted, and renaming one needs the new name", async () => {
    const { user } = await ada();
    await threadFolderCreate(user, { name: "Drafts" });
    expect((await threadFolderCreate(user, { name: "Busy" })).folders).toEqual([{ name: "Drafts" }, { name: "Busy" }]);
    expect((await threadFolderRename(user, { name: "Drafts", to: "Old" })).folders).toEqual([{ name: "Old" }, { name: "Busy" }]);
    expect(await refusal(() => threadFolderRename(user, { name: "Old" }))).toEqual(["invalid_request", "Missing required argument: to"]);
    expect((await threadFolderMove(user, { name: "Busy", before: "Old" })).folders).toEqual([{ name: "Busy" }, { name: "Old" }]);
    expect((await threadFolderSort(user, { name: "Busy", by_activity: true })).folders).toEqual([{ name: "Busy", by_activity: true }, { name: "Old" }]);
    expect(await refusal(() => threadFolderSort(user, { name: "Busy" }))).toEqual(["invalid_request", "by_activity must be true or false"]);
    expect((await threadFolderDelete(user, { name: "Busy" })).folders).toEqual([{ name: "Old" }]);
  });
});

describe("marking a thread read", () => {
  test("through a time leaves the replies after it unread, with no time marks every reply read, and a time that doesn't parse is refused", async () => {
    const { user, dataDir } = await ada();
    const reads = new ThreadUnreadTracker({ dataDir, broadcast: () => {}, now: () => Date.parse(at(59)) });
    expect(markRead(user, reads, { name: "main", through: at(3) })).toEqual({ character: "ada", thread: "main", unread: 1, last_active: at(4) });
    expect(markRead(user, reads, { name: "main" })).toEqual({ character: "ada", thread: "main", unread: 0, last_active: at(4) });
    expect(await refusal(() => markRead(user, reads, { name: "main", through: "yesterday" }))).toEqual(["invalid_request", "through must be a timestamp, like the one on the last message read"]);
  });

  test("is refused for a thread that isn't there, and by a daemon that keeps no read state", async () => {
    const { user, dataDir } = await ada();
    const reads = new ThreadUnreadTracker({ dataDir, broadcast: () => {} });
    expect(await refusal(() => markRead(user, reads, { name: "nowhere" }))).toEqual(["not_found", "Thread not found: nowhere"]);
    expect(await refusal(() => markRead(user, undefined, { name: "main" }))).toEqual(["internal_error", "this daemon keeps no read state for threads"]);
  });
});

describe("forking a thread", () => {
  test("copies the whole thread it was asked for, or else the current one, and says what it made", async () => {
    const { user } = await ada();
    const whole = await forkThread(user, { name: "copy" });
    expect(ids(whole)).toEqual(["main", "copy"]);
    expect(whole.fork).toMatchObject({ thread: "copy", source: "main", turns: 2, scope: "full" });
    expect(Object.keys(whole.fork)).not.toContain("requested_turns");
    expect((await forkThread(user, { name: "again", from: "copy", turns: null })).fork).toMatchObject({ thread: "again", source: "copy", turns: 2, scope: "full" });
  });

  test("with a number of turns copies only that many of the last turns", async () => {
    const { user } = await ada();
    expect((await forkThread(user, { name: "short", turns: 1 })).fork).toMatchObject({ thread: "short", source: "main", turns: 1, scope: "last_turns", requested_turns: 1 });
  });

  test("with turns that aren't a positive whole number is refused", async () => {
    const { user } = await ada();
    for (const turns of [0, -1, 1.5, "2"]) {
      expect(await refusal(() => forkThread(user, { name: "short", turns }))).toEqual(["invalid_request", "turns must be a positive whole number of turns"]);
    }
  });

  test("from a thread that isn't there is refused as not found, and while a compaction holds the character as busy", async () => {
    const { user, dataDir } = await ada();
    expect(await refusal(() => forkThread(user, { name: "copy", from: "nowhere" }))).toEqual(["not_found", 'no thread "nowhere" for ada']);
    const guard = tryBeginCompaction(dataDir, "ada");
    try {
      expect(await refusal(() => forkThread(user, { name: "copy" }))).toEqual(["busy", "cannot fork ada/main right now: a compaction pass holds this character — retry once the operation in flight finishes"]);
    } finally {
      guard?.release();
    }
  });
});
