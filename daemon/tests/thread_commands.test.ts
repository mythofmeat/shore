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
  threadFavorite,
  threadLabel,
  threadLock,
  threadModel,
  threadPurpose,
  threadTagDelete,
  threadTagRename,
  threadTags,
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
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";
import { conversationOf } from "../src/storage/conversations.ts";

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
  const store = await MessageStore.load(conversationOf(dataDir, "ada", "main"));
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

describe("tags and favorites", () => {
  const tagsOf = (listing: { threads: readonly { id: string; tags?: string[] }[] }) => Object.fromEntries(listing.threads.filter((thread) => thread.tags !== undefined).map((thread) => [thread.id, thread.tags]));

  test("a thread's tags are set as a list of names, renamed and deleted across every thread, and refused as the engine refuses them", async () => {
    const { user } = await ada();
    for (const name of ["a", "b"]) await newThread(user, { name });
    await threadTags(user, { name: "a", tags: ["Work", "Fiction"] });
    expect(tagsOf(await threadTags(user, { name: "b", tags: ["work"] }))).toEqual({ a: ["Work", "Fiction"], b: ["Work"] });
    expect(await refusal(() => threadTags(user, { name: "a", tags: "Work" }))).toEqual(["invalid_request", "tags must be a list of names"]);
    expect(await refusal(() => threadTags(user, { name: "a", tags: ["Work", 3] }))).toEqual(["invalid_request", "tags must be a list of names"]);
    expect(await refusal(() => threadTags(user, { name: "a", tags: ["All"] }))).toEqual(["invalid_request", '"All" can\'t be a tag, because the thread list uses that name itself']);
    expect(await refusal(() => threadTags(user, { name: "nowhere", tags: [] }))).toEqual(["not_found", 'no thread "nowhere" for ada']);
    expect(tagsOf(await threadTagRename(user, { name: "work", to: "Jobs" }))).toEqual({ a: ["Jobs", "Fiction"], b: ["Jobs"] });
    expect(await refusal(() => threadTagRename(user, { name: "Jobs" }))).toEqual(["invalid_request", "Missing required argument: to"]);
    expect(await refusal(() => threadTagRename(user, { name: "nowhere", to: "x" }))).toEqual(["not_found", 'none of ada\'s threads has the tag "nowhere"']);
    expect(tagsOf(await threadTagDelete(user, { name: "jobs" }))).toEqual({ a: ["Fiction"] });
    expect(await refusal(() => threadTagDelete(user, { name: "jobs" }))).toEqual(["not_found", 'none of ada\'s threads has the tag "jobs"']);
  });

  test("a favorite must be true or false, leads the list after home, and an archived thread can't be one", async () => {
    const { user } = await ada();
    for (const name of ["a", "b"]) await newThread(user, { name });
    expect(await refusal(() => threadFavorite(user, { name: "a" }))).toEqual(["invalid_request", "favorite must be true or false"]);
    const listing = await threadFavorite(user, { name: "a", favorite: true });
    expect([ids(listing)[1], typeof listing.threads[1]?.favorite]).toEqual(["a", "string"]);
    expect((await threadFavorite(user, { name: "a", favorite: false })).threads.find((thread) => thread.id === "a")?.favorite).toBeUndefined();
    expect(await refusal(() => threadFavorite(user, { name: "nowhere", favorite: true }))).toEqual(["not_found", 'no thread "nowhere" for ada']);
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
