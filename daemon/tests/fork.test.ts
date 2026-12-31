import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { CharacterRegistry } from "../src/characters.ts";
import { MAIN_THREAD, archiveKey, characterDataDir } from "../src/config/dirs.ts";
import { loadConfig } from "../src/config/loader.ts";
import { FORK_MARKER_FILE, forkThread, recoverForks } from "../src/engine/fork.ts";
import { HISTORY_DB_FILE, HistoryStore } from "../src/engine/history_store.ts";
import { MessageStore } from "../src/engine/message_store.ts";
import { NO_PRIOR_CONTEXT } from "../src/engine/segments.ts";
import { archiveThread, createThread, ensureThreads, readThreadsIndex, writeThreadsIndex } from "../src/engine/threads.ts";
import type { Message } from "../src/engine/types.ts";
import { priorContext } from "../src/memory/compaction/archive.ts";
import { loadActivePromptFile } from "../src/memory/deferred_edits.ts";
import { writePromptSnapshotFile } from "./support/storage.ts";
import { handlesUnder } from "./support/handles.ts";
import { outcomeOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";
import { conversationOf, readConversation } from "../src/storage/conversations.ts";

const NOW = "2026-09-05T12:00:00.000Z";
let counter = 0;

function message(id: string, role: Message["role"], text: string): Message {
  return { msg_id: id, role, content: text, images: [], content_blocks: [{ type: "text", text }], timestamp: NOW };
}

async function emptyDataDir(): Promise<string> {
  counter += 1;
  const root = testTmp(`fork-test-${String(counter)}`);
  await rm(root, { recursive: true, force: true });
  await mkdir(root, { recursive: true });
  return root;
}

async function character(threads?: Record<string, readonly string[]>): Promise<string> {
  const root = await emptyDataDir();
  await ensureThreads(root, "ada", NOW);
  for (const [thread, texts] of Object.entries(threads ?? { main: ["first"] })) {
    if (thread !== MAIN_THREAD) await createThread(root, "ada", thread, NOW);
    const store = await MessageStore.load(conversationOf(root, "ada", thread));
    for (const [i, text] of texts.entries()) await store.append(message(`${thread}-${String(i)}`, i % 2 === 0 ? "user" : "assistant", text));
  }
  return root;
}

const threadIds = async (root: string): Promise<string[] | undefined> => (await readThreadsIndex(root, "ada"))?.threads.map((t) => t.id);

function forksOf(root: string): string[] {
  const history = HistoryStore.open(join(root, HISTORY_DB_FILE));
  try {
    return history.threadForks("ada").map((fork) => fork.child);
  } finally {
    history.close();
  }
}

function snapshot(root: string, soul: string): void {
  writePromptSnapshotFile(characterDataDir(root, "ada"), "SOUL.md", soul);
}

describe("forking a thread", () => {
  test("--turns must be a positive whole number of turns", async () => {
    const root = await character({ main: ["q1", "a1", "q2", "a2"] });
    for (const turns of [0, -1, 1.5, Number.NaN]) {
      expect(await outcomeOf(forkThread(root, "ada", "main", "spin", { now: () => NOW, turns }))).toThrow("--turns must be a positive whole number of turns");
    }
    const one = await forkThread(root, "ada", "main", "spin", { now: () => NOW, turns: 1 });
    expect(one.fork.turn_count).toBe(1);
    expect([Object.hasOwn(one.child, "chat_model"), Object.hasOwn(one.child, "reasoning_effort")]).toEqual([false, false]);
  });

  test("a fork needs the character's threads and its source, and a name no thread has", async () => {
    expect(await outcomeOf(forkThread(await emptyDataDir(), "ada", "main", "spin", { now: () => NOW }))).toThrow("no threads for ada");
    const root = await character();
    expect(await outcomeOf(forkThread(root, "ada", "gone", "spin", { now: () => NOW }))).toThrow('no thread "gone" for ada');
    expect(await outcomeOf(forkThread(root, "ada", "main", "main", { now: () => NOW }))).toThrow('thread "main" already exists for ada');
    expect(await threadIds(root)).toEqual(["main"]);
  });

  test("an empty folder in the child's place is used, but one holding anything is refused and kept", async () => {
    const root = await character();
    await mkdir(join(root, "ada", "threads", "spin"), { recursive: true });
    await forkThread(root, "ada", "main", "spin", { now: () => NOW });
    const busy = join(root, "ada", "threads", "busy");
    await mkdir(busy, { recursive: true });
    await writeFile(join(busy, "notes.txt"), "mine");
    expect(await outcomeOf(forkThread(root, "ada", "main", "busy", { now: () => NOW }))).toThrow(/already holds data/);
    expect(await readFile(join(busy, "notes.txt"), "utf8")).toBe("mine");
    expect(await threadIds(root)).toEqual(["main", "spin"]);
  });

  test("a compaction in flight in any of the character's threads holds a fork back", async () => {
    const root = await character({ main: ["first"], side: ["other"] });
    const history = HistoryStore.open(join(root, HISTORY_DB_FILE));
    try {
      history.beginCompaction(archiveKey("ada", "side"), { file: HISTORY_DB_FILE, compacted_at: NOW }, [message("side-0", "user", "other")], "before\n", "after\n");
    } finally {
      history.close();
    }
    expect(await outcomeOf(forkThread(root, "ada", "main", "spin", { now: () => NOW }))).toThrow("cannot fork ada/main right now: a compaction is mid-flight in this character");
    expect(await threadIds(root)).toEqual(["main", "side"]);
  });

  test("the child takes the source's prompt snapshot, chat model and reasoning effort, and records where it came from", async () => {
    const root = await character({ main: ["q", "a"] });
    snapshot(root, "the soul the source saw");
    const index = await readThreadsIndex(root, "ada");
    if (index === undefined) throw new Error("no threads");
    await writeThreadsIndex(root, "ada", { ...index, threads: index.threads.map((thread) => ({ ...thread, chat_model: "anthropic:claude-x", reasoning_effort: "high" })) });
    const result = await forkThread(root, "ada", "main", "spin", { now: () => NOW, newForkId: () => "fk_test" });
    expect(await loadActivePromptFile(characterDataDir(root, "ada"), "SOUL.md", "spin")).toBe("the soul the source saw");
    expect(result.child).toStrictEqual({
      id: "spin",
      created_at: NOW,
      chat_model: "anthropic:claude-x",
      reasoning_effort: "high",
      forked_from: { fork_id: "fk_test", source: "main", created_at: NOW, turns: 1 },
    });
    expect(forksOf(root)).toEqual(["spin"]);
    expect(existsSync(join(root, "ada", "threads", "spin", FORK_MARKER_FILE))).toBe(false);
  });

  test("a fork of a side thread stays in its project, but doesn't keep its label, pin, archive or what woke it", async () => {
    const root = await character({ main: ["q", "a"], side: ["q", "a"], bare: ["q", "a"] });
    const index = await readThreadsIndex(root, "ada");
    if (index === undefined) throw new Error("no threads");
    await writeThreadsIndex(root, "ada", {
      ...index,
      threads: index.threads.map((thread) => thread.id === "side" ? { ...thread, label: "Side", project: "walk", pinned: NOW, wake: { reminder: 2, note: "Plan the walk.", at: NOW, set: NOW }, created_by: "character" as const } : thread.id === "bare" ? { ...thread, hidden: NOW } : thread),
    });

    const forked = await forkThread(root, "ada", "side", "spin", { now: () => NOW, newForkId: () => "fk_side" });
    expect(forked.child).toStrictEqual({
      id: "spin",
      created_at: NOW,
      project: "walk",
      forked_from: { fork_id: "fk_side", source: "side", created_at: NOW, turns: 1 },
    });

    expect((await readThreadsIndex(root, "ada"))?.threads.find((thread) => thread.id === "bare")?.hidden).toBe(NOW);
    const plain = await forkThread(root, "ada", "bare", "twig", { now: () => NOW, newForkId: () => "fk_bare" });
    expect(plain.child).toStrictEqual({
      id: "twig",
      created_at: NOW,
      forked_from: { fork_id: "fk_bare", source: "bare", created_at: NOW, turns: 1 },
    });
  });

  test("a fork of the whole conversation opens with the handover its source does, however many forks it is from where it was written, and one of fewer turns doesn't", async () => {
    const root = await character({ main: ["q1", "a1", "q2", "a2"] });
    const history = HistoryStore.open(join(root, HISTORY_DB_FILE));
    try {
      history.putSegment(archiveKey("ada", "main"), 0, { file: "0001.jsonl", compacted_at: NOW, handover: "They lit the lamp." }, [message("old", "user", "light it")]);
      const opens = (thread: string) => priorContext(root, "ada", thread);
      const fork = (from: string, to: string, turns?: number) => forkThread(root, "ada", from, to, { now: () => NOW, ...(turns === undefined ? {} : { turns }) });
      await fork("main", "whole");
      await fork("whole", "again");
      await fork("main", "all", 2);
      await fork("main", "short", 1);
      expect(opens("whole")).toEqual({ archived: true, handover: "They lit the lamp." });
      expect(["again", "all", "short"].map((thread) => opens(thread).handover)).toEqual(["They lit the lamp.", "They lit the lamp.", undefined]);
      expect(opens("short")).toEqual(NO_PRIOR_CONTEXT);

      expect(history.setForkHandover(archiveKey("ada", "whole"), "They put it out.")).toBe(true);
      expect(["main", "whole", "again"].map((thread) => opens(thread).handover)).toEqual(["They lit the lamp.", "They put it out.", "They lit the lamp."]);
      expect(history.setForkHandover(archiveKey("ada", "whole"), null)).toBe(true);
      expect(opens("whole")).toEqual(NO_PRIOR_CONTEXT);
      expect(history.setForkHandover(archiveKey("ada", "main"), "Nothing.")).toBe(false);

      history.putSegment(archiveKey("ada", "again"), 0, { file: "0001.jsonl", compacted_at: NOW }, [message("again-old", "user", "light it")]);
      expect(opens("again")).toEqual({ archived: true, lastAt: NOW, handover: undefined });
    } finally {
      history.close();
    }
  });

  test("a fork of an archived thread has the turns it was archived with and opens as it did, however it was archived, and leaves it archived", async () => {
    for (const withProject of [false, true]) {
      const root = await character({ main: ["hello"], side: ["q1", "a1", "q2", "a2"], bare: [] });
      const said = async (thread: string) => (await MessageStore.load(conversationOf(root, "ada", thread))).messages().map((each) => each.content);
      const history = HistoryStore.open(join(root, HISTORY_DB_FILE));
      try {
        for (const thread of ["side", "bare"]) history.putSegment(archiveKey("ada", thread), 0, { file: "0001.jsonl", compacted_at: NOW, handover: "They lit the lamp." }, [message(`${thread}-old`, "user", "light it")]);
      } finally {
        history.close();
      }
      const fork = async (from: string, to: string, turns?: number) => {
        await archiveThread(root, "ada", from, { now: () => NOW, withProject });
        const { fork: made, child } = await forkThread(root, "ada", from, to, { now: () => NOW, ...(turns === undefined ? {} : { turns }) });
        const archived = (await readThreadsIndex(root, "ada"))?.threads.find((each) => each.id === from)?.archived;
        return [made.turn_count, await said(to), priorContext(root, "ada", to).handover, child.archived, archived];
      };
      expect(await fork("side", "whole")).toEqual([2, ["q1", "a1", "q2", "a2"], "They lit the lamp.", undefined, NOW]);
      expect(await fork("whole", "last", 1)).toEqual([1, ["q2", "a2"], undefined, undefined, NOW]);
      expect(await fork("bare", "opened")).toEqual([0, [], "They lit the lamp.", undefined, NOW]);
      await forkThread(root, "ada", "whole", "again", { now: () => NOW });
      expect([await said("again"), priorContext(root, "ada", "again").handover]).toEqual([["q1", "a1", "q2", "a2"], "They lit the lamp."]);
    }
  });

  test("a fork recorded with the stored row count of an earlier version reads back with its turns alone", async () => {
    const root = await character({ main: ["q", "a"] });
    const { index } = await forkThread(root, "ada", "main", "spin", { now: () => NOW, newForkId: () => "fk_test" });
    const earlier = index.threads.map((thread) => thread.forked_from === undefined ? thread : { ...thread, forked_from: { ...thread.forked_from, messages: 7 } });
    await writeThreadsIndex(root, "ada", { ...index, threads: earlier });
    const spin = (await readThreadsIndex(root, "ada"))?.threads.find((thread) => thread.id === "spin");
    expect(spin?.forked_from).toStrictEqual({ fork_id: "fk_test", source: "main", created_at: NOW, turns: 1 });
    expect((await readThreadsIndex(root, "ada"))?.threads.find((thread) => thread.id === "main")).toStrictEqual({ id: "main", created_at: NOW });
  });

  test("forks of different threads of one character run one at a time, so each lands in the index", async () => {
    const root = await character({ main: ["first"], side: ["other"] });
    await Promise.all([
      forkThread(root, "ada", "main", "from-main", { now: () => NOW }),
      forkThread(root, "ada", "side", "from-side", { now: () => NOW }),
    ]);
    expect(await threadIds(root)).toEqual(["main", "side", "from-main", "from-side"]);
  });

  test("forking and recovering leave no database handle open", async () => {
    const root = await character();
    await forkThread(root, "ada", "main", "warm", { now: () => NOW });
    await recoverForks(root, "ada");
    const open = handlesUnder(root);
    await forkThread(root, "ada", "main", "spin", { now: () => NOW });
    expect(handlesUnder(root)).toBe(open);
    await archiveThread(root, "ada", "spin", { now: () => NOW });
    const archived = handlesUnder(root);
    await forkThread(root, "ada", "spin", "spun", { now: () => NOW });
    expect(handlesUnder(root)).toBe(archived);
    expect(await outcomeOf(forkThread(root, "ada", "main", "cut", { now: () => NOW, failAfter: "provenance" }))).toThrow(/injected/);
    const before = handlesUnder(root);
    await recoverForks(root, "ada");
    expect(handlesUnder(root)).toBe(before);
  });
});

describe("recovering an interrupted fork", () => {
  test("a fork that failed after publishing is completed: its marker goes and the thread stays", async () => {
    const root = await character({ main: ["q", "a"] });
    expect(await outcomeOf(forkThread(root, "ada", "main", "spin", { now: () => NOW, failAfter: "publish" }))).toThrow(/injected/);
    expect(existsSync(join(root, "ada", "threads", "spin", FORK_MARKER_FILE))).toBe(true);
    expect(await recoverForks(root, "ada")).toEqual(["spin"]);
    expect(existsSync(join(root, "ada", "threads", "spin", FORK_MARKER_FILE))).toBe(false);
    expect(await threadIds(root)).toEqual(["main", "spin"]);
    expect((await MessageStore.load(conversationOf(root, "ada", "spin"))).messages()).toHaveLength(2);
    expect(await recoverForks(root, "ada")).toEqual([]);
  });

  test("a fork left half done is finished when the daemon next starts", async () => {
    const root = await character({ main: ["q", "a"] });
    expect(await outcomeOf(forkThread(root, "ada", "main", "spin", { now: () => NOW, failAfter: "publish" }))).toThrow(/injected/);
    const configDir = join(root, "..", `config-${crypto.randomUUID()}`);
    await mkdir(join(configDir, "characters", "ada"), { recursive: true });
    await writeFile(join(configDir, "config.toml"), "\n");

    await CharacterRegistry.create(configDir, root, loadConfig(join(configDir, "config.toml"), { onWarn: () => {} }));

    expect(existsSync(join(root, "ada", "threads", "spin", FORK_MARKER_FILE))).toBe(false);
    expect(await threadIds(root)).toEqual(["main", "spin"]);
  });

  test("rolling back an unfinished fork removes its prompt snapshot, stored messages and provenance, and leaves the source alone", async () => {
    const root = await character({ main: ["q", "a"] });
    snapshot(root, "soul");
    expect(await outcomeOf(forkThread(root, "ada", "main", "spin", { now: () => NOW, failAfter: "provenance" }))).toThrow(/injected/);
    const dir = characterDataDir(root, "ada");
    expect(await loadActivePromptFile(dir, "SOUL.md", "spin")).toBe("soul");
    expect(forksOf(root)).toEqual(["spin"]);
    expect(await recoverForks(root, "ada")).toEqual(["spin"]);
    expect(await loadActivePromptFile(dir, "SOUL.md", "spin")).toBeUndefined();
    expect((readConversation(conversationOf(root, "ada", "spin")) !== undefined)).toBe(false);
    expect(forksOf(root)).toEqual([]);
    expect(await loadActivePromptFile(dir, "SOUL.md", "main")).toBe("soul");
    expect((await MessageStore.load(conversationOf(root, "ada", "main"))).messages()).toHaveLength(2);
  });
});
