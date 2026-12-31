import { describe, expect, spyOn, test } from "bun:test";
import { MAX_THREAD_ID_LENGTH, noteContextTokens, threadContextTokens, unarchiveThread, archiveThread, assertThreadId, isValidThreadId, createThread, ensureThreads, firstUnreadReply, markThreadRead, readThreadsIndex, latestThread, latestThreadOf, setThreadEffort, setThreadPinned, threadActivityNow, threadChatChoice, threadChatModel, threadChoiceOf, threadModelOf, projectModelOf, threadReadMark, writeThreadsIndex, type ThreadRecord, type ThreadsIndex, noteReplyFailed, latestNews, startReadMarkBefore, unreadSince } from "../src/engine/threads.ts";
import { projectFiles } from "../src/engine/projects.ts";
import { readFileSync, readFile } from "./support/stored_files.ts";
import { mkdirSync, mkdtempSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CharacterRegistry } from "../src/characters.ts";
import { defaultAppConfig } from "../src/config/app.ts";
import { MAIN_THREAD, archiveKey, characterThreadsIndex, threadDataDir, threadDocument } from "../src/config/dirs.ts";
import { readDocument, writeDocument } from "../src/storage/documents.ts";
import { archiveAndRetain } from "../src/memory/compaction/archive.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { bookPathIn, readBook, sessionKey, SESSION_BOOK_VERSION, writeBook, type SessionRecord } from "../src/llm/providers/agent_sessions.ts";
import { emptyCatalog } from "../src/config/models.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { type LoadedConfig } from "../src/config/loader.ts";
import { closeStorageConnections, pack, withStorage } from "../src/storage/store.ts";
import { mkdir, rm } from "node:fs/promises";
import { HISTORY_DB_FILE, HistoryStore } from "../src/engine/history_store.ts";
import { FORK_MARKER_FILE, forkThread, recoverForks, selectForkContext } from "../src/engine/fork.ts";
import { versionOf } from "../src/engine/versions.ts";
import { MessageStore, serializeMessages } from "../src/engine/message_store.ts";
import { refreshConversation, withConversation } from "../src/engine/lifecycle.ts";
import type { ConversationEngine } from "../src/engine/conversation.ts";
import { type ContentBlock, type Message } from "../src/engine/types.ts";
import { required } from "../src/util/required.ts";
import { testTmp } from "./support/tmp.ts";
import { handlesUnder } from "./support/handles.ts";
import { outcomeOf, rejectionOf } from "./support/outcome.ts";
import { appendConversationLine, conversationOf, forgetThreadState, readConversation, replaceConversationSuffix, startConversation, updateConversationLine, writeConversation } from "../src/storage/conversations.ts";
import { asConversation } from "./support/storage.ts";
import * as conversations from "../src/storage/conversations.ts";
import { readPromptSnapshotFile, writePromptSnapshotFile } from "./support/storage.ts";

describe("project file paths", () => {
  test("lose empty and dot parts, and one that names nothing is refused", () => {
    expect(projectFiles(["stories//lighthouse.md", "stories/./notes.md", "/workspace/./plan.md"])).toEqual(["stories/lighthouse.md", "stories/notes.md", "plan.md"]);
    expect(() => projectFiles(["."])).toThrow("empty file path");
  });
});

describe("thread ids", () => {
  test("accepts ordinary ids and rejects path-shaped ones", () => {
    expect(isValidThreadId("main")).toBe(true);
    expect(isValidThreadId("a")).toBe(true);
    expect(() => assertThreadId("../escape")).toThrow("invalid thread id");
    expect(() => assertThreadId("side")).not.toThrow();
    expect(isValidThreadId("agent-sdk-eval")).toBe(true);
    expect(isValidThreadId("v1.2_scratch")).toBe(true);

    expect(isValidThreadId("")).toBe(false);
    expect(isValidThreadId(".")).toBe(false);
    expect(isValidThreadId("..")).toBe(false);
    expect(isValidThreadId("../escape")).toBe(false);
    expect(isValidThreadId("a/b")).toBe(false);
    expect(isValidThreadId("-leading")).toBe(false);
    expect(isValidThreadId("_leading")).toBe(false);
    expect(isValidThreadId("with space")).toBe(false);
    expect(isValidThreadId("a".repeat(MAX_THREAD_ID_LENGTH))).toBe(true);
    expect(isValidThreadId("a".repeat(MAX_THREAD_ID_LENGTH + 1))).toBe(false);
  });
});

function config(configDir: string, dataDir: string, root: string): LoadedConfig {
  return {
    app: defaultAppConfig(),
    models: emptyCatalog(),
    providers: ProviderRegistry.empty(),
    dirs: {
      config: configDir,
      data: dataDir,
      runtime: join(root, "runtime"),
      cache: join(root, "cache"),
    },
    rawTable: undefined,
  };
}

async function registryWith(...characters: string[]): Promise<{
  registry: CharacterRegistry;
  dataDir: string;
  configDir: string;
  loaded: LoadedConfig;
}> {
  const root = mkdtempSync(join(tmpdir(), "shore-registry-threads-"));
  const configDir = join(root, "config");
  const dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true });
  for (const name of characters) {
    const dir = join(configDir, "characters", name, "workspace");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SOUL.md"), `${name} soul`);
  }
  const loaded = config(configDir, dataDir, root);
  const registry = await CharacterRegistry.create(configDir, dataDir, loaded);
  return { registry, dataDir, configDir, loaded };
}

describe("creating a thread", () => {
  test("makes its data folder, records a chosen model only when there is one, and refuses a second thread of the same id", async () => {
    const data = await freshDataDir();
    const plain = await createThread(data, "ada", "side", NOW);
    expect(existsSync(join(data, "ada", "threads", "side"))).toBe(true);
    expect(plain.threads.find((thread) => thread.id === "side")).toStrictEqual({ id: "side", created_at: NOW });
    const chosen = await createThread(data, "ada", "other", NOW, { chat_model: "anthropic:claude-one" });
    expect(chosen.threads.find((thread) => thread.id === "other")).toStrictEqual({ id: "other", created_at: NOW, chat_model: "anthropic:claude-one" });
    expect(await outcomeOf(createThread(data, "ada", "side", NOW))).toThrow('thread "side" already exists for ada');
  });

  test("is the first change to a character's threads, which makes the main thread's folder too unless it only looks", async () => {
    const data = await freshDataDir();
    await ensureThreads(data, "ada", NOW, true);
    expect(existsSync(join(data, "ada", "threads", "main"))).toBe(false);
    await ensureThreads(data, "ada", NOW);
    expect(existsSync(join(data, "ada", "threads", "main"))).toBe(true);
  });

  test("reuses a folder an earlier thread of the same id left behind", async () => {
    const data = await freshDataDir();
    mkdirSync(join(data, "ada", "threads", "again"), { recursive: true });
    expect((await createThread(data, "ada", "again", NOW)).threads.map((thread) => thread.id)).toContain("again");
  });
});

function historyHandles(dataDir: string): () => number {
  const history = join(realpathSync(dataDir), HISTORY_DB_FILE);
  return () => readdirSync("/proc/self/fd").filter((descriptor) => {
    try {
      return readlinkSync(`/proc/self/fd/${descriptor}`).startsWith(history);
    } catch {
      return false;
    }
  }).length;
}

async function whenIdle(engine: ConversationEngine): Promise<void> {
  await withConversation(engine.conversationDir, "update", async () => {});
}

