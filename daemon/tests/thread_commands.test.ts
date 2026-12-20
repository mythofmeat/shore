import { describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { CharacterRegistry } from "../src/characters.ts";
import { CommandError } from "../src/commands/errors.ts";
import {
  archiveThread,
  forkThread,
  listThreads,
  markLater,
  markRead,
  newThread,
  switchThread,
  threadEffort,
  threadHide,
  threadLabel,
  threadModel,
  threadPin,
  threadProject,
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

async function ada(): Promise<{ user: ThreadContext; dataDir: string; registry: CharacterRegistry }> {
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
  return { user: { registry, character: "ada", current: "main" }, dataDir, registry };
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
  test("a project is one the character has, or none when cleared, and set on a thread that isn't there is refused as not found", async () => {
    const { user } = await ada();
    const projects = { ...user, projects: () => ["garden"] };
    await newThread(user, { name: "side" });
    const project = (listing: { threads: readonly { id: string; project?: string }[] }) => listing.threads.find((thread) => thread.id === "side")?.project;
    expect(project(await threadProject(projects, { name: "side", project: " garden " }))).toBe("garden");
    expect(project(await threadProject(projects, { name: "side" }))).toBeUndefined();
    expect(await refusal(() => threadProject(projects, { name: "side", project: "nowhere" }))).toEqual(["not_found", "Project not found: nowhere"]);
    expect(project(await threadProject(user, { name: "side", project: "anything" })), "with no list of projects to check against, any is taken").toBe("anything");
    expect(await refusal(() => threadProject(projects, { name: "nowhere", project: "garden" }))).toEqual(["not_found", 'no thread "nowhere" for ada']);
    expect(await refusal(() => newThread(projects, { name: "more", project: "nowhere" }))).toEqual(["not_found", "Project not found: nowhere"]);
    expect((await newThread(projects, { name: "more", project: "garden" })).threads.find((thread) => thread.id === "more")?.project).toBe("garden");
  });

  test("a new thread named from its first message is marked so only when it is given no label", async () => {
    const { user } = await ada();
    const made = async (args: Record<string, unknown>) => (await newThread(user, args)).threads.find((thread) => thread.id === args["name"]);
    expect(await made({ name: "a", auto_label: true })).toMatchObject({ auto_label: true });
    expect(await made({ name: "b", auto_label: true, label: "B" })).not.toHaveProperty("auto_label");
    expect(await made({ name: "c", auto_label: "yes" })).not.toHaveProperty("auto_label");
    expect(await made({ name: "d", model: "chat.fixture" })).toMatchObject({ chat_model: "chat.fixture" });
  });

  test("a label asked of the model comes from the daemon's namer, never with a label given too, and a daemon with no namer says it can't", async () => {
    const { user } = await ada();
    const asked: [string, string, AbortSignal | undefined][] = [];
    const titles = { rename: async (character: string, thread: string, signal?: AbortSignal) => { asked.push([character, thread, signal]); return await user.registry.setThreadLabel(character, thread, "By the model"); } };
    const signal = new AbortController().signal;
    const named = await threadLabel({ ...user, titles, signal }, { name: "main", auto: true });
    expect([named.threads.find((thread) => thread.id === "main")?.label, asked]).toEqual(["By the model", [["ada", "main", signal]]]);
    expect((await threadLabel({ ...user, titles }, { name: "main", label: "Typed", auto: false })).threads.find((thread) => thread.id === "main")?.label).toBe("Typed");
    expect(await refusal(() => threadLabel({ ...user, titles }, { name: "main", label: "Both", auto: true }))).toEqual(["invalid_request", "Specify either a label or auto, not both"]);
    expect(await refusal(() => threadLabel(user, { name: "main", auto: true }))).toEqual(["internal_error", "Auto-labeling is unavailable on this daemon"]);
    expect(asked.length, "only the first asked the namer").toBe(1);
    const failing = { rename: () => Promise.reject(new CommandError("invalid_request", "The model gave no name. Try again, or type one.")) };
    expect(await refusal(() => threadLabel({ ...user, titles: failing }, { name: "main", auto: true }))).toEqual(["invalid_request", "The model gave no name. Try again, or type one."]);
  });

  test("a label or project that isn't text is refused by name", async () => {
    const { user } = await ada();
    expect(await refusal(() => threadLabel(user, { name: "main", label: 5 }))).toEqual(["invalid_request", "label must be a string"]);
    expect(await refusal(() => newThread(user, { name: "side", project: ["x"] }))).toEqual(["invalid_request", "project must be a string"]);
  });

  test("a pin must be true or false, and is refused as not found for a thread that isn't there", async () => {
    const { user } = await ada();
    expect(await refusal(() => threadPin(user, { name: "main" }))).toEqual(["invalid_request", "pinned must be true or false"]);
    expect(await refusal(() => threadPin(user, { name: "main", pinned: "yes" }))).toEqual(["invalid_request", "pinned must be true or false"]);
    expect(await refusal(() => threadPin(user, { name: "nowhere", pinned: true }))).toEqual(["not_found", 'no thread "nowhere" for ada']);
    expect(typeof (await threadPin(user, { name: "main", pinned: true })).threads.find((thread) => thread.id === "main")?.pinned).toBe("string");
    expect((await threadPin(user, { name: "main", pinned: false })).threads.find((thread) => thread.id === "main")?.pinned).toBeUndefined();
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

describe("archiving several threads at once", () => {
  const shelved = (listing: { threads: readonly { id: string; archived?: string }[] }) => listing.threads.map((thread) => [thread.id, thread.archived ?? null] as const);

  test("archives each of them once, at one time and as asked, leaves the others, and moves on from the open one to the most recently active left", async () => {
    const { user, dataDir, registry } = await ada();
    for (const name of ["a", "b", "c", "d"]) await newThread(user, { name });
    const store = await MessageStore.load(conversationOf(dataDir, "ada", "d"));
    await store.append({ ...message(5, "user", "still going"), timestamp: "2099-01-01T00:00:00.000Z" });
    const archiveOne = registry.archiveThread.bind(registry);
    let minutes = 30;
    const archived = spyOn(registry, "archiveThread").mockImplementation(async (...args) => {
      minutes += 1;
      setSystemTime(new Date(at(minutes)));
      return await archiveOne(...args);
    });
    try {
      setSystemTime(new Date(at(minutes)));
      const left = await archiveThread({ ...user, current: "b" }, { name: ["c", "b", "c"], exclude: true });
      expect(archived.mock.calls.map(([, id, options]) => [id, options?.exclude])).toEqual([["c", true], ["b", true]]);
      expect([left.current, new Map(shelved(left))]).toEqual(["d", new Map([["main", null], ["a", null], ["b", at(30)], ["c", at(30)], ["d", null]])]);
      expect((await archiveThread(user, { name: ["a"] })).current, "an open thread that isn't one of them stays open").toBe("main");
    } finally {
      archived.mockRestore();
      setSystemTime();
    }
  });

  test("is refused whole when one of them isn't there, is archived already, or nothing would be left, or when it is cancelled first", async () => {
    const { user } = await ada();
    for (const name of ["a", "b"]) await newThread(user, { name });
    await archiveThread(user, { name: "b" });
    const before = shelved(listThreads(user));
    expect(await refusal(() => archiveThread(user, { name: ["a", "nowhere"] }))).toEqual(["not_found", 'no thread "nowhere" for ada']);
    expect(await refusal(() => archiveThread(user, { name: ["a", "b"] }))).toEqual(["invalid_request", `thread "b" for ada is archived, so it can't be archived again; unarchive it first`]);
    expect(await refusal(() => archiveThread(user, { name: ["a", "main"] }))).toEqual(["invalid_request", "those are all the threads ada has left, so they can't be archived together; start another first"]);
    for (const name of [undefined, [], [3]]) expect(await refusal(() => archiveThread(user, { name }))).toEqual(["invalid_request", "Missing required argument: name"]);
    const cancelled = new AbortController();
    cancelled.abort();
    expect(await rejectionOf(archiveThread({ ...user, signal: cancelled.signal }, { name: ["a"] }))).toBe(cancelled.signal.reason);
    expect(shelved(listThreads(user))).toEqual(before);
  });
});

describe("the thread list", () => {
  test("puts pinned threads first in the order they were pinned, then the rest newest first, then the archived, most recently archived first", async () => {
    const { user } = await ada();
    for (const name of ["a", "b", "c", "d"]) await newThread(user, { name });
    try {
      setSystemTime(new Date(at(20)));
      await threadPin(user, { name: "c", pinned: true });
      setSystemTime(new Date(at(21)));
      await threadPin(user, { name: "a", pinned: true });
      setSystemTime(new Date(at(22)));
      await archiveThread(user, { name: "b" });
      setSystemTime(new Date(at(23)));
      await archiveThread(user, { name: "d" });
    } finally {
      setSystemTime();
    }
    const activity = new Map([["main", { turns: 2, user_turns: 1, unread: 0, last_active: "2099-01-01T00:00:00.000Z" }]]);
    expect(ids(listThreads({ ...user, activity }))).toEqual(["c", "a", "main", "d", "b"]);
    expect(ids(listThreads(user)).slice(0, 2)).toEqual(["c", "a"]);
  });

  test("marks the thread the session has open, or the most recently active one when the session's isn't there", async () => {
    const { user } = await ada();
    setSystemTime(new Date("2099-01-01T00:00:00.000Z"));
    try {
      await newThread(user, { name: "later" });
    } finally {
      setSystemTime();
    }
    const marked = (current: string) => {
      const { threads, current: shown } = listThreads({ ...user, current });
      return [shown, threads.filter((thread) => thread.current).map((thread) => thread.id)];
    };
    expect([marked("main"), marked("nowhere")]).toEqual([["main", ["main"]], ["later", ["later"]]]);
  });
});

describe("marking a thread read", () => {
  test("through a time leaves the replies after it unread, with no time marks every reply read, and a time that doesn't parse is refused", async () => {
    const { user, dataDir } = await ada();
    const reads = new ThreadUnreadTracker({ dataDir, broadcast: () => {}, now: () => Date.parse(at(59)) });
    expect(markRead(user, reads, { name: "main", through: at(3) })).toEqual({ character: "ada", thread: "main", unread: 1, last_active: at(4) });
    expect(markRead(user, reads, { name: "main" })).toEqual({ character: "ada", thread: "main", unread: 0, last_active: at(4) });
    expect(await refusal(() => markRead(user, reads, { name: "main", through: "yesterday" }))).toEqual(["invalid_request", "Invalid through value: must be a valid timestamp"]);
  });

  test("as done also ends its wait for the user, and only then", async () => {
    const { user } = await ada();
    const asked: unknown[][] = [];
    const reads = { markRead: (...args: unknown[]) => { asked.push(args); return { character: "ada", thread: "main", unread: 0 }; }, markLater: () => { throw new Error("not asked for"); } };
    for (const done of [undefined, null, false, true]) markRead(user, reads, { name: "main", through: at(3), ...(done === undefined ? {} : { done }) });
    expect(asked).toEqual([false, false, false, true].map((done) => ["ada", "main", Date.parse(at(3)), done]));
  });

  test("is refused for a thread that isn't there, and by a daemon that keeps no read state", async () => {
    const { user, dataDir } = await ada();
    const reads = new ThreadUnreadTracker({ dataDir, broadcast: () => {} });
    expect(await refusal(() => markRead(user, reads, { name: "nowhere" }))).toEqual(["not_found", "Thread not found: nowhere"]);
    expect(await refusal(() => markRead(user, undefined, { name: "main" }))).toEqual(["internal_error", "Thread read state is unavailable on this daemon"]);
  });
});

describe("hiding a thread", () => {
  test("keeps when it was hidden until it is shown again, and takes the place of its pin, as a pin does of it", async () => {
    const { user } = await ada();
    const kept = async (change: Promise<{ threads: readonly { pinned?: string; hidden?: string }[] }>) => (await change).threads.map((thread) => [thread.pinned !== undefined, thread.hidden]);
    setSystemTime(new Date(at(10)));
    try {
      expect(await kept(threadPin(user, { name: "main", pinned: true }))).toEqual([[true, undefined]]);
      expect(await kept(threadHide(user, { name: "main", hidden: true }))).toEqual([[false, at(10)]]);
      setSystemTime(new Date(at(11)));
      expect(await kept(threadHide(user, { name: "main", hidden: true })), "hiding it again changes nothing").toEqual([[false, at(10)]]);
      expect(await kept(threadHide(user, { name: "main", hidden: false }))).toEqual([[false, undefined]]);
      await threadHide(user, { name: "main", hidden: true });
      expect(await kept(threadPin(user, { name: "main", pinned: false })), "taking off a pin it hasn't got leaves it hidden").toEqual([[false, at(11)]]);
      expect(await kept(threadPin(user, { name: "main", pinned: true }))).toEqual([[true, undefined]]);
    } finally {
      setSystemTime();
    }
  });

  test("ends when it is archived, and is refused for an archived thread, one that isn't there, and without saying which way", async () => {
    const { user } = await ada();
    await newThread(user, { name: "side" });
    await threadHide(user, { name: "side", hidden: true });
    await archiveThread(user, { name: "side" });
    const gone = user.registry.listThreads("ada").find((thread) => thread.archived !== undefined);
    expect(gone).not.toHaveProperty("hidden");
    expect((await refusal(() => threadHide(user, { name: gone?.id, hidden: true })) as unknown[])[0]).toBe("invalid_request");
    expect((await refusal(() => threadHide(user, { name: "nowhere", hidden: true })) as unknown[])[0]).toBe("not_found");
    expect(await refusal(() => threadHide(user, { name: "main" }))).toEqual(["invalid_request", "hidden must be true or false"]);
  });
});

describe("marking a thread as waiting", () => {
  test("has it wait though it has been read", async () => {
    const { user, dataDir } = await ada();
    const reads = new ThreadUnreadTracker({ dataDir, broadcast: () => {}, now: () => Date.parse(at(59)) });
    markRead(user, reads, { name: "main" });
    expect(await markLater(user, reads, { name: "main" })).toEqual({ character: "ada", thread: "main", unread: 0, waiting: true, last_active: at(4) });
  });

  test("lists a wake's quiet thread with the ones to open, or it would wait unseen", async () => {
    const { user, dataDir } = await ada();
    const reads = new ThreadUnreadTracker({ dataDir, broadcast: () => {} });
    await user.registry.createThread("ada", "lamp", { created_by: "character", wake: { reminder: 1, note: "Trim the lamp", at: at(5), set: at(5) } });
    const quiet = () => user.registry.listThreads("ada").map((thread) => [thread.id, thread.quiet === true]);
    expect(quiet()).toEqual([["main", false], ["lamp", true]]);
    expect(await markLater(user, reads, { name: "lamp" })).toMatchObject({ thread: "lamp", waiting: true });
    expect(quiet()).toEqual([["main", false], ["lamp", false]]);
  });

  test("is refused for a thread that isn't there, and by a daemon that keeps no read state", async () => {
    const { user, dataDir } = await ada();
    const reads = new ThreadUnreadTracker({ dataDir, broadcast: () => {} });
    expect(await refusal(() => markLater(user, reads, { name: "nowhere" }))).toEqual(["not_found", "Thread not found: nowhere"]);
    expect(await refusal(() => markLater(user, undefined, { name: "main" }))).toEqual(["internal_error", "Thread read state is unavailable on this daemon"]);
  });
});

describe("forking a thread", () => {
  test("copies the whole thread it was asked for, or else the current one, and says what it made", async () => {
    const { user } = await ada();
    const whole = await forkThread(user, { name: "copy" });
    expect(ids(whole)).toEqual(["copy", "main"]);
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
      expect(await refusal(() => forkThread(user, { name: "short", turns }))).toEqual(["invalid_request", "turns must be a positive integer"]);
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
