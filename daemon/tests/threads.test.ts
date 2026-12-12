import { describe, expect, spyOn, test } from "bun:test";
import { deleteTag, renameTag } from "../src/engine/thread_tags.ts";
import { MAX_THREAD_ID_LENGTH, noteContextTokens, setThreadFavorite, setThreadOnHold, setThreadTags, threadContextTokens, threadTags, unarchiveThread, archiveThread, assertThreadId, isValidThreadId, createThread, ensureThreads, feedRenamed, scheduleFilesFollowed, feedIdFor, feedOf, ensureFeedThread, wakesThread, firstUnreadReply, markThreadRead, readThreadsIndex, setHomeThread, setThreadCompaction, setThreadEffort, threadActivityNow, threadChatChoice, threadChatModel, threadChoiceOf, threadModelOf, threadPins, threadReadMark, writeThreadsIndex, type ThreadRecord, type ThreadsIndex } from "../src/engine/threads.ts";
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
import { MessageStore } from "../src/engine/message_store.ts";
import { refreshConversation, withConversation } from "../src/engine/lifecycle.ts";
import type { ConversationEngine } from "../src/engine/conversation.ts";
import { type ContentBlock, type Message } from "../src/engine/types.ts";
import { testTmp } from "./support/tmp.ts";
import { handlesUnder } from "./support/handles.ts";
import { outcomeOf, rejectionOf } from "./support/outcome.ts";
import { appendConversationLine, conversationOf, forgetThreadState, readConversation, replaceConversationSuffix, startConversation, updateConversationLine, writeConversation } from "../src/storage/conversations.ts";
import { asConversation } from "./support/storage.ts";
import * as conversations from "../src/storage/conversations.ts";
import { readPromptSnapshotFile, writePromptSnapshotFile } from "./support/storage.ts";
import { oldWakesThread } from "./support/wakes_thread.ts";

