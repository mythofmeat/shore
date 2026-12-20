import { afterAll, afterEach, expect, setSystemTime, spyOn, test } from "bun:test";

import { HistoryStore } from "../src/engine/history_store.ts";
import { MessageStore } from "../src/engine/message_store.ts";
import type { RecentMessages } from "../src/protocol/operations.ts";
import { MINUTE, T0, archivedIn, at, compactByHand, keepNothing, repliedAt, withCharacter, type Harness } from "./support/character_world.ts";
import { restoreTestEnv } from "./support/env.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

async function recent(command: Harness["command"], args: Record<string, unknown> = {}): Promise<{ turns: number; shown: string[] }> {
  const { data } = await command("recent_messages", args) as unknown as { data: RecentMessages };
  return { turns: data.turns, shown: data.messages.map(({ thread, timestamp, content }) => `${String((Date.parse(timestamp) - T0) / MINUTE)} ${thread}: ${content}`) };
}

test("the latest turns of every thread come in the order they were written, from archived threads and compacted segments too, and only as many as asked for", async () => {
  await withCharacter(async ({ runtime, data, say, command, script }) => {
    expect(await recent(command)).toEqual({ turns: 0, shown: [] });
    await runtime.registry.createThread("ada", "garden");
    await runtime.registry.createThread("ada", "study");
    await runtime.registry.createThread("ada", "empty");
    await say("the beans are up", "garden");
    at(1);
    await say("hello");
    at(2);
    await say("the peas too", "garden");
    await compactByHand(runtime, "garden");
    at(3);
    await say("and the leeks", "garden");
    await compactByHand(runtime, "garden");
    expect(archivedIn(data, "garden")).toBe(2);
    at(4);
    await repliedAt(6, script, () => say("the book is open", "study"));
    at(5);
    await say("hello again");
    await command("archive_thread", { name: "study" });

    const all = [
      "0 garden: the beans are up", "0 garden: reply to: the beans are up",
      "1 main: hello", "1 main: reply to: hello",
      "2 garden: the peas too", "2 garden: reply to: the peas too",
      "3 garden: and the leeks", "3 garden: reply to: and the leeks",
      "4 study: the book is open",
      "5 main: hello again", "5 main: reply to: hello again",
      "6 study: reply to: the book is open",
    ];
    expect(await recent(command)).toEqual({ turns: 6, shown: all });
    expect(await recent(command, { turns: 5 }), "a segment is cut where the count runs out").toEqual({ turns: 5, shown: all.slice(2) });
    expect(await recent(command, { turns: 3 })).toEqual({ turns: 3, shown: all.slice(6) });
    expect(await recent(command, { turns: 1 }), "the turn answered last, though another was asked later").toEqual({ turns: 1, shown: [all[8], all[11]].map(String) });
    expect(await recent(command, { turns: 0 })).toEqual({ turns: 0, shown: [] });
    expect(await recent(command, { turns: 2, role: "assistant" }), "the role is picked out of the turns counted").toEqual({ turns: 2, shown: [all[10], all[11]].map(String) });
  }, keepNothing);
});

test("a forked thread shows only what was written in it since, not its copy of the other thread's turns", async () => {
  await withCharacter(async ({ runtime, say, command }) => {
    await runtime.registry.createThread("ada", "garden");
    await say("hello");
    at(1);
    expect(await command("fork_thread", { name: "branch", from: "main" })).toMatchObject({ type: "command_output" });
    expect(await recent(command)).toEqual({ turns: 1, shown: ["0 main: hello", "0 main: reply to: hello"] });
    await say("another way", "branch");
    expect(await recent(command), "even at the moment it was forked").toEqual({ turns: 2, shown: ["0 main: hello", "0 main: reply to: hello", "1 branch: another way", "1 branch: reply to: another way"] });
  });
});

test("an instruction added to a thread stays with the turn before it, and a tool's use and result join the reply they belong to", async () => {
  await withCharacter(async ({ say, command, script }) => {
    expect(await command("inject_system", { text: "be brief" })).toMatchObject({ type: "command_output" });
    at(1);
    script.replyTool = { name: "read", input: { file_path: "SOUL.md" } };
    await say("who are you");
    at(2);
    await command("inject_system", { text: "be briefer" });
    const { data } = await command("recent_messages", { turns: 1 }) as unknown as { data: RecentMessages };
    expect(data.messages.map(({ role, content_blocks }) => [role, content_blocks.map((block) => block.type)])).toEqual([
      ["user", ["text"]], ["assistant", ["tool_use", "tool_result", "text"]], ["system", ["text"]],
    ]);
    expect((await recent(command)).turns).toBe(2);
  });
});

test("a segment emptied by a purge doesn't hide the older ones behind it", async () => {
  await withCharacter(async ({ runtime, say, command }) => {
    await runtime.registry.createThread("ada", "garden");
    await say("hello");
    for (const [minute, text] of [[1, "the beans are up"], [2, "a secret"]] as const) {
      at(minute);
      await say(text, "garden");
      await compactByHand(runtime, "garden");
    }
    at(3);
    await say("and the leeks", "garden");
    at(4);
    await say("hello again");
    expect(await command("purge", { segment: 1, thread: "garden" })).toMatchObject({ type: "command_output" });
    expect((await recent(command, { turns: 3 })).shown.filter((line) => !line.includes("reply to"))).toEqual(["1 garden: the beans are up", "3 garden: and the leeks", "4 main: hello again"]);
  }, keepNothing);
});

test("only the threads that can hold one of the latest turns are read, and the history is closed after", async () => {
  await withCharacter(async ({ runtime, say, command }) => {
    for (const id of ["garden", "study", "harbor"]) await runtime.registry.createThread("ada", id);
    await say("the beans are up", "garden");
    at(1);
    await say("the book is open", "study");
    await say("the boats are in", "harbor");
    at(2);
    await say("hello");
    const loading = spyOn(MessageStore, "load");
    const opening = spyOn(HistoryStore, "open");
    try {
      const read = async (turns: number): Promise<string[]> => {
        loading.mockClear();
        await recent(command, { turns });
        return loading.mock.calls.map(([conversation]) => conversation.thread);
      };
      expect(await read(1)).toEqual(["main"]);
      expect(await read(2), "one no newer than the oldest turn kept is passed over").toEqual(["main", "study"]);
      expect(await read(3)).toEqual(["main", "study", "harbor"]);
      expect(await read(4)).toEqual(["main", "study", "harbor", "garden"]);
      const history = opening.mock.results.at(-1)?.value as HistoryStore;
      expect(() => history.latestEntry("ada")).toThrow("closed");
    } finally {
      loading.mockRestore();
      opening.mockRestore();
    }
  });
});