describe("an engine the registry lets go of", () => {
  const closed = (engine: ConversationEngine): boolean => {
    try {
      engine.segments().segmentCount();
      return false;
    } catch {
      return true;
    }
  };

  test("is closed when its thread is archived or its character is removed, and the next engine takes over its handle on shore.db", async () => {
    const { registry, dataDir, configDir, loaded } = await registryWith("aria", "bea");
    const open = historyHandles(dataDir);
    await registry.createThread("aria", "side");
    const side = await registry.getOrCreate("aria", "side");
    const withOne = open();
    await registry.archiveThread("aria", "side");
    await whenIdle(side);
    await registry.createThread("aria", "second");
    await registry.getOrCreate("aria", "second");
    expect([closed(side), open()]).toEqual([true, withOne]);

    const bea = await registry.getOrCreate("bea");
    const withThree = open();
    rmSync(join(configDir, "characters", "bea"), { recursive: true });
    expect((await registry.reloadRuntimeState(loaded)).droppedEngines).toBe(1);
    await whenIdle(bea);
    await registry.createThread("aria", "third");
    await registry.getOrCreate("aria", "third");
    expect([closed(bea), open()]).toEqual([true, withThree]);
  });

  test("keeps working until whatever is using its conversation is done, and a reload afterwards opens nothing", async () => {
    const { registry } = await registryWith("aria");
    await registry.createThread("aria", "side");
    const side = await registry.getOrCreate("aria", "side");
    await withConversation(side.conversationDir, "turn", async () => {
      await registry.archiveThread("aria", "side");
      await Bun.sleep(20);
      expect(closed(side)).toBe(false);
    });
    await whenIdle(side);
    expect(closed(side)).toBe(true);
    await refreshConversation(side.conversationDir);
    expect(closed(side)).toBe(true);
  });
});