describe("pinned file paths", () => {
  test("lose empty and dot parts, and one that names nothing is refused", () => {
    expect(threadPins(["stories//lighthouse.md", "stories/./notes.md", "/workspace/./plan.md"])).toEqual(["stories/lighthouse.md", "stories/notes.md", "plan.md"]);
    expect(() => threadPins(["."])).toThrow("a prompt file's path is empty");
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
    expect(plain.threads.find((thread) => thread.id === "side")).toStrictEqual({ id: "side", created_at: NOW, compaction: false });
    const chosen = await createThread(data, "ada", "other", NOW, { chat_model: "anthropic:claude-one" });
    expect(chosen.threads.find((thread) => thread.id === "other")).toStrictEqual({ id: "other", created_at: NOW, compaction: false, chat_model: "anthropic:claude-one" });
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

  test("is closed when its thread is archived, its seal opens or its character is removed, and the next engine takes over its handle on shore.db", async () => {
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

    await registry.sealThread("aria", { id: "letter", label: "A letter", unsealAt: Date.now() + 60_000 });
    const sealed = await registry.sealedEngine("aria", "letter");
    if (sealed === undefined) throw new Error("the sealed thread has no engine");
    const withTwo = open();
    expect((await registry.openDueSeals("aria", Date.now() + 120_000)).map((thread) => thread.id)).toEqual(["letter"]);
    await whenIdle(sealed);
    expect(await registry.getOrCreate("aria", "letter")).not.toBe(sealed);
    expect([closed(sealed), open()]).toEqual([true, withTwo]);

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
    expect(await outcomeOf(createThread(root, "ada", "../escape", NOW))).toThrow("invalid thread id");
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

  test("every kind of write to a thread shows in its counts on the next read", async () => {
    await scanned(async (data, file) => {
      const activity = () => threadActivityNow(data, "ada", "side");
      expect(activity().turns).toBe(0);

      writeConversation(asConversation(file), asked("2026-10-01T10:00:00.000Z") + reply("2026-10-01T10:01:00.000Z"));
      expect(activity()).toMatchObject({ turns: 1, last_active: "2026-10-01T10:01:00.000Z", last_user: "2026-10-01T10:00:00.000Z" });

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
      const said = (minute: string) => reply(`2026-10-01T11:${minute}:00.000Z`).replace(/"msg_id":"[^"]+"/, '"msg_id":"m1"');
      expect(new Set(["01", "04", "05", "07", "08"].map((minute) => pack(said(minute)).length)).size, "every version packs to the same size").toBe(1);

      writeConversation(asConversation(file), said("01"));
      expect(activity().last_active).toBe("2026-10-01T11:01:00.000Z");
      forgetThreadState(data, "ada", "side");
      writeConversation(asConversation(file), said("04"));
      expect(activity().last_active).toBe("2026-10-01T11:04:00.000Z");
      writeConversation(asConversation(file), said("05"));
      expect(activity().last_active).toBe("2026-10-01T11:05:00.000Z");

      startConversation(asConversation(file), () => (readConversation(asConversation(file)) ?? ""));
      expect(activity().last_active).toBe("2026-10-01T11:05:00.000Z");
      updateConversationLine(asConversation(file), 0, said("07"));
      expect(activity().last_active).toBe("2026-10-01T11:07:00.000Z");
      replaceConversationSuffix(asConversation(file), 0, [said("08")]);
      expect(activity().last_active).toBe("2026-10-01T11:08:00.000Z");
      appendConversationLine(asConversation(file), said("09"));
      expect(activity().last_active).toBe("2026-10-01T11:09:00.000Z");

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
  test("takes only an index of this version that names its home and lists each thread by id, and reads anything else as no index", async () => {
    const data = await freshDataDir();
    const valid = { version: 1, home: "main", threads: [{ id: "main", created_at: NOW, compaction: true }] };
    const read = async (raw: unknown): Promise<ThreadsIndex | undefined> => {
      writeDocument(characterThreadsIndex(data, "ada"), JSON.stringify(raw));
      return await readThreadsIndex(data, "ada");
    };
    expect(await read(valid)).toEqual(valid as ThreadsIndex);
    const refused = [null, 5, { ...valid, version: 2 }, { ...valid, home: 5 }, { ...valid, threads: "main" }, { ...valid, threads: [null] }, { ...valid, threads: [5] }, { ...valid, threads: [{ id: 5 }] }, { ...valid, threads: [{ id: "main", created_at: NOW, forked_from: null }] }];
    for (const raw of refused) expect(await read(raw), JSON.stringify(raw)).toBeUndefined();
  });

  test("gives a thread's chosen model, not another thread's", () => {
    const records: ThreadRecord[] = [{ id: "main", created_at: NOW, compaction: true, chat_model: "anthropic:one" }, { id: "side", created_at: NOW, compaction: false, chat_model: "anthropic:two" }];
    expect([threadModelOf(records, "side"), threadModelOf(records, "gone")]).toEqual(["anthropic:two", undefined]);
  });

  test("gives a thread's own model and effort, each only when it has one, and neither for a thread that isn't there", () => {
    const records: ThreadRecord[] = [
      { id: "main", created_at: NOW, compaction: true, chat_model: "anthropic:one" },
      { id: "side", created_at: NOW, compaction: false, reasoning_effort: "high" },
      { id: "both", created_at: NOW, compaction: false, chat_model: "anthropic:two", reasoning_effort: "low" },
      { id: "bare", created_at: NOW, compaction: false },
    ];
    expect(["main", "side", "both", "bare", "gone"].map((id) => threadChoiceOf(records, id))).toStrictEqual([
      { model: "anthropic:one" }, { effort: "high" }, { model: "anthropic:two", effort: "low" }, {}, {},
    ]);
  });
});

describe("thread reasoning effort", () => {
  test("is kept until it is cleared and read back with the thread's model, the home thread's when no thread is named, and none for a character with no threads", async () => {
    const data = join(mkdtempSync(testTmp("shore-thread-effort-")), "data");
    await createThread(data, "ada", "side", NOW, { chat_model: "anthropic:one" });
    const set = await setThreadEffort(data, "ada", "side", "high", NOW);
    expect(set.threads.find((thread) => thread.id === "side")).toStrictEqual({ id: "side", created_at: NOW, compaction: false, chat_model: "anthropic:one", reasoning_effort: "high" });
    await setThreadEffort(data, "ada", "main", "low", NOW);
    expect([await threadChatChoice(data, "ada", "side"), await threadChatChoice(data, "ada"), await threadChatModel(data, "ada", "side"), await threadChatModel(data, "ada")]).toStrictEqual([
      { model: "anthropic:one", effort: "high" }, { effort: "low" }, "anthropic:one", undefined,
    ]);
    await setThreadEffort(data, "ada", "side", undefined, NOW);
    expect([await threadChatChoice(data, "ada", "side"), await threadChatChoice(data, "bo"), await threadChatModel(data, "bo")]).toStrictEqual([{ model: "anthropic:one" }, {}, undefined]);
    expect(Object.hasOwn((await readThreadsIndex(data, "ada"))?.threads.find((thread) => thread.id === "side") ?? {}, "reasoning_effort")).toBe(false);
  });
});

describe("thread compaction setting", () => {
  test("a thread's choice can change after it was made", async () => {
    const data = join(mkdtempSync(testTmp("shore-thread-compaction-")), "data");
    const now = "2026-11-03T00:00:00.000Z";
    await createThread(data, "ada", "side", now);
    const compacts = async (id: string): Promise<boolean | undefined> => (await readThreadsIndex(data, "ada"))?.threads.find((thread) => thread.id === id)?.compaction;
    expect(await compacts("side")).toBe(false);
    await setThreadCompaction(data, "ada", "side", true, now);
    expect(await compacts("side")).toBe(true);
    await setThreadCompaction(data, "ada", "side", false, now);
    expect(await compacts("side")).toBe(false);
  });

  test("an own-time thread kept from an older Shore is a thread like any other: it can compact, be made home, be tagged and be deleted", async () => {
    const data = join(mkdtempSync(testTmp("shore-old-own-thread-")), "data");
    const now = "2026-11-03T00:00:00.000Z";
    const old = {
      version: 1 as const, home: "main", heartbeat: "own-time",
      threads: [{ id: "main", created_at: now, compaction: true }, { id: "own-time", label: "Own time", created_at: now, compaction: false }],
    };
    await writeThreadsIndex(data, "ada", old);
    mkdirSync(threadDataDir(data, "ada", "own-time"), { recursive: true });

    const compacting = await setThreadCompaction(data, "ada", "own-time", true, now);
    expect(compacting.threads.find((thread) => thread.id === "own-time")).toEqual({ id: "own-time", label: "Own time", created_at: now, compaction: true });
    const tagged = await setThreadTags(data, "ada", "own-time", ["Kept"], now);
    expect(tagged.threads.find((thread) => thread.id === "own-time")?.tags).toEqual(["Kept"]);

    expect((await setHomeThread(data, "ada", "own-time", now)).home).toBe("own-time");
    await setHomeThread(data, "ada", "main", now);
    const without = await archiveThread(data, "ada", "own-time");
    expect(without.threads.map((thread) => [thread.id, thread.archived !== undefined])).toEqual([["main", false], ["own-time", true]]);
  });
});

describe("thread tags and favorites", () => {
  const now = "2026-11-03T00:00:00.000Z";

  function indexOf(...records: Partial<ThreadRecord>[]): ThreadsIndex {
    return { version: 1, home: "main", threads: [{ id: "main", created_at: now, compaction: false }, ...records.map((record, at) => ({ id: `t${String(at)}`, created_at: now, compaction: false, ...record }))] };
  }
  const tagsIn = (index: ThreadsIndex) => index.threads.map((thread) => [thread.id, thread.tags ?? null]);

  test("tags are trimmed, kept once whatever their case, take the spelling another thread already has, and are refused when blank, too long, with a control character, named like a filter, or too many", () => {
    const index = indexOf({ tags: ["Stories"] });
    expect(threadTags(index, ["  stories ", "notes", "NOTES", "two words"])).toEqual(["Stories", "notes", "two words"]);
    expect(threadTags(index, [])).toEqual([]);
    expect(() => threadTags(index, [" "])).toThrow("a tag needs a name");
    expect(threadTags(index, ["x".repeat(64)])).toHaveLength(1);
    expect(() => threadTags(index, ["x".repeat(65)])).toThrow("a tag can be at most 64 characters");
    expect(() => threadTags(index, ["a\tb"])).toThrow("a tag can't contain control characters");
    for (const reserved of ["All", "on hold", " ON HOLD "]) expect(() => threadTags(index, [reserved]), reserved).toThrow("because the thread list uses that name itself");
    expect(threadTags(index, ["a", "b", "c", "d", "e", "f", "g", "h", "A"])).toHaveLength(8);
    expect(() => threadTags(index, ["a", "b", "c", "d", "e", "f", "g", "h", "i"])).toThrow("a thread can have at most 8 tags");
  });

  test("setting a thread's tags replaces them, an empty list takes them off, and the thread must exist, archived or not", async () => {
    const data = join(mkdtempSync(testTmp("shore-thread-tags-")), "data");
    await createThread(data, "ada", "side", now, { tags: ["Work", "work", "Fiction"] });
    await createThread(data, "ada", "other", now, { tags: ["fiction"] });
    const created = await readThreadsIndex(data, "ada");
    expect(created === undefined ? [] : tagsIn(created)).toEqual([["main", null], ["side", ["Work", "Fiction"]], ["other", ["Fiction"]]]);
    expect(tagsIn(await setThreadTags(data, "ada", "side", ["notes"], now))[1]).toEqual(["side", ["notes"]]);
    const cleared = await setThreadTags(data, "ada", "side", [], now);
    expect(Object.keys(cleared.threads[1] ?? {})).not.toContain("tags");
    expect(await outcomeOf(setThreadTags(data, "ada", "nowhere", ["x"], now))).toThrow('no thread "nowhere" for ada');
    await archiveThread(data, "ada", "other", { now: () => now });
    expect(tagsIn(await setThreadTags(data, "ada", "other", ["kept"], now))[2], "an archived thread keeps its tags and can have them changed").toEqual(["other", ["kept"]]);
    expect(await outcomeOf(createThread(data, "ada", "third", now, { tags: ["on hold"] }))).toThrow("because the thread list uses that name itself");
    expect((await readThreadsIndex(data, "ada"))?.threads.map((thread) => thread.id), "a refused thread is not made").toEqual(["main", "side", "other"]);
  });

  test("a favorite keeps when it was first made one, comes off when asked, and an archived thread can't be one but loses it when archived", async () => {
    const data = join(mkdtempSync(testTmp("shore-thread-favorite-")), "data");
    await createThread(data, "ada", "side", now);
    const favorite = (index: ThreadsIndex) => index.threads.find((thread) => thread.id === "side")?.favorite;
    expect(favorite(await setThreadFavorite(data, "ada", "side", true, now))).toBe(now);
    expect(favorite(await setThreadFavorite(data, "ada", "side", true, "2026-11-04T00:00:00.000Z")), "asking again keeps its place").toBe(now);
    expect(Object.keys((await setThreadFavorite(data, "ada", "side", false, now)).threads[1] ?? {})).not.toContain("favorite");
    await setThreadFavorite(data, "ada", "side", true, now);
    await setThreadOnHold(data, "ada", "side", true, now);
    const archived = await archiveThread(data, "ada", "side", { now: () => now });
    expect([favorite(archived), archived.threads[1]?.on_hold]).toEqual([undefined, undefined]);
    expect(await outcomeOf(setThreadFavorite(data, "ada", "side", true, now))).toThrow('thread "side" for ada is archived, so it can\'t be a favorite; unarchive it first');
    expect(favorite(await setThreadFavorite(data, "ada", "side", false, now)), "taking it off an archived thread is no trouble").toBeUndefined();
    expect(await outcomeOf(setThreadFavorite(data, "ada", "nowhere", true, now))).toThrow('no thread "nowhere" for ada');
  });

  test("renaming a tag renames it on every thread whatever its case, and another tag's name merges the two", () => {
    const index = indexOf({ tags: ["Work", "Fiction"] }, { tags: ["work"] }, { tags: ["fiction"] }, {});
    expect(tagsIn(renameTag(index, "ada", " WORK ", "Jobs"))).toEqual([["main", null], ["t0", ["Jobs", "Fiction"]], ["t1", ["Jobs"]], ["t2", ["fiction"]], ["t3", null]]);
    expect(tagsIn(renameTag(index, "ada", "work", "fiction")).slice(1, 3), "merged into the spelling it already has").toEqual([["t0", ["Fiction"]], ["t1", ["Fiction"]]]);
    expect(tagsIn(renameTag(index, "ada", "fiction", "FICTION")).slice(1, 4), "a new case of its own name is a new spelling").toEqual([["t0", ["Work", "FICTION"]], ["t1", ["work"]], ["t2", ["FICTION"]]]);
    expect(renameTag(index, "ada", "work", "jobs").threads[4], "a thread without it is the same thread").toBe(index.threads[4]);
    expect(() => renameTag(index, "ada", "nowhere", "x")).toThrow('none of ada\'s threads has the tag "nowhere"');
    expect(() => renameTag(index, "ada", "work", "On hold")).toThrow("because the thread list uses that name itself");
  });

  test("deleting a tag takes it off every thread, leaving a thread with no tags none", () => {
    const index = indexOf({ tags: ["Work", "Fiction"] }, { tags: ["work"] });
    const deleted = deleteTag(index, "ada", "WORK");
    expect(tagsIn(deleted)).toEqual([["main", null], ["t0", ["Fiction"]], ["t1", null]]);
    expect(Object.keys(deleted.threads[2] ?? {})).not.toContain("tags");
    expect(() => deleteTag(index, "ada", "nowhere")).toThrow('none of ada\'s threads has the tag "nowhere"');
  });

  test("an index from an older Shore turns each folder into a tag on its threads and forgets the hand order, skipping a folder whose name can't be a tag", async () => {
    const data = join(mkdtempSync(testTmp("shore-thread-folders-")), "data");
    const old = {
      version: 1, home: "main", order: ["b", "a"],
      folders: [{ name: "Stories", threads: ["a", "b"], by_activity: true }, { name: "Kept", threads: ["a", 3] }, { name: "On hold", threads: ["b"] }, { name: 7, threads: ["b"] }, { name: "Odd" }, "junk", null],
      threads: [{ id: "main", created_at: now, compaction: true }, { id: "a", created_at: now, compaction: false }, { id: "b", created_at: now, compaction: false }],
    };
    writeDocument(characterThreadsIndex(data, "ada"), JSON.stringify(old));
    const index = await readThreadsIndex(data, "ada");
    expect(index === undefined ? [] : tagsIn(index)).toEqual([["main", null], ["a", ["Stories", "Kept"]], ["b", ["Stories"]]]);
    expect(Object.keys(index ?? {}).sort()).toEqual(["home", "threads", "version"]);
  });

  test("archiving drops what was kept beside the thread, its context count and Agent SDK sessions, and the home thread can't be archived", async () => {
    const data = join(mkdtempSync(testTmp("shore-thread-archive-")), "data");
    await createThread(data, "ada", "side", now);
    noteContextTokens(data, "ada", "side", 1234);
    const session = (sessionId: string): SessionRecord => ({ version: SESSION_BOOK_VERSION, sessionId, entries: [] });
    writeBook(bookPathIn(data), { [sessionKey("ada", "", "side")]: session("side"), [sessionKey("ada", "", "main")]: session("main") });
    await archiveThread(data, "ada", "side");
    expect([threadContextTokens(data, "ada", "side"), Object.keys(readBook(bookPathIn(data)))]).toEqual([undefined, [sessionKey("ada", "", "main")]]);
    expect(await outcomeOf(archiveThread(data, "ada", "main"))).toThrow('thread "main" is the home thread for ada — point home at another thread first');
  });

  test("a thread unarchived gets its tags back with it", async () => {
    const data = join(mkdtempSync(testTmp("shore-thread-unarchive-tags-")), "data");
    await createThread(data, "ada", "side", now, { tags: ["Stories"] });
    await archiveThread(data, "ada", "side", { now: () => now });
    const back = await unarchiveThread(data, "ada", "side", now);
    expect(back.threads.map((thread) => [thread.id, thread.tags, thread.archived])).toEqual([["main", undefined, undefined], ["side", ["Stories"], undefined]]);
  });
});

describe("the wakes thread", () => {
  const index = (wakes: string | undefined, ids: readonly string[], home = "main"): ThreadsIndex => ({
    version: 1, home, ...(wakes === undefined ? {} : { wakes }), threads: ids.map((id) => ({ id, created_at: "2026-11-15T00:00:00.000Z", compaction: false })),
  });

  test("is the thread the index names for it, while that thread is there and isn't home", () => {
    expect(wakesThread(undefined)).toBeUndefined();
    expect(wakesThread(index(undefined, ["main", "wakes"]))).toBeUndefined();
    expect(wakesThread(index("wakes", ["main", "wakes"]))).toBe("wakes");
    expect(wakesThread(index("wakes", ["main"]))).toBeUndefined();
    expect(wakesThread(index("wakes", ["main", "wakes"], "wakes"))).toBeUndefined();
  });

  test("one an older Shore made stays the wakes thread when another thread is archived, and not once it is archived itself", async () => {
    const data = mkdtempSync(testTmp("shore-wakes-thread-"));
    const now = "2026-11-15T00:00:00.000Z";
    await createThread(data, "ada", "wakes", now);
    await oldWakesThread(data, "ada", now, "wakes-2");
    await archiveThread(data, "ada", "wakes");
    expect(wakesThread(await readThreadsIndex(data, "ada"))).toBe("wakes-2");
    await archiveThread(data, "ada", "wakes-2");
    expect((await readThreadsIndex(data, "ada"))?.wakes).toBeUndefined();
    expect(wakesThread(await readThreadsIndex(data, "ada"))).toBeUndefined();
  });

  test("can't be made home, nor set to compact", async () => {
    const data = mkdtempSync(testTmp("shore-wakes-thread-"));
    const now = "2026-11-15T00:00:00.000Z";
    await oldWakesThread(data, "ada", now);
    expect(await outcomeOf(setHomeThread(data, "ada", "wakes", now))).toThrow('thread "wakes" is where Shore keeps ada\'s working from wakes, so it can\'t be home');
    expect(await outcomeOf(setThreadCompaction(data, "ada", "wakes", true, now))).toThrow('thread "wakes" is where Shore keeps ada\'s working from wakes, and it is never compacted');
    await setThreadCompaction(data, "ada", "wakes", false, now);
    await createThread(data, "ada", "side", now);
    await setThreadCompaction(data, "ada", "side", true, now);
    await setHomeThread(data, "ada", "side", now);
    expect((await readThreadsIndex(data, "ada"))?.threads.map((thread) => [thread.id, thread.compaction])).toEqual([["main", true], ["wakes", false], ["side", true]]);
  });
});

test("a schedule renamed with nothing else changed takes its scheduled conversation along, unless the new name has one already, and a label the user chose stays", () => {
  const now = "2026-10-30T12:00:00.000Z";
  const feed = (id: string, schedule: string, label: string | undefined = schedule): ThreadRecord => ({ id, created_at: now, compaction: false, feed: true, schedule, ...(label === undefined ? {} : { label }) });
  const index = (threads: ThreadRecord[]): ThreadsIndex => ({ version: 1, home: "main", threads: [{ id: "main", created_at: now, compaction: true }, ...threads] });
  expect(feedRenamed(index([feed("lamp", "lamp")]), "lamp", "Lantern").threads.at(-1)).toEqual(feed("lamp", "lantern", "Lantern"));
  expect(feedRenamed(index([feed("lamp", "lamp", "Night light")]), "LAMP", "lantern").threads.at(-1)).toEqual(feed("lamp", "lantern", "Night light"));
  expect(feedRenamed(index([feed("lamp", "lamp", undefined)]), "lamp", "lantern").threads.at(-1)).toEqual(feed("lamp", "lantern", "lantern"));
  const taken = index([feed("lamp", "lamp"), feed("lantern", "lantern")]);
  expect(feedRenamed(taken, "lamp", "lantern")).toBe(taken);
  const same = index([feed("lamp", "lamp")]);
  expect(feedRenamed(same, "lamp", "Lamp")).toBe(same);
  expect(feedRenamed(index([feed("tide", "tide")]), "lamp", "lantern").threads.at(-1)).toEqual(feed("tide", "tide"));
});

test("a thread answering a schedule takes its files where they are now, once each, and a schedule with no conversation yet changes no thread", () => {
  const now = "2026-10-30T12:00:00.000Z";
  const thread = (id: string, pins: string[], from?: string): ThreadRecord => ({ id, created_at: now, compaction: true, pins, ...(from === undefined ? {} : { from_schedule: from }) });
  const feed: ThreadRecord = { id: "lamp-run", created_at: now, compaction: false, feed: true, schedule: "lamp", label: "lamp" };
  const index = (threads: ThreadRecord[]): ThreadsIndex => ({ version: 1, home: "main", threads: [{ id: "main", created_at: now, compaction: true }, ...threads] });
  const moved = scheduleFilesFollowed(index([feed, thread("oil", ["shed/wick.md", "lamp.md", "wick.md"], "lamp-run")]), "Lamp", ["lamp.md", "wick.md"], ["shed/lamp.md", "shed/wick.md"]);
  expect(moved.threads.at(-1)?.pins).toEqual(["shed/wick.md", "shed/lamp.md"]);
  const unwoken = index([thread("oil", ["lamp.md"])]);
  expect(scheduleFilesFollowed(unwoken, "lamp", ["lamp.md"], ["shed/lamp.md"])).toBe(unwoken);
  const first = scheduleFilesFollowed(index([feed, thread("wick", ["lamp.md", "notes.md"], "lamp-run"), thread("own", ["notes.md"], "lamp-run")]), "lamp", ["lamp.md"], ["shed/lamp.md"]);
  expect(first.threads.slice(-2).map((record) => record.pins)).toEqual([["shed/lamp.md", "notes.md"], ["notes.md"]]);
});

test("a schedule's conversation is named for it, made safe and short, numbered past a name already taken, and the one-offs' only while their thread is there", () => {
  const now = "2026-10-30T12:00:00.000Z";
  const record = (id: string): ThreadRecord => ({ id, created_at: now, compaction: true });
  const index = (threads: ThreadRecord[], asked?: string): ThreadsIndex => ({ version: 1, home: "main", threads: [record("main"), ...threads], ...(asked === undefined ? {} : { asked }) });
  expect([feedIdFor(undefined, "Lamp Post!"), feedIdFor(undefined, undefined), feedIdFor(undefined, "!!!"), feedIdFor(index([record("lamp"), record("lamp-2")]), "lamp")]).toEqual(["lamp-post", "one-offs", "scheduled", "lamp-3"]);
  const long = feedIdFor(undefined, "x".repeat(100));
  expect([long.length, isValidThreadId(`${long}-99`)]).toEqual([MAX_THREAD_ID_LENGTH - 4, true]);
  expect([feedOf(undefined, "lamp"), feedOf(undefined, undefined), feedOf(index([], "one-offs"), undefined), feedOf(index([record("one-offs")], "one-offs"), undefined)]).toEqual([undefined, undefined, undefined, "one-offs"]);
});

test("a schedule's conversation is made with its folder, even over one an earlier thread left, and starts with nothing read", async () => {
  const data = join(mkdtempSync(testTmp("shore-feed-thread-")), "data");
  const now = "2026-10-30T12:00:00.000Z";
  mkdirSync(threadDataDir(data, "ada", "lamp"), { recursive: true });
  const made = await ensureFeedThread(data, "ada", "lamp", now);
  const asked = await ensureFeedThread(data, "ada", undefined, now);
  expect([made.thread, made.changed, asked.thread, existsSync(threadDataDir(data, "ada", "one-offs")), threadReadMark(data, "ada", "lamp")]).toEqual(["lamp", true, "one-offs", true, Date.parse(now) - 1]);
  expect((await ensureFeedThread(data, "ada", "Lamp", now)).changed).toBe(false);
});
