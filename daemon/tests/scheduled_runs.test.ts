import { afterAll, afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { ASKED_FEED, isWakeOpener } from "../src/engine/threads.ts";
import { serializeMessages } from "../src/engine/message_store.ts";
import type { Message } from "../src/engine/types.ts";
import { shoreLog } from "../src/log.ts";
import { conversationOf, writeConversation } from "../src/storage/conversations.ts";
import { Texts } from "../src/texts/texts.ts";
import { required } from "../src/util/required.ts";
import { restoreTestEnv } from "./support/env.ts";
import { rejectionOf } from "./support/outcome.ts";
import { MINUTE, T0, at, byHand, textOf, withCharacter, type Harness } from "./support/wakes.ts";
import { withWakesThread } from "./support/wakes_thread.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

const A_LOT = "the lamp ".repeat(80_000);

const shape = (messages: readonly Message[]): string[] => messages.map((message) => message.content.length > 100_000 ? "a lot" : `${message.role}${message.role === "assistant" && message.origin === "autonomous" ? "/sent" : ""}`);

function withBash(app: Parameters<NonNullable<Parameters<typeof withCharacter>[1]>>[0]): void {
  app.tools.enabled = [...app.tools.enabled, "bash"];
}

test("what a scheduled wake sends is announced and waits unread in its conversation, and what it posts in a chat thread is announced there", async () => {
  await withCharacter(async ({ runtime, script, data, say }) => {
    await say("hello");
    const announced: unknown[][] = [];
    runtime.notifier.notify = (...told) => { announced.push(told); };
    script.sends = "Part one is written.";
    runtime.autonomy.wakeFor("ada", { name: "show", reason: "r", at: T0 + 20 * MINUTE, file: "show.md" });
    at(20);
    await runtime.autonomy.runDue();
    expect(announced).toEqual([["autonomous_message", "Shore - ada", "Part one is written.", undefined]]);
    const { threadActivityNow } = await import("../src/engine/threads.ts");
    expect(threadActivityNow(data, "ada", "show").unread).toBe(1);

    script.sends = "Come and read it.";
    script.sendsTo = "main";
    runtime.autonomy.wakeFor("ada", { name: "show", reason: "r", at: T0 + 90 * MINUTE, file: "show.md" });
    at(90);
    await runtime.autonomy.runDue();
    expect(announced.at(-1)).toEqual(["autonomous_message", "Shore - ada", "Come and read it.", undefined]);
  });
});

test("a scheduled conversation's oldest wakes are put away once its working fills it, and a wake's working never counts toward a chat thread's size or its compaction", async () => {
  await withCharacter(async ({ runtime, script, say, thread, command }) => {
    await runtime.registry.createThread("ada", "ring", { compaction: true });
    await say("hello");
    at(1);
    await say("tell me a story in parts", "ring");
    script.aside = A_LOT;
    script.sends = "Part one."; script.sendsTo = "ring"; script.closing = "Told part one.";
    runtime.autonomy.wakeFor("ada", { name: "show", reason: "r", at: T0 + 11 * MINUTE, file: "show.md" });
    at(11);
    await runtime.autonomy.runDue();
    expect(shape(await thread("show"))).toEqual(["user", "a lot", "user", "assistant"]);
    expect(shape(await thread("ring"))).toEqual(["user", "assistant", "assistant/sent"]);
    const status = await command("status", {}, "ring");
    expect(status.type === "command_output" ? (status.data as { context_tokens: number }).context_tokens : undefined).toBeLessThan(1000);

    script.aside = undefined;
    script.closing = A_LOT;
    runtime.autonomy.wakeFor("ada", { name: "show", reason: "r", at: T0 + 23 * MINUTE, file: "show.md" });
    at(23);
    await runtime.autonomy.runDue();
    expect(shape(await thread("show"))).toEqual(["user", "assistant", "user", "a lot"]);
    expect(shape(await thread("ring"))).toEqual(["user", "assistant", "assistant/sent", "assistant/sent"]);
  }, (app) => {
    app.compaction.enabled = true;
    app.compaction.keep_recent_turns = 0;
    app.compaction.min_turns = 1;
    app.compaction.max_context_tokens = 100_000;
  });
});

test("deleting a wake that failed takes it from its conversation, and the next wake there isn't told how it ended", async () => {
  await withCharacter(async ({ script, say, wakeNow, thread, command }) => {
    await say("hello");
    script.fails = new Error("overloaded");
    const quiet = spyOn(shoreLog, "error").mockImplementation(() => {});
    try {
      at(10);
      await wakeNow();
    } finally {
      quiet.mockRestore();
    }
    const failed = (await thread(ASKED_FEED)).at(-1);
    expect(failed?.content).toStartWith("[This wake failed here");
    expect(await command("delete_wake", { ref: required(failed).msg_id }, ASKED_FEED)).toMatchObject({ type: "command_output", data: { threads: [
      { thread: ASKED_FEED, deleted: [expect.any(String), required(failed).msg_id] },
    ] } });
    expect(await thread(ASKED_FEED)).toEqual([]);

    script.fails = undefined;
    script.wakes.length = 0;
    at(20);
    await wakeNow();
    const next = textOf(required(script.wakes[0]));
    expect(next).not.toContain("Your last wake here");
    expect(next).not.toContain("overloaded");
  });
});

test("the files a deleted wake changed stay once a later wake may rest on them", async () => {
  await withCharacter(async ({ script, workspace, say, wakeNow, thread, command }) => {
    await say("hello");
    script.beatTool = { name: "bash", input: { command: "printf 'Pip' > cat.md" } };
    at(10);
    await wakeNow();
    script.beatTool = undefined;
    at(20);
    await wakeNow();
    const opening = required((await thread(ASKED_FEED)).filter(isWakeOpener).at(0));
    expect(await command("delete_wake", { ref: opening.msg_id }, ASKED_FEED)).toMatchObject({ type: "command_output", data: { threads: [
      { thread: ASKED_FEED, workspace: { restored: [], skipped: [], kept: "later_turns" } },
    ] } });
    expect((await thread(ASKED_FEED)).filter(isWakeOpener)).toHaveLength(1);
    expect(await Bun.file(join(workspace, "cat.md")).text()).toBe("Pip");
  }, withBash);
});

test("deleting a wake takes every line it left in the wake log, the one saying what woke it included, and leaves the next wake's lines", async () => {
  await withCharacter(async ({ runtime, say, wakeNow, thread, command }) => {
    const lines = (): string[] => runtime.autonomy.log("ada", 100).filter((event) => event.kind !== "wake").map((event) => `${event.timestamp} ${event.kind}`);
    await say("hello");
    at(10);
    await wakeNow();
    const first = lines();
    at(20);
    await wakeNow();
    const both = lines();
    expect(first.length).toBeGreaterThan(1);
    const opening = required((await thread(ASKED_FEED)).filter(isWakeOpener).at(0));
    expect(await command("delete_wake", { ref: opening.msg_id }, ASKED_FEED)).toMatchObject({ type: "command_output" });
    expect(lines()).toEqual(both.slice(first.length));
  });
});

async function keptAsBefore(h: Harness, marked = true): Promise<{ opening: Message; sent: Message }> {
  const ran = await h.thread(ASKED_FEED);
  const first = required(ran[0]);
  const ours = { at: first.timestamp, thread: "main" };
  const sent = required(ran.find((message) => message.role === "assistant" && message.origin === "autonomous"));
  const kept = new Texts().always("wake_opener_kept", { thread: "main" });
  const working = ran.filter((message) => message !== sent).map(({ wake: _own, ...message }) => {
    const opened = message.msg_id === first.msg_id ? { content: `${kept}${message.content.slice("[wake]".length)}`, content_blocks: [{ type: "text" as const, text: `${kept}${message.content.slice("[wake]".length)}` }] } : {};
    return { ...message, ...opened, ...(marked ? { wake: ours } : {}) };
  });
  const posted: Message = marked ? { ...sent, wake: { ...ours, set_off: byHand("12:10 PM") } } : (({ wake: _left, ...rest }) => rest)(sent);
  const legacyOpening: Message[] = marked ? [] : [{ ...required(working[0]), msg_id: "m_legacy_opening", content: "[wake]", content_blocks: [{ type: "text", text: "[wake]" }] }];
  await h.runtime.registry.changeThreads("ada", (index) => withWakesThread(index, first.timestamp));
  writeConversation(conversationOf(h.data, "ada", "wakes"), serializeMessages(working));
  writeConversation(conversationOf(h.data, "ada", "main"), serializeMessages([...await h.thread("main"), ...legacyOpening, posted]));
  writeConversation(conversationOf(h.data, "ada", ASKED_FEED), serializeMessages([]));
  for (const id of ["main", "wakes", ASKED_FEED]) await (await h.runtime.registry.getOrCreate("ada", id)).reload();
  return { opening: required(working[0]), sent: posted };
}

test("a wake an older Shore kept in the wakes thread is deleted from there and out of the thread it ran in", async () => {
  await withCharacter(async (h) => {
    await h.say("the keeper's name is Mara");
    const before = (await h.thread("main")).map((message) => message.msg_id);
    h.script.sends = "The cat is called Pip.";
    at(10);
    await h.wakeNow();
    const { opening, sent } = await keptAsBefore(h);
    expect((await h.thread("main")).at(-1)?.content).toBe("The cat is called Pip.");
    expect(await h.command("delete_wake", { ref: opening.msg_id }, "wakes")).toMatchObject({ type: "command_output", data: { threads: [
      { thread: "main", deleted: [sent.msg_id] },
      { thread: "wakes", deleted: [opening.msg_id, expect.any(String), expect.any(String), expect.any(String)] },
    ] } });
    expect((await h.thread("main")).map((message) => message.msg_id)).toEqual(before);
    expect(await h.thread("wakes")).toEqual([]);
  });
});

test("a wake from before wakes were marked can't be regenerated as a reply, and is deleted from the wakes thread out of the thread its opening names, from its opening there on", async () => {
  await withCharacter(async (h) => {
    await h.say("hello");
    const before = (await h.thread("main")).map((message) => message.msg_id);
    h.script.sends = "The cat is called Pip.";
    at(10);
    await h.wakeNow();
    const { opening, sent } = await keptAsBefore(h, false);
    expect([...await h.thread("main"), ...await h.thread("wakes")].filter((message) => message.wake !== undefined)).toEqual([]);
    const kept = await h.thread("main");
    expect(((await rejectionOf(h.regenerate("main"))) as Error).name).toBe("WakeTurnError");
    expect(await h.thread("main")).toEqual(kept);
    expect(await h.command("delete_wake", { ref: opening.msg_id }, "wakes")).toMatchObject({ type: "command_output", data: { threads: [
      { thread: "main", deleted: ["m_legacy_opening", sent.msg_id] },
      { thread: "wakes", deleted: [opening.msg_id, expect.any(String), expect.any(String), expect.any(String)] },
    ] } });
    expect([(await h.thread("main")).map((message) => message.msg_id), await h.thread("wakes")]).toEqual([before, []]);
  });
});

test("deleting from the wakes thread a wake that ran in a thread archived since takes it from the wakes thread and says where it ran", async () => {
  await withCharacter(async (h) => {
    await h.runtime.registry.createThread("ada", "garden");
    await h.say("hello");
    h.script.sends = "The cat is called Pip.";
    at(10);
    await h.wakeNow();
    const { opening } = await keptAsBefore(h);
    expect(await h.command("thread_home", { name: "garden" })).toMatchObject({ type: "command_output" });
    expect(await h.command("archive_thread", { name: "main" })).toMatchObject({ type: "command_output" });
    expect(await h.command("delete_wake", { ref: opening.msg_id }, "wakes")).toMatchObject({ type: "command_output", data: {
      threads: [{ thread: "wakes", deleted: [opening.msg_id, expect.any(String), expect.any(String), expect.any(String)] }],
      archived: "main",
    } });
    expect(await h.thread("wakes")).toEqual([]);
    expect(existsSync(join(h.data, "ada"))).toBe(true);
  });
});