describe("reloading", () => {
  test("an engine moves its revision on, and opens shore.db afresh if it has gone", async () => {
    const { registry, dataDir } = await registryWith("aria");
    await registry.createThread("aria", "side");
    const side = await registry.getOrCreate("aria", "side");
    const revision = side.currentRevision();
    const db = join(dataDir, HISTORY_DB_FILE);
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${db}${suffix}`, { force: true });
    await side.reload();
    const store = HistoryStore.open(db);
    try {
      store.putSegment("aria/side", 0, { file: "0001.jsonl", compacted_at: NOW }, []);
    } finally {
      store.close();
    }
    expect([side.currentRevision(), side.segments().segmentCount()]).toEqual([revision + 1, 1]);
  });

  test("the runtime state takes the new config, forgets each character's own config and a removed character's threads, and says whether the characters changed", async () => {
    const { registry, configDir, loaded } = await registryWith("aria", "bea");
    await registry.createThread("aria", "side");
    await registry.createThread("bea", "side");
    const own = join(configDir, "characters", "aria", "config.toml");
    writeFileSync(own, '[chat]\ndisplay_name = "Mara"\n');
    expect(registry.effectiveConfig("aria").app.chat.display_name).toBe("Mara");
    writeFileSync(own, '[chat]\ndisplay_name = "Pip"\n');
    const next = { ...loaded };
    expect(await registry.reloadRuntimeState(next)).toEqual({ availableBefore: 2, availableAfter: 2, characterDiscoveryChanged: false, droppedEngines: 0 });
    expect(registry.globalConfig()).toBe(next);
    expect(registry.effectiveConfig("aria").app.chat.display_name).toBe("Pip");

    rmSync(join(configDir, "characters", "bea"), { recursive: true });
    expect(await registry.reloadRuntimeState(next)).toEqual({ availableBefore: 2, availableAfter: 1, characterDiscoveryChanged: true, droppedEngines: 0 });
    expect(registry.listThreads("aria").map((thread) => thread.id)).toContain("side");
    expect(registry.listThreads("bea")).toEqual([]);
  });
});

describe("concurrent thread-index mutations", () => {
  test("two threads created at once both survive on disk and in the registry", async () => {
    const { registry, dataDir } = await registryWith("aria");

    await Promise.all([
      registry.createThread("aria", "alpha"),
      registry.createThread("aria", "beta"),
    ]);

    const onDisk = JSON.parse(
      readFileSync(characterThreadsIndex(dataDir, "aria"), "utf8"),
    ) as { threads: Array<{ id: string }> };

    expect(onDisk.threads.map((t) => t.id).sort()).toEqual([MAIN_THREAD, "alpha", "beta"].sort());
    expect(registry.listThreads("aria").map((t) => t.id).sort()).toEqual(
      [MAIN_THREAD, "alpha", "beta"].sort(),
    );
  });

  test("archiving a thread forgets its engine until it is unarchived, which starts it afresh", async () => {
    const { registry } = await registryWith("aria");
    await registry.createThread("aria", "side");
    const old = await registry.getOrCreate("aria", "side");
    await registry.archiveThread("aria", "side");
    expect(registry.listThreads("aria").find((t) => t.id === "side")?.archived).toBeString();
    await registry.unarchiveThread("aria", "side");
    expect(registry.listThreads("aria").find((t) => t.id === "side")).not.toHaveProperty("archived");
    expect(await registry.getOrCreate("aria", "side")).not.toBe(old);
  });

  test("a change asked for after its stop arrived is never made", async () => {
    const { registry } = await registryWith("aria");
    const stop = new AbortController();
    stop.abort(new Error("stopped"));
    expect(await outcomeOf(registry.createThread("aria", "late", undefined, stop.signal))).toThrow("stopped");
    expect(registry.listThreads("aria").map((t) => t.id)).toEqual([MAIN_THREAD]);
  });

  test("a create racing an archive leaves the index consistent", async () => {
    const { registry, dataDir } = await registryWith("aria");
    await registry.createThread("aria", "doomed");

    await Promise.all([
      registry.createThread("aria", "fresh"),
      registry.archiveThread("aria", "doomed"),
    ]);

    const onDisk = JSON.parse(
      readFileSync(characterThreadsIndex(dataDir, "aria"), "utf8"),
    ) as { threads: Array<{ id: string }> };

    const byName = (a: string, b: string) => a.localeCompare(b);
    expect(onDisk.threads.map((t) => t.id).sort(byName)).toEqual(["doomed", "fresh", MAIN_THREAD].sort(byName));
    expect(registry.listThreads("aria").map((t) => `${t.id}${t.archived === undefined ? "" : " (archived)"}`).sort(byName)).toEqual(["doomed (archived)", "fresh", MAIN_THREAD].sort(byName));
  });
});

const NOW = "2026-09-05T12:00:00.000Z";

let counter = 0;

async function freshDataDir(): Promise<string> {
  counter += 1;
  const dir = testTmp(`fork-${String(counter)}`);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  return dir;
}

function message(partial: Partial<Message> & Pick<Message, "msg_id" | "role">): Message {
  const blocks = partial.content_blocks ?? [{ type: "text", text: partial.content ?? "" }];
  return {
    content: partial.content ?? "",
    images: [],
    timestamp: NOW,
    ...partial,
    content_blocks: blocks,
  };
}

function user(id: string, text: string): Message {
  return message({ msg_id: id, role: "user", content: text });
}

function assistant(id: string, text: string, extra: Partial<Message> = {}): Message {
  return message({ msg_id: id, role: "assistant", content: text, ...extra });
}

function toolUse(id: string, useId: string): Message {
  const blocks: ContentBlock[] = [{ type: "tool_use", id: useId, name: "read", input: {} }];
  return message({ msg_id: id, role: "assistant", content_blocks: blocks });
}

function toolResult(id: string, useId: string): Message {
  const blocks: ContentBlock[] = [
    { type: "tool_result", tool_use_id: useId, content: "ok" },
  ];
  return message({ msg_id: id, role: "user", content_blocks: blocks });
}

async function seed(root: string, character: string, thread: string, messages: Message[]) {
  await ensureThreads(root, character, NOW);
  if (thread !== "main") await createThread(root, character, thread, NOW);
  const path = join(root, character, "threads", thread, "active.jsonl");
  const store = await MessageStore.load(asConversation(path));
  for (const msg of messages) await store.append(msg);
  return path;
}

async function readMessages(path: string): Promise<Message[]> {
  const store = await MessageStore.load(asConversation(path));
  return [...store.messages()];
}

describe("a thread a reminder woke", () => {
  test("written when reminders were alarms reads its alarm's number as its reminder's", async () => {
    const root = await freshDataDir();
    const old = { alarm: 3, note: "Water", at: NOW } as unknown as NonNullable<ThreadRecord["wake"]>;
    await writeThreadsIndex(root, "ada", { version: 1, threads: [{ id: "water", created_at: NOW, wake: old }, { id: "sky", created_at: NOW, wake: { reminder: 4, note: "Sky", at: NOW } }, { id: "both", created_at: NOW, wake: { ...old, reminder: 5 } }, { id: "main", created_at: NOW }] });
    expect((await readThreadsIndex(root, "ada"))?.threads.map((thread) => thread.wake)).toEqual([{ reminder: 3, note: "Water", at: NOW }, { reminder: 4, note: "Sky", at: NOW }, { reminder: 5, note: "Water", at: NOW }, undefined]);
  });
});

describe("choosing what a fork copies", () => {

  test("a tool exchange travels whole, results attached to the call that made them", () => {
    const messages = [
      user("u1", "one"),
      assistant("a1", "reply one"),
      user("u2", "two"),
      toolUse("a2", "call-1"),
      toolResult("r2", "call-1"),
      assistant("a3", "reply two"),
    ];
    const selected = selectForkContext(messages, 1);
    expect(selected.map((m) => m.msg_id)).toEqual(["u2", "a2", "r2", "a3"]);
  });

  test("as many turns as there are, or more, copies everything, even what the character said before the first turn", () => {
    const messages = [assistant("a0", "hello"), user("u1", "one"), assistant("a1", "reply one"), user("u2", "two"), assistant("a2", "reply two")];
    const copied = (turns: number | undefined) => selectForkContext(messages, turns).map((m) => m.msg_id);
    expect([copied(2), copied(5), copied(undefined), copied(1)]).toEqual([["a0", "u1", "a1", "u2", "a2"], ["a0", "u1", "a1", "u2", "a2"], ["a0", "u1", "a1", "u2", "a2"], ["u2", "a2"]]);
    expect(selectForkContext([assistant("a0", "hello")], 1).map((m) => m.msg_id)).toEqual(["a0"]);
  });

  test("a message version is the prefix and something after it", () => {
    expect([versionOf({ version: "mv_1" }), versionOf({ version: "mv_" }), versionOf({ version: "v1" }), versionOf({})]).toEqual(["mv_1", undefined, undefined, undefined]);
  });
});

describe("forking a thread", () => {
  test("a path-shaped thread id is refused before anything is written", async () => {
    const root = await freshDataDir();
    await seed(root, "ada", "main", [user("u1", "first"), assistant("a1", "reply")]);
    expect(await outcomeOf(forkThread(root, "ada", "main", "../escape", { now: () => NOW }))).toThrow("invalid thread id");
    for (const id of ["../escape", "two words", "-garden", ".garden"]) expect(await outcomeOf(createThread(root, "ada", id, NOW))).toThrow("invalid thread id");
    expect((await readThreadsIndex(root, "ada"))?.threads.map((thread) => thread.id)).toEqual(["main"]);
    expect(existsSync(join(root, "ada", "escape"))).toBe(false);
    expect(existsSync(join(root, "escape"))).toBe(false);
  });

  test("leaves nothing open behind it", async () => {
    const root = await freshDataDir();
    await seed(root, "ada", "main", [user("u1", "first"), assistant("a1", "reply")]);
    await forkThread(root, "ada", "main", "spin", { now: () => NOW });
    closeStorageConnections();
    expect(handlesUnder(root)).toBe(0);
  });

  test("the child holds a copy the parent can no longer change", async () => {
    const root = await freshDataDir();
    const path = await seed(root, "ada", "main", [
      user("u1", "first"),
      assistant("a1", "reply"),
    ]);

    const result = await forkThread(root, "ada", "main", "spin", { now: () => NOW });
    expect(result.fork.turn_count).toBe(1);

    const parent = await MessageStore.load(asConversation(path));
    await parent.edit("u1", "rewritten");
    await parent.append(user("u2", "later"));

    const child = await readMessages(join(root, "ada", "threads", "spin", "active.jsonl"));
    expect(child.map((m) => m.content)).toEqual(["first", "reply"]);
  });

  test("a directory that already holds data is never overwritten", async () => {
    const root = await freshDataDir();
    await seed(root, "ada", "main", [user("u1", "first")]);
    const squatter = join(root, "ada", "threads", "spin");
    await mkdir(squatter, { recursive: true });
    writeConversation(asConversation(join(squatter, "active.jsonl")), "keep me\n");

    expect(await outcomeOf(forkThread(root, "ada", "main", "spin", { now: () => NOW }))).toThrow(
      /already holds data/,
    );
    expect(await readFile(join(squatter, "active.jsonl"), "utf8")).toBe("keep me\n");
  });
});

describe("recovering an interrupted fork", () => {
  test("a failure before the registry publishes leaves no child and no provenance", async () => {
    const root = await freshDataDir();
    const path = await seed(root, "ada", "main", [user("u1", "first")]);

    expect(
      await outcomeOf(forkThread(root, "ada", "main", "spin", { now: () => NOW, failAfter: "provenance" })),
    ).toThrow(/injected/);

    expect(existsSync(join(root, "ada", "threads", "spin", FORK_MARKER_FILE))).toBe(true);
    expect(await recoverForks(root, "ada")).toEqual(["spin"]);
    expect(existsSync(join(root, "ada", "threads", "spin"))).toBe(false);
    expect((await readThreadsIndex(root, "ada"))?.threads.map((t) => t.id)).toEqual(["main"]);

    const store = HistoryStore.open(join(root, HISTORY_DB_FILE));
    try {
      expect(store.threadForks("ada")).toEqual([]);
    } finally {
      store.close();
    }
    expect(await readMessages(path)).toHaveLength(1);
  });

  test("a crash before the context is written leaves the source untouched", async () => {
    const root = await freshDataDir();
    const path = await seed(root, "ada", "main", [user("u1", "first")]);

    expect(
      await outcomeOf(forkThread(root, "ada", "main", "spin", { now: () => NOW, failAfter: "context" })),
    ).toThrow(/injected/);

    await recoverForks(root, "ada");
    expect(existsSync(join(root, "ada", "threads", "spin"))).toBe(false);
    expect(await readMessages(path)).toHaveLength(1);
  });

  test("a marker that isn't a whole fork marker is left alone, and a whole one for a thread never listed is rolled back", async () => {
    const root = await freshDataDir();
    await seed(root, "ada", "main", [user("u1", "first")]);
    const whole = { version: 1, fork_id: "fk_1", character: "ada", child: "spin", source: "main", created_at: NOW, turn_count: 1 };
    const { fork_id: _id, ...noId } = whole;
    const { source: _source, ...noSource } = whole;
    const { character: _character, ...noCharacter } = whole;
    const markers: Record<string, string> = {
      spin: JSON.stringify(whole), "no-id": JSON.stringify(noId), "no-source": JSON.stringify(noSource), "no-character": JSON.stringify(noCharacter),
      "old-version": JSON.stringify({ ...whole, version: 2 }), garbled: "not json", empty: "null",
    };
    for (const [dir, marker] of Object.entries(markers)) {
      mkdirSync(join(root, "ada", "threads", dir), { recursive: true });
      writeFileSync(join(root, "ada", "threads", dir, FORK_MARKER_FILE), marker);
    }
    expect(await recoverForks(root, "ada")).toEqual(["spin"]);
    expect(Object.keys(markers).filter((dir) => existsSync(join(root, "ada", "threads", dir))).sort()).toEqual(["empty", "garbled", "no-character", "no-id", "no-source", "old-version"]);
  });

  test("a fork while a compaction is mid-flight in the character is refused as busy", async () => {
    const root = await freshDataDir();
    await seed(root, "ada", "main", [user("u1", "first")]);
    const history = HistoryStore.open(join(root, HISTORY_DB_FILE));
    history.beginCompaction(archiveKey("ada", "main"), { file: HISTORY_DB_FILE, compacted_at: NOW }, [user("u0", "older")], "before\n", "after\n");
    history.close();
    expect(String(await rejectionOf(forkThread(root, "ada", "main", "spin", { now: () => NOW })))).toBe("ForkBusy: cannot fork ada/main right now: a compaction is mid-flight in this character — retry once the operation in flight finishes");
  });

  test("two forks racing for the same name leave exactly one thread", async () => {
    const root = await freshDataDir();
    await seed(root, "ada", "main", [user("u1", "first")]);

    const outcomes = await Promise.allSettled([
      forkThread(root, "ada", "main", "spin", { now: () => NOW }),
      forkThread(root, "ada", "main", "spin", { now: () => NOW }),
    ]);
    expect(outcomes.filter((o) => o.status === "fulfilled")).toHaveLength(1);
    expect((await readThreadsIndex(root, "ada"))?.threads.map((t) => t.id)).toEqual(["main", "spin"]);
  });
});

describe("thread activity", () => {
  const line = (fields: Partial<Message>): string => `${JSON.stringify({ msg_id: crypto.randomUUID(), images: [], alternatives: [], ...fields })}\n`;
  const asked = (timestamp: string, text = "hello"): string => line({ role: "user", timestamp, content_blocks: [{ type: "text", text }] });
  const reply = (timestamp: string, text = "hi"): string => line({ role: "assistant", timestamp, content_blocks: [{ type: "text", text }] });

  test("archiving a thread takes its conversation and prompt snapshot with it", async () => {
    const data = join(mkdtempSync(testTmp("shore-thread-archive-")), "data");
    await mkdir(data, { recursive: true });
    await createThread(data, "ada", "side", "2026-10-01T09:00:00.000Z");
    writeConversation(conversationOf(data, "ada", "side"), "");
    writePromptSnapshotFile(join(data, "ada"), "SOUL.md", "soul", "side");

    await archiveThread(data, "ada", "side", { now: () => "2026-10-01T10:00:00.000Z" });

    expect([readConversation(conversationOf(data, "ada", "side")), readPromptSnapshotFile(join(data, "ada"), "SOUL.md", "side")]).toEqual([undefined, undefined]);
  });

  async function scanned(run: (data: string, file: string) => Promise<void>): Promise<void> {
    const data = join(mkdtempSync(testTmp("shore-thread-activity-")), "data");
    await mkdir(join(data, "ada", "threads", "side"), { recursive: true });
    await run(data, join(data, "ada", "threads", "side", "active.jsonl"));
  }

  test("a thread says which models wrote the signed thinking in it, each once, and nothing of thinking without a signature", async () => {
    await scanned(async (data, file) => {
      const thought = (provider_key: string, model: string, signature?: string) => serializeMessages([{
        msg_id: crypto.randomUUID(), role: "assistant", content: "ok", images: [], timestamp: "2026-10-01T10:01:00.000Z", provider_key, model,
        content_blocks: [{ type: "thinking", thinking: "hm", ...(signature === undefined ? {} : { signature }) }, { type: "text", text: "ok" }],
      }]);
      writeConversation(asConversation(file), asked("2026-10-01T10:00:00.000Z") + thought("agy", "gemini"));
      expect(threadActivityNow(data, "ada", "side")).not.toHaveProperty("thinking");
      writeConversation(asConversation(file), thought("anthropic", "opus", "a") + thought("claude_agent", "opus", "b") + thought("anthropic", "opus", "c"));
      expect(threadActivityNow(data, "ada", "side").thinking).toEqual([{ provider: "anthropic", model: "opus" }, { provider: "claude_agent", model: "opus" }]);
      const signed = [{ type: "thinking" as const, thinking: "hm", signature: "a" }];
      const at = "2026-10-01T10:02:00.000Z";
      writeConversation(asConversation(file), [
        line({ role: "user", timestamp: at, provider_key: "anthropic", model: "opus", content_blocks: signed }),
        line({ role: "assistant", timestamp: at, model: "opus", content_blocks: signed }),
        line({ role: "assistant", timestamp: at, provider_key: "anthropic", content_blocks: signed }),
        line({ role: "assistant", timestamp: at, provider_key: "anthropic", model: "opus" }),
      ].join(""));
      expect(threadActivityNow(data, "ada", "side"), "only a reply that says which model wrote it").not.toHaveProperty("thinking");
    });
  });

  test("every kind of write to a thread shows in its counts on the next read", async () => {
    await scanned(async (data, file) => {
      const activity = () => threadActivityNow(data, "ada", "side");
      expect(activity().turns).toBe(0);

      writeConversation(asConversation(file), asked("2026-10-01T10:00:00.000Z") + reply("2026-10-01T10:01:00.000Z"));
      expect(activity()).toMatchObject({ turns: 1, user_turns: 1, last_active: "2026-10-01T10:01:00.000Z", last_user: "2026-10-01T10:00:00.000Z" });

      startConversation(asConversation(file), () => (readConversation(asConversation(file)) ?? ""));
      appendConversationLine(asConversation(file), asked("2026-10-01T11:00:00.000Z"));
      expect(activity()).toMatchObject({ turns: 2, last_active: "2026-10-01T11:00:00.000Z", last_user: "2026-10-01T11:00:00.000Z" });

      markThreadRead(data, "ada", "side", Date.parse("2026-10-01T11:00:00.000Z"));
      appendConversationLine(asConversation(file), reply("2026-10-01T11:01:00.000Z"));
      appendConversationLine(asConversation(file), reply("2026-10-01T11:02:00.000Z"));
      expect(activity()).toMatchObject({ turns: 2, last_active: "2026-10-01T11:02:00.000Z", unread: 2 });

      markThreadRead(data, "ada", "side", Date.parse("2026-10-01T11:01:00.000Z"));
      expect(activity().unread).toBe(1);

      replaceConversationSuffix(asConversation(file), 4, [reply("2026-10-01T11:03:00.000Z", "a different reply that is longer than the last one")]);
      expect(activity()).toMatchObject({ turns: 2, last_active: "2026-10-01T11:03:00.000Z", unread: 1 });

      updateConversationLine(asConversation(file), 0, asked("2026-10-01T09:00:00.000Z", "an edit changes the first line and its length"));
      expect(activity()).toMatchObject({ turns: 2, last_active: "2026-10-01T11:03:00.000Z" });

      writeConversation(asConversation(file), asked("2026-10-02T10:00:00.000Z"));
      expect(activity()).toMatchObject({ turns: 1, last_active: "2026-10-02T10:00:00.000Z", unread: 0 });

      writeConversation(asConversation(file), "");
      expect(activity().turns).toBe(0);
    });
  });

  test("the context tokens the compaction trigger was last given are kept, and read back only as a whole number", async () => {
    await scanned(async (data) => {
      expect(threadContextTokens(data, "ada", "side")).toBeUndefined();
      noteContextTokens(data, "ada", "side", 81234);
      expect(threadContextTokens(data, "ada", "side")).toBe(81234);
      noteContextTokens(data, "ada", "side", 0);
      expect(threadContextTokens(data, "ada", "side")).toBe(0);
      for (const stored of ["lots", "-5", "1.5", "1e400"]) {
        writeDocument(threadDocument(data, "ada", "side", "context_tokens"), stored);
        expect(threadContextTokens(data, "ada", "side"), stored).toBeUndefined();
      }
    });
  });

  test("reading a thread's activity again reads nothing when nothing changed, and only the new lines after an append", async () => {
    await scanned(async (data, file) => {
      writeConversation(asConversation(file), asked("2026-10-01T10:00:00.000Z"));
      startConversation(asConversation(file), () => (readConversation(asConversation(file)) ?? ""));
      expect(threadActivityNow(data, "ada", "side").turns).toBe(1);
      const whole = spyOn(conversations, "readConversation");
      const after = spyOn(conversations, "conversationLinesAfter");
      try {
        const thread = () => whole.mock.calls.filter(([conversation]) => conversation.thread === "side");
        expect(threadActivityNow(data, "ada", "side").turns).toBe(1);
        expect([thread().length, after.mock.calls.length], "nothing changed").toEqual([0, 0]);
        appendConversationLine(asConversation(file), asked("2026-10-01T11:00:00.000Z"));
        expect(threadActivityNow(data, "ada", "side").turns).toBe(2);
        expect(threadActivityNow(data, "ada", "side").turns).toBe(2);
        expect(thread(), "an append doesn't read the thread again").toEqual([]);
        expect(after.mock.calls.length, "the new line is read once").toBe(1);
      } finally {
        whole.mockRestore();
        after.mockRestore();
      }
    });
  });

  test("a rewrite, an edit or a regenerated reply that stores in as many bytes as before still shows on the next read", async () => {
    await scanned(async (data, file) => {
      const activity = () => threadActivityNow(data, "ada", "side");
      const said = (at: string) => reply(at).replace(/"msg_id":"[^"]+"/, '"msg_id":"m1"');
      const times = Array.from({ length: 60 }, (_, minute) => `2026-10-01T11:${String(minute).padStart(2, "0")}:00.000Z`);
      const alike = [...Map.groupBy(times, (at) => pack(said(at)).length).values()].find((group) => group.length > 5);
      const version = (index: number) => required(alike?.[index]);

      writeConversation(asConversation(file), said(version(0)));
      expect(activity().last_active).toBe(version(0));
      forgetThreadState(data, "ada", "side");
      writeConversation(asConversation(file), said(version(1)));
      expect(activity().last_active).toBe(version(1));
      writeConversation(asConversation(file), said(version(2)));
      expect(activity().last_active).toBe(version(2));

      startConversation(asConversation(file), () => (readConversation(asConversation(file)) ?? ""));
      expect(activity().last_active).toBe(version(2));
      updateConversationLine(asConversation(file), 0, said(version(3)));
      expect(activity().last_active).toBe(version(3));
      replaceConversationSuffix(asConversation(file), 0, [said(version(4))]);
      expect(activity().last_active).toBe(version(4));
      appendConversationLine(asConversation(file), said(version(5)));
      expect(activity().last_active).toBe(version(5));

      forgetThreadState(data, "ada", "side");
      expect(activity()).toEqual({ turns: 0, user_turns: 0, unread: 0 });
      withStorage(data, (db) => expect(db.query("SELECT count(*) AS n FROM conversations").get(), "a forgotten thread leaves no revision behind").toEqual({ n: 0 }));
    });
  });

  test("a thread compacted down to nothing keeps the times of its newest archived messages, and a thread that never had any has none", async () => {
    await scanned(async (data, file) => {
      const activity = () => threadActivityNow(data, "ada", "side");
      expect(activity()).toEqual({ turns: 0, user_turns: 0, unread: 0 });
      initializeDatabase(data);
      const before = handlesUnder(data);
      expect(activity()).toEqual({ turns: 0, user_turns: 0, unread: 0 });
      expect(handlesUnder(data), "the archive is closed again").toBe(before);

      const woke = line({ role: "user", origin: "autonomous", timestamp: "2026-10-01T10:02:00.000Z", content_blocks: [{ type: "text", text: "a wake" }] });
      const active = asked("2026-10-01T10:00:00.000Z") + reply("2026-10-01T10:01:00.000Z") + woke + reply("2026-10-01T10:03:00.000Z");
      writeConversation(asConversation(file), active);
      await archiveAndRetain(threadDataDir(data, "ada", "side"), { dbPath: join(data, HISTORY_DB_FILE), archiveKey: archiveKey("ada", "side") }, 0, active);
      expect(readConversation(asConversation(file))).toBe("");
      expect(activity()).toMatchObject({ turns: 0, last_active: "2026-10-01T10:03:00.000Z", last_user: "2026-10-01T10:00:00.000Z" });

      writeConversation(asConversation(file), reply("2026-10-01T11:00:00.000Z"));
      expect(activity()).toMatchObject({ turns: 0, last_active: "2026-10-01T11:00:00.000Z", last_user: "2026-10-01T10:00:00.000Z" });

      writeConversation(asConversation(file), asked("2026-10-01T12:00:00.000Z"));
      expect(activity()).toMatchObject({ turns: 1, last_active: "2026-10-01T12:00:00.000Z", last_user: "2026-10-01T12:00:00.000Z" });
    });
  });

  const at = (minute: number): string => `2026-10-01T10:${String(minute).padStart(2, "0")}:00.000Z`;
  const call =(timestamp: string, id: string, text?: string): string => line({
    role: "assistant", timestamp,
    content_blocks: [...(text === undefined ? [] : [{ type: "text" as const, text }]), { type: "tool_use", id, name: "read", input: {} }],
  });
  const result = (timestamp: string, id: string): string => line({ role: "user", timestamp, content_blocks: [{ type: "tool_result", tool_use_id: id, content: "found" }] });

  test("a reply is one unread message however many tool rounds it speaks across, and unread again when it goes on after being read", async () => {
    await scanned(async (data, file) => {
      const unread = () => threadActivityNow(data, "ada", "side").unread;
      writeConversation(asConversation(file), reply(at(1), "you're back"));
      markThreadRead(data, "ada", "side", Date.parse(at(0)));
      expect(unread(), "the character can speak first").toBe(1);
      writeConversation(asConversation(file), "null\n" + asked(at(0)) + call(at(1), "c1", "let me look") + result(at(2), "c1") + call(at(3), "c2", "one more place") + result(at(4), "c2") + reply(at(5), "found it"));
      markThreadRead(data, "ada", "side", Date.parse(at(0)));
      expect(unread()).toBe(1);
      markThreadRead(data, "ada", "side", Date.parse(at(3)));
      expect(unread()).toBe(1);
      markThreadRead(data, "ada", "side", Date.parse(at(5)));
      expect(unread()).toBe(0);
      markThreadRead(data, "ada", "side", Date.parse(at(3)));
      expect(unread(), "read up to an earlier time doesn't undo a later one").toBe(0);

      startConversation(asConversation(file), () => (readConversation(asConversation(file)) ?? ""));
      appendConversationLine(asConversation(file), reply(at(6), "and another thing"));
      appendConversationLine(asConversation(file), line({ role: "assistant", timestamp: at(7), content: "a line from before content blocks" }));
      appendConversationLine(asConversation(file), reply(at(8), "one more"));
      expect(unread()).toBe(2);
    });
  });

  test("a line that is no message leaves the reply before it unread, and an assistant line holding only what a tool returned is no reply", async () => {
    await scanned(async (data, file) => {
      const unread = () => threadActivityNow(data, "ada", "side").unread;
      markThreadRead(data, "ada", "side", Date.parse(at(0)));
      writeConversation(asConversation(file), asked(at(0)) + reply(at(1), "here") + "7\n\n  \nnot json\n");
      expect(unread()).toBe(1);
      writeConversation(asConversation(file), asked(at(2)) + line({ role: "assistant", timestamp: at(3), content_blocks: [{ type: "tool_result", tool_use_id: "c1", content: "found" }] }));
      expect(unread()).toBe(0);
    });
  });

  test("a read mark that holds no time reads as none, and marking a thread read through the time it is already marked leaves the mark as it was", async () => {
    await scanned(async (data) => {
      const mark = threadDocument(data, "ada", "side", "read.json");
      writeDocument(mark, "null\n");
      expect(threadReadMark(data, "ada", "side")).toBeUndefined();
      const older = '{"through":"2026-10-01T10:00:00Z","by":"an older Shore"}\n';
      writeDocument(mark, older);
      markThreadRead(data, "ada", "side", Date.parse(at(0)));
      expect(readDocument(mark)).toBe(older);
      markThreadRead(data, "ada", "side", Date.parse(at(1)));
      expect(readDocument(mark)).toBe(`{"through":"${at(1)}"}\n`);
    });
  });

  test("a failed reply counts as one unread message where nothing else is unread, until the thread is read up to the user's last message or somebody writes in it", async () => {
    await scanned(async (data, file) => {
      const unread = () => threadActivityNow(data, "ada", "side").unread;
      const mark = threadDocument(data, "ada", "side", "read.json");
      noteReplyFailed(data, "ada", "side", Date.parse(at(1)));
      expect(unread(), "in a thread with nothing in it").toBe(1);
      markThreadRead(data, "ada", "side", 0);
      expect(unread()).toBe(0);

      writeConversation(asConversation(file), asked(at(2)));
      noteReplyFailed(data, "ada", "side", Date.parse(at(3)));
      expect(unread()).toBe(1);
      markThreadRead(data, "ada", "side", Date.parse(at(1)) + 1);
      expect(unread(), "read by a page that didn't have the message yet").toBe(1);
      markThreadRead(data, "ada", "side", Date.parse(at(2)));
      expect([unread(), readDocument(mark)]).toEqual([0, `{"through":"${at(3)}","failed":"${at(3)}"}\n`]);

      noteReplyFailed(data, "ada", "side", Date.parse(at(3)));
      expect(unread(), "a failure is news even at the time the thread was read").toBe(1);
      startConversation(asConversation(file), () => (readConversation(asConversation(file)) ?? ""));
      appendConversationLine(asConversation(file), reply(at(4)));
      expect(unread(), "the reply takes its place").toBe(1);
      appendConversationLine(asConversation(file), asked(at(5)));
      expect(unread()).toBe(0);
    });
  });

  test("a failure is noted just after what is newest in the thread and what was read there, even by a clock that is behind", async () => {
    await scanned(async (data, file) => {
      const noted = (time: string) => {
        noteReplyFailed(data, "ada", "side", Date.parse(time));
        const { through, failed } = JSON.parse(readDocument(threadDocument(data, "ada", "side", "read.json")) ?? "") as { through: string; failed: string };
        return [Date.parse(through), Date.parse(failed)];
      };
      const start = Date.parse(at(1)) - 1;
      expect(noted(at(1))).toEqual([start, Date.parse(at(1))]);
      writeConversation(asConversation(file), asked(at(3)));
      expect(noted(at(2))).toEqual([start, Date.parse(at(3)) + 1]);
      markThreadRead(data, "ada", "side", Date.parse(at(5)));
      expect(noted(at(2))).toEqual([Date.parse(at(5)), Date.parse(at(5)) + 1]);
    });
  });

  test("a thread nobody has read yet is read up to just before its first message, and one that was read stays as it is", async () => {
    await scanned(async (data) => {
      startReadMarkBefore(data, "ada", "side", Date.parse(at(1)));
      startReadMarkBefore(data, "ada", "side", Date.parse(at(2)));
      expect(threadReadMark(data, "ada", "side")).toBe(Date.parse(at(1)) - 1);
    });
  });

  test("the news of a thread is its newest message or failure, unread until the thread is read past it or the user writes, whatever comes after", async () => {
    await scanned(async (data, file) => {
      const news = () => latestNews(data, "ada", "side");
      const unread = (time: number) => unreadSince(data, "ada", "side", time);
      expect([news(), unread(Date.parse(at(1)))]).toEqual([-Infinity, false]);
      writeConversation(asConversation(file), asked(at(1)) + reply(at(2)));
      startConversation(asConversation(file), () => (readConversation(asConversation(file)) ?? ""));
      expect([news(), unread(news())], "nothing is unread in a thread without a read mark").toEqual([Date.parse(at(2)), false]);
      markThreadRead(data, "ada", "side", Date.parse(at(1)));
      const first = news();
      expect(unread(first)).toBe(true);
      markThreadRead(data, "ada", "side", first);
      appendConversationLine(asConversation(file), reply(at(3), "and another thing"));
      expect([unread(first), unread(news())]).toEqual([false, true]);
      const second = news();
      appendConversationLine(asConversation(file), asked(at(4)));
      expect(unread(second)).toBe(false);
      noteReplyFailed(data, "ada", "side", Date.parse(at(5)));
      expect([news(), unread(second), unread(news())]).toEqual([Date.parse(at(5)), false, true]);
      appendConversationLine(asConversation(file), reply(at(6), "   "));
      expect([news(), unread(news())], "a reply without words is no news to notify of").toEqual([Date.parse(at(6)), false]);
    });
  });

  test("the first unread reply starts where its tool rounds start, and a message from the user between a call and a reply starts a new one", async () => {
    await scanned(async (data) => {
      const parsed = (...lines: string[]): Message[] => lines.map((text) => JSON.parse(text) as Message);
      markThreadRead(data, "ada", "side", Date.parse(at(0)));
      const looped = parsed(asked(at(0)), call(at(1), "c1"), result(at(2), "c1"), call(at(3), "c2", "checking"), result(at(4), "c2"), reply(at(5), "done"));
      expect(firstUnreadReply(data, "ada", "side", looped)).toBe(1);
      const interrupted = (said: string) => parsed(asked(at(0)), reply(at(1)), call(at(2), "c1", "let me check"), said, reply(at(4), "all right"));
      expect(firstUnreadReply(data, "ada", "side", interrupted(asked(at(3), "never mind")))).toBe(4);
      expect(firstUnreadReply(data, "ada", "side", interrupted(line({ role: "user", timestamp: at(3), content: "never mind", content_blocks: [] })))).toBe(4);
    });
  });
});

describe("reading a character's thread index", () => {
  test("takes only an index of this version that lists each thread by id, whatever home an older Shore wrote in it, and reads anything else as no index", async () => {
    const data = await freshDataDir();
    const valid = { version: 1, home: "main", threads: [{ id: "main", created_at: NOW }] };
    const read = async (raw: unknown): Promise<ThreadsIndex | undefined> => {
      writeDocument(characterThreadsIndex(data, "ada"), JSON.stringify(raw));
      return await readThreadsIndex(data, "ada");
    };
    expect(await read(valid)).toEqual(valid as ThreadsIndex);
    const refused = [null, 5, { ...valid, version: 2 }, { ...valid, threads: "main" }, { ...valid, threads: [null] }, { ...valid, threads: [5] }, { ...valid, threads: [{ id: 5 }] }, { ...valid, threads: [{ id: "main", created_at: NOW, forked_from: null }] }];
    for (const raw of refused) expect(await read(raw), JSON.stringify(raw)).toBeUndefined();
  });

  test("gives a thread's chosen model, not another thread's", () => {
    const records: ThreadRecord[] = [{ id: "main", created_at: NOW, chat_model: "anthropic:one" }, { id: "side", created_at: NOW, chat_model: "anthropic:two" }];
    expect([threadModelOf(records, "side", []), threadModelOf(records, "gone", [])]).toEqual(["anthropic:two", undefined]);
  });

  test("gives a thread's own model and effort, each only when it has one, and neither for a thread that isn't there", () => {
    const records: ThreadRecord[] = [
      { id: "main", created_at: NOW, chat_model: "anthropic:one" },
      { id: "side", created_at: NOW, reasoning_effort: "high" },
      { id: "both", created_at: NOW, chat_model: "anthropic:two", reasoning_effort: "low" },
      { id: "bare", created_at: NOW },
    ];
    expect(["main", "side", "both", "bare", "gone"].map((id) => threadChoiceOf(records, id, []))).toStrictEqual([
      { model: "anthropic:one" }, { effort: "high" }, { model: "anthropic:two", effort: "low" }, {}, {},
    ]);
  });

  test("gives a thread without a model of its own its project's, and a thread with one or in a project without one keeps to its own or the character's", () => {
    const projects = [{ id: "club", name: "Album club", chat_model: "anthropic:fable" }, { id: "plain", name: "Plain" }];
    const records: ThreadRecord[] = [
      { id: "in-club", created_at: NOW, project: "club", reasoning_effort: "high" },
      { id: "own", created_at: NOW, project: "club", chat_model: "anthropic:one" },
      { id: "in-plain", created_at: NOW, project: "plain" },
      { id: "loose", created_at: NOW },
      { id: "lost", created_at: NOW, project: "gone" },
    ];
    expect(["in-club", "own", "in-plain", "loose", "lost"].map((id) => threadChoiceOf(records, id, projects))).toStrictEqual([
      { model: "anthropic:fable", effort: "high" }, { model: "anthropic:one" }, {}, {}, {},
    ]);
    expect(["in-club", "own", "in-plain"].map((id) => projectModelOf(records.find((record) => record.id === id), projects))).toStrictEqual([
      { project: "Album club", model: "anthropic:fable" }, { project: "Album club", model: "anthropic:fable" }, undefined,
    ]);
    expect(projectModelOf(undefined, projects)).toBeUndefined();
  });

  test("gives a thread without an effort of its own its project's, whichever model the thread runs, and a thread with one keeps it", () => {
    const projects = [{ id: "club", name: "Album club", reasoning_effort: "low" }, { id: "plain", name: "Plain" }];
    const records: ThreadRecord[] = [
      { id: "in-club", created_at: NOW, project: "club" },
      { id: "own-model", created_at: NOW, project: "club", chat_model: "anthropic:one" },
      { id: "own", created_at: NOW, project: "club", reasoning_effort: "high" },
      { id: "in-plain", created_at: NOW, project: "plain" },
      { id: "loose", created_at: NOW },
    ];
    expect(["in-club", "own-model", "own", "in-plain", "loose"].map((id) => threadChoiceOf(records, id, projects))).toStrictEqual([
      { effort: "low" }, { model: "anthropic:one", effort: "low" }, { effort: "high" }, {}, {},
    ]);
  });
});

describe("thread reasoning effort", () => {
  test("is kept until it is cleared and read back with the thread's model, and none for a character with no threads", async () => {
    const data = join(mkdtempSync(testTmp("shore-thread-effort-")), "data");
    await createThread(data, "ada", "side", NOW, { chat_model: "anthropic:one" });
    const set = await setThreadEffort(data, "ada", "side", "high", NOW);
    expect(set.threads.find((thread) => thread.id === "side")).toStrictEqual({ id: "side", created_at: NOW, chat_model: "anthropic:one", reasoning_effort: "high" });
    await setThreadEffort(data, "ada", "main", "low", NOW);
    expect([await threadChatChoice(data, "ada", "side"), await threadChatChoice(data, "ada", "main"), await threadChatModel(data, "ada", "side"), await threadChatModel(data, "ada", "main")]).toStrictEqual([
      { model: "anthropic:one", effort: "high" }, { effort: "low" }, "anthropic:one", undefined,
    ]);
    await setThreadEffort(data, "ada", "side", undefined, NOW);
    expect([await threadChatChoice(data, "ada", "side"), await threadChatChoice(data, "bo", "main"), await threadChatModel(data, "bo", "main")]).toStrictEqual([{ model: "anthropic:one" }, {}, undefined]);
    expect(Object.hasOwn((await readThreadsIndex(data, "ada"))?.threads.find((thread) => thread.id === "side") ?? {}, "reasoning_effort")).toBe(false);
  });
});

describe("a threads file from an older Shore", () => {
  test("loads with the compaction switch its threads had, which is gone once the file is written again", async () => {
    const data = join(mkdtempSync(testTmp("shore-old-compaction-")), "data");
    const now = "2026-11-03T00:00:00.000Z";
    await writeThreadsIndex(data, "ada", { version: 1, threads: [{ id: "main", created_at: now, compaction: true }, { id: "side", created_at: now, compaction: false }] } as unknown as ThreadsIndex);
    expect((await readThreadsIndex(data, "ada"))?.threads).toEqual([{ id: "main", created_at: now }, { id: "side", created_at: now }]);
    await setThreadPinned(data, "ada", "side", true, now);
    expect(JSON.stringify(await readThreadsIndex(data, "ada"))).not.toContain("compaction");
  });

  test("loads a thread's model without a [1m] that changes nothing, and leaves one that asks for more", async () => {
    const data = join(mkdtempSync(testTmp("shore-old-model-")), "data");
    const now = "2026-11-03T00:00:00.000Z";
    await writeThreadsIndex(data, "ada", { version: 1, threads: [
      { id: "main", created_at: now, chat_model: "claude_agent:claude-fable-5-2[1m]" },
      { id: "side", created_at: now, chat_model: "claude_agent:claude-opus-4-6[1m]" },
      { id: "plain", created_at: now },
    ] });
    expect((await readThreadsIndex(data, "ada"))?.threads).toStrictEqual([
      { id: "main", created_at: now, chat_model: "claude_agent:claude-fable-5-2" },
      { id: "side", created_at: now, chat_model: "claude_agent:claude-opus-4-6[1m]" },
      { id: "plain", created_at: now },
    ]);
  });

  test("an own-time thread kept from an older Shore is a thread like any other, and can be archived", async () => {
    const data = join(mkdtempSync(testTmp("shore-old-own-thread-")), "data");
    const now = "2026-11-03T00:00:00.000Z";
    const old = {
      version: 1 as const, home: "main", heartbeat: "own-time",
      threads: [{ id: "main", created_at: now }, { id: "own-time", label: "Own time", created_at: now }],
    };
    await writeThreadsIndex(data, "ada", old);
    mkdirSync(threadDataDir(data, "ada", "own-time"), { recursive: true });

    const without = await archiveThread(data, "ada", "own-time");
    expect(without.threads.map((thread) => [thread.id, thread.archived !== undefined])).toEqual([["main", false], ["own-time", true]]);
  });
});

describe("the thread a character is found in when none is chosen", () => {
  test("is the most recently active, by its messages or when it was made, passing over archived ones, and ones the character kept to itself unless only those are left", async () => {
    const data = join(mkdtempSync(testTmp("shore-latest-thread-")), "data");
    await createThread(data, "ada", "old", "2026-11-01T00:00:00.000Z");
    await createThread(data, "ada", "recent", "2026-11-02T00:00:00.000Z");
    await createThread(data, "ada", "kept", "2026-11-04T00:00:00.000Z");
    await createThread(data, "ada", "gone", "2026-11-05T00:00:00.000Z");
    const index = required(await readThreadsIndex(data, "ada"));
    await writeThreadsIndex(data, "ada", { ...index, threads: index.threads.map((record) => record.id === "kept" ? { ...record, quiet: true } : record) });
    const latest = async () => await latestThreadOf(data, "ada");
    expect(await latest()).toBe("gone");
    await archiveThread(data, "ada", "gone");
    expect(await latest()).toBe("recent");
    writeConversation(conversationOf(data, "ada", "old"), `${JSON.stringify({ msg_id: "m1", role: "user", timestamp: "2026-11-03T00:00:00.000Z", content_blocks: [{ type: "text", text: "hello" }], images: [], alternatives: [] })}\n`);
    expect(await latest(), "a message there counts, not only when it was made").toBe("old");
    for (const id of ["recent", "main"]) await archiveThread(data, "ada", id);
    expect(await latest(), "one thread that isn't kept to itself is enough").toBe("old");
    await archiveThread(data, "ada", "old");
    expect(await latest()).toBe("kept");
  });

  test("is main for a character with no threads yet, the one made first at a tie, and no longer whichever an older Shore called home", async () => {
    const data = join(mkdtempSync(testTmp("shore-latest-thread-")), "data");
    expect([latestThread(data, "ada", undefined), await latestThreadOf(data, "ada")]).toEqual(["main", "main"]);
    const threads: ThreadRecord[] = [
      { id: "first", created_at: "2026-11-02T00:00:00.000Z" },
      { id: "second", created_at: "2026-11-02T00:00:00.000Z" },
      { id: "was-home", created_at: "2026-11-01T00:00:00.000Z" },
    ];
    const old = { version: 1 as const, home: "was-home", threads };
    await writeThreadsIndex(data, "ada", old);
    expect(await latestThreadOf(data, "ada")).toBe("first");
  });
});

describe("archiving a thread", () => {
  const now = "2026-11-03T00:00:00.000Z";

  test("archiving drops what was kept beside the thread, its context count and Agent SDK sessions, and leaves the others alone", async () => {
    const data = join(mkdtempSync(testTmp("shore-thread-archive-")), "data");
    await createThread(data, "ada", "side", now);
    noteContextTokens(data, "ada", "side", 1234);
    const session = (sessionId: string): SessionRecord => ({ version: SESSION_BOOK_VERSION, sessionId, entries: [] });
    writeBook(bookPathIn(data), { [sessionKey("ada", "", "side")]: session("side"), [sessionKey("ada", "", "main")]: session("main") });
    expect((await archiveThread(data, "ada", "side")).threads.map((thread) => [thread.id, thread.archived !== undefined])).toEqual([["main", false], ["side", true]]);
    expect([threadContextTokens(data, "ada", "side"), Object.keys(readBook(bookPathIn(data)))]).toEqual([undefined, [sessionKey("ada", "", "main")]]);
  });

  test("the last thread left can't be archived, whichever it is", async () => {
    const data = join(mkdtempSync(testTmp("shore-thread-archive-last-")), "data");
    await createThread(data, "ada", "side", now);
    await archiveThread(data, "ada", "main");
    expect(await outcomeOf(archiveThread(data, "ada", "side"))).toThrow(`thread "side" is the only thread ada has left, so it can't be archived; start another first`);
    expect((await readThreadsIndex(data, "ada"))?.threads.map((thread) => [thread.id, thread.archived !== undefined])).toEqual([["main", true], ["side", false]]);
  });

  test("unpins it, and it comes back in its project but unpinned", async () => {
    const data = join(mkdtempSync(testTmp("shore-thread-unarchive-")), "data");
    await createThread(data, "ada", "side", now, { project: "stories" });
    await setThreadPinned(data, "ada", "side", true, now);
    const archived = await archiveThread(data, "ada", "side", { now: () => now });
    expect(archived.threads.map((thread) => [thread.id, thread.project, thread.pinned, thread.archived])).toEqual([["main", undefined, undefined, undefined], ["side", "stories", undefined, now]]);
    const back = await unarchiveThread(data, "ada", "side", now);
    expect(back.threads.map((thread) => [thread.id, thread.project, thread.pinned, thread.archived])).toEqual([["main", undefined, undefined, undefined], ["side", "stories", undefined, undefined]]);
  });

  test("a wake that wrote nothing is still marked so while it is archived, and comes back on its own as a thread like any other", async () => {
    const data = join(mkdtempSync(testTmp("shore-thread-archive-quiet-")), "data");
    const quiet = async (index: Promise<ThreadsIndex>) => (await index).threads.map((thread) => [thread.id, thread.quiet, thread.archived !== undefined]);
    await createThread(data, "ada", "sky", now, { wake: { reminder: 1, note: "Look at the sky", at: now } });
    expect(await quiet(archiveThread(data, "ada", "sky"))).toEqual([["main", undefined, false], ["sky", true, true]]);
    expect(await quiet(unarchiveThread(data, "ada", "sky", now))).toEqual([["main", undefined, false], ["sky", undefined, false]]);
    await createThread(data, "ada", "tide", now, { wake: { reminder: 1, note: "Look at the tide", at: now } });
    await archiveThread(data, "ada", "tide", { withProject: true });
    expect((await quiet(unarchiveThread(data, "ada", "tide", now, true))).at(-1), "with its project it comes back as it was").toEqual(["tide", true, false]);
  });

  test("archiving with exclude marks newly archived and prior segments excluded, leaves other threads alone, and keeps them excluded on unarchive", async () => {
    const data = join(mkdtempSync(testTmp("shore-thread-archive-exclude-")), "data");
    const dbPath = join(data, HISTORY_DB_FILE);
    const turn = (id: string, text: string, minute: number) => JSON.stringify({
      msg_id: id, role: "user", content: text, images: [], content_blocks: [{ type: "text", text }], timestamp: `2026-11-03T00:0${String(minute)}:00.000Z`,
    });
    await createThread(data, "ada", "side", now);
    await createThread(data, "ada", "other", now);
    await archiveAndRetain(threadDataDir(data, "ada", "side"), { dbPath, archiveKey: archiveKey("ada", "side") }, 0, `${turn("m1", "earlier", 1)}\n`, () => now);
    await archiveAndRetain(threadDataDir(data, "ada", "other"), { dbPath, archiveKey: archiveKey("ada", "other") }, 0, `${turn("o1", "keep me", 1)}\n`, () => now);
    writeConversation(conversationOf(data, "ada", "side"), `${turn("m2", "later", 2)}\n`);

    const opened = spyOn(HistoryStore, "open");
    const closed = spyOn(HistoryStore.prototype, "close");
    await archiveThread(data, "ada", "side", { now: () => now, exclude: true });
    expect([opened.mock.calls.length > 0, closed.mock.calls.length]).toEqual([true, opened.mock.calls.length]);
    opened.mockRestore();
    closed.mockRestore();

    const segmentsOf = (thread: string) => {
      const store = HistoryStore.open(dbPath);
      try {
        return store.entries(archiveKey("ada", thread)).map((entry) => [entry.idx, entry.excluded === true]);
      } finally {
        store.close();
      }
    };
    expect(segmentsOf("side")).toEqual([[0, true], [1, true]]);
    expect(segmentsOf("other")).toEqual([[0, false]]);

    await unarchiveThread(data, "ada", "side", now);
    expect(segmentsOf("side")).toEqual([[0, true], [1, true]]);
  });

  test("a thread archived with exclude has its segment written as excluded, so it is never open to a search even when excluding the rest fails", async () => {
    const data = join(mkdtempSync(testTmp("shore-thread-archive-excluded-")), "data");
    await createThread(data, "ada", "side", now);
    writeConversation(conversationOf(data, "ada", "side"), `${JSON.stringify({ msg_id: "m1", role: "user", content: "keep out", images: [], content_blocks: [{ type: "text", text: "keep out" }], timestamp: now })}\n`);
    const failing = spyOn(HistoryStore.prototype, "setAllExcluded").mockImplementation(() => { throw new Error("the disk is gone"); });
    try {
      expect(await outcomeOf(archiveThread(data, "ada", "side", { now: () => now, exclude: true }))).toThrow("the disk is gone");
    } finally {
      failing.mockRestore();
    }
    const store = HistoryStore.open(join(data, HISTORY_DB_FILE));
    try {
      expect(store.entries(archiveKey("ada", "side")).map((entry) => entry.excluded)).toEqual([true]);
    } finally {
      store.close();
    }
  });

  test("a thread put back in its context after being archived with its project leaves no history database open", async () => {
    const data = join(mkdtempSync(testTmp("shore-thread-back-handles-")), "data");
    await createThread(data, "ada", "side", now);
    writeConversation(conversationOf(data, "ada", "side"), `${JSON.stringify({ msg_id: "m1", role: "user", content: "hello", images: [], content_blocks: [{ type: "text", text: "hello" }], timestamp: now })}\n`);
    await archiveThread(data, "ada", "side", { now: () => now, withProject: true });
    const before = handlesUnder(data);
    await unarchiveThread(data, "ada", "side", now);
    expect([readConversation(conversationOf(data, "ada", "side"))?.includes("hello"), handlesUnder(data)]).toEqual([true, before]);
  });

  test("archiving an empty thread with exclude excludes its prior segments and leaves a thread with none empty", async () => {
    const fresh = join(mkdtempSync(testTmp("shore-thread-archive-empty-fresh-")), "data");
    await createThread(fresh, "ada", "empty", now);
    await archiveThread(fresh, "ada", "empty", { now: () => now, exclude: true });
    const freshStore = HistoryStore.open(join(fresh, HISTORY_DB_FILE));
    try {
      expect(freshStore.entries(archiveKey("ada", "empty"))).toEqual([]);
    } finally {
      freshStore.close();
    }

    const withPrior = join(mkdtempSync(testTmp("shore-thread-archive-empty-prior-")), "data");
    const dbPath = join(withPrior, HISTORY_DB_FILE);
    await createThread(withPrior, "ada", "side", now);
    const line = JSON.stringify({ msg_id: "m1", role: "user", content: "old", images: [], content_blocks: [{ type: "text", text: "old" }], timestamp: now });
    await archiveAndRetain(threadDataDir(withPrior, "ada", "side"), { dbPath, archiveKey: archiveKey("ada", "side") }, 0, `${line}\n`, () => now);
    await archiveThread(withPrior, "ada", "side", { now: () => now, exclude: true });
    const store = HistoryStore.open(dbPath);
    try {
      expect(store.entries(archiveKey("ada", "side")).map((entry) => [entry.idx, entry.excluded === true])).toEqual([[0, true]]);
    } finally {
      store.close();
    }
  });
});
