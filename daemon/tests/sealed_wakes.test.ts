import { Texts } from "../src/texts/texts.ts";
import { afterAll, afterEach, expect, setSystemTime, test } from "bun:test";
import { existsSync } from "node:fs";
import { chatLogRows } from "./support/chat_logs.ts";
import { printed, shellCall } from "./support/self.ts";
import { rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { threadActivityNow } from "../src/engine/threads.ts";
import type { SidecarRequest } from "../src/llm/types.ts";
import type { WakesView } from "../src/protocol/operations.ts";
import { restoreTestEnv } from "./support/env.ts";
import { outcomeOf, rejectionOf } from "./support/outcome.ts";
import { required } from "../src/util/required.ts";
import { at, lastToolResult, stored, textOf, turnsOf, wakeShown, withCharacter, wroteLast, type Harness } from "./support/wakes.ts";

const ASKING = { texts: new Texts(), user: "User", clock: () => "", length: () => "" };

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

const BIRTHDAY = "SELECT m.thread, m.speaker, m.text FROM messages_fts JOIN messages m ON m.id = messages_fts.rowid WHERE messages_fts MATCH 'birthday'";

const SEALED_LIST = "[Your sealed threads. Only a wake inside one can see what is in it, and `shore self wake` takes you there.\n- `gift` \"Something for you\", opens Saturday 2026-10-31 · 8:00 AM]";

function giftWake(now: string, lines: readonly string[], shown: readonly string[] = []): string {
  return wakeShown(now, shown, lines, "30 minutes", "25 minutes", "gift", "thread");
}

async function sealsGift(h: Pick<Harness, "script" | "say" | "wakeNow">): Promise<void> {
  await h.say("hello");
  h.script.beatTool = shellCall("threads", { action: "start", name: " gift ", label: " Something for you ", sealed_until: "2026-10-31 08:00" });
  h.script.sends = undefined; h.script.closing = "Done.";
  at(10);
  await h.wakeNow();
}

test("a wake in a sealed thread is refused a message for another thread, and what it sends there stays inside", async () => {
  await withCharacter(async (h) => {
    const { runtime, script, emitted, wakeNow, thread } = h;
    await sealsGift(h);
    script.beatTool = shellCall("wake_in_thread", { thread: "gift", reason: "Start on it.", when: "1m" });
    at(20);
    await wakeNow();
    script.sends = "Happy birthday!"; script.closing = "Made a card.";
    script.beatTool = shellCall("send_message", { text: "It's nearly ready.", thread: "main" });
    emitted.length = 0;
    at(21);
    await runtime.autonomy.runDue();
    const gift = (await runtime.registry.sealedEngine("ada", "gift"))?.messages() ?? [];
    expect(gift.flatMap((message) => message.content_blocks).flatMap((block) => block.type === "tool_result" ? [[printed(block.content), block.is_error === true]] : [])).toEqual([
      ["It will be posted in this thread when this wake ends.", false],
      ["io: a wake in a sealed thread sends nothing outside it: leave out `--to`, and the message waits here until the thread opens", true],
    ]);
    expect(gift.at(-1)).toMatchObject({ role: "assistant", origin: "autonomous", content: "Happy birthday!" });
    expect((await thread("main")).map((message) => message.content)).not.toContain("It's nearly ready.");
    expect(emitted).toEqual([]);
  });
});

test("a sealed thread is kept out of the user's thread list and the character's other turns, which are shown only its label and when it opens", async () => {
  await withCharacter(async (h) => {
    const { runtime, script, data, say, wakeNow, thread, command } = h;
    await sealsGift(h);
    const filesDir = join(data, "ada", "sealed", "gift");
    expect(lastToolResult(await thread("one-offs"))).toEqual({
      text: `Sealed the thread "gift" (Something for you) until Saturday 2026-10-31 · 8:00 AM. peggy can't see it until then, and your other turns are shown only its label and that time. ` +
        `\`shore self wake\` takes you into it. Keep what you make for it in ${filesDir}, which is outside your workspace.`,
      failed: false,
    });
    expect(existsSync(filesDir)).toBe(true);
    expect(runtime.registry.listThreads("ada").map((record) => record.id)).toEqual(["main", "one-offs"]);
    expect(runtime.registry.sealedThreads("ada")).toEqual([
      { id: "gift", label: "Something for you", unseal_at: "2026-10-31T08:00:00.000Z", created_at: "2026-10-30T12:10:00.000Z" },
    ]);
    expect(JSON.stringify(await command("list_threads", {}))).not.toContain("gift");

    at(11);
    await say("what threads do you have?");
    expect(await chatLogRows(data, "ada", "SELECT id FROM threads")).toEqual([{ id: "main" }, { id: "one-offs" }]);
    expect(await chatLogRows(data, "ada", "SELECT * FROM sealed")).toEqual([{ id: "gift", label: "Something for you", unseal_at: "2026-10-31 08:00:00", created_at: "2026-10-30 12:10:00" }]);

    at(20);
    await wakeNow();
    expect(textOf(script.wakes.at(-2) as SidecarRequest)).toContain(`\n\n${SEALED_LIST}\n\n`);

    expect(await outcomeOf(runtime.registry.createThread("ada", "gift"))).toThrow('thread "gift" already exists for ada');
    expect(await outcomeOf(runtime.registry.forkThread("ada", "main", "gift"))).toThrow('thread "gift" already exists for ada');
    expect(await outcomeOf(runtime.registry.getOrCreate("ada", "gift"))).toThrow('no thread "gift" for ada');
    expect(await runtime.registry.sealedEngine("ada", "main")).toBeUndefined();
    script.replyTool = shellCall("threads", { action: "start", name: "gift", label: "Another", sealed_until: "2026-11-02 08:00" });
    await say("go on");
    expect(lastToolResult(await thread("main"))).toEqual({ text: 'io: thread "gift" already exists for ada', failed: true });
    script.replyTool = shellCall("threads", { action: "start", name: "main", label: "Another", sealed_until: "2026-11-02 08:00" });
    await say("go on");
    expect(lastToolResult(await thread("main"))).toEqual({ text: 'io: thread "main" already exists for ada', failed: true });
    script.replyTool = shellCall("threads", { action: "start", name: "late", label: "Too late", sealed_until: "2026-10-30 12:20" });
    await say("go on");
    expect(lastToolResult(await thread("main"))).toEqual({ text: "io: a sealed thread has to open at a time that is still to come", failed: true });
    expect(runtime.registry.sealedThreads("ada").map((sealed) => sealed.id)).toEqual(["gift"]);

    const answered = async (input: Record<string, unknown>): Promise<string> => {
      script.replyTool = shellCall("threads", { action: "start", ...input });
      await say("go on");
      return String(lastToolResult(await thread("main"))?.text);
    };
    expect(await answered({ name: "t".repeat(65), label: "A", sealed_until: "2026-11-02 08:00" })).toBe("invalid args: a thread's id must be letters, digits, dot, dash or underscore, starting with a letter or digit, at most 64 characters");
    expect(await answered({ name: "box", label: "A", sealed_until: "2026-11-02 08:00", purpose: "a secret", tags: ["Gifts"] })).toBe("invalid args: a sealed thread takes only --label, not --purpose or --tag: this command stays where peggy can read it, so say what the thread is for inside it, in your first wake there");
    expect(await answered({ name: "b", label: "A", sealed_until: "2026-11-02 08:00" })).toStartWith('Sealed the thread "b" (A) until Monday 2026-11-02 · 8:00 AM.');
    expect(runtime.registry.sealedThreads("ada").map((sealed) => sealed.id)).toEqual(["gift", "b"]);

    await rm(join(data, "ada", "sealed"), { recursive: true });
    await writeFile(join(data, "ada", "sealed"), "in the way");
    expect(await answered({ name: "box", label: "A", sealed_until: "2026-11-02 08:00" })).toStartWith(`io: nothing was sealed, because the folder for its files, ${join(data, "ada", "sealed", "box")}, could not be made: mkdir:`);
    expect(runtime.registry.sealedThreads("ada").map((sealed) => sealed.id)).toEqual(["gift", "b"]);
  });
});

test("a wake in a sealed thread, whose working stays there, saves what it opened with on the opener there", async () => {
  await withCharacter(async (h) => {
    const { runtime, script, wakeNow } = h;
    await sealsGift(h);
    script.beatTool = shellCall("wake_in_thread", { thread: "gift", reason: "Start on it.", when: "1m" });
    at(20);
    await wakeNow();
    script.wakes.length = 0;
    at(21);
    await runtime.autonomy.runDue();

    const [[, read] = ["", ""]] = turnsOf(script.wakes[0]);
    const opener = required((await runtime.registry.sealedEngine("ada", "gift"))?.messages()[0]);
    expect(read).toContain("[This thread is sealed until Saturday 2026-10-31 · 8:00 AM.");
    expect(opener.content).not.toContain("Nothing has been said in this thread yet.");
    expect(opener.notes).toEqual([{ place: "instead", text: read }]);
  });
});

test("a wake inside a sealed thread sends, announces and logs nothing outside it, and its next wake there starts fresh, with none of what the last one ended on", async () => {
  await withCharacter(async (h) => {
    const { runtime, script, data, emitted, say, wakeNow, thread } = h;
    await sealsGift(h);
    const announced: unknown[][] = [];
    runtime.notifier.notify = (...told) => { announced.push(told); };
    script.beatTool = shellCall("wake_in_thread", { thread: "gift", reason: "Start on it.", when: "1m" });
    at(20);
    await wakeNow();
    expect(lastToolResult(await thread("one-offs"))?.failed).toBe(false);
    const page = await h.command("wakes", {});
    expect(page.type === "command_output" ? (page.data as WakesView).asked : page).toEqual([{ number: 1, asked_at: "2026-10-30T12:20:00.000Z", at: "2026-10-30T12:21:00.000Z", sealed: true }]);
    const captured = runtime.callStore?.callCount();
    const transcripts = runtime.callStore?.queryTranscripts("wake", "ada", 100).length;
    script.wakes.length = 0;
    emitted.length = 0;
    script.sends = "Happy birthday!"; script.closing = "Made a card.";
    at(21);
    await runtime.autonomy.runDue();

    expect(turnsOf(script.wakes[0])).toEqual([["user", giftWake("12:21 PM", [
      '[You asked for this wake from "one-offs" at Friday 2026-10-30 · 12:20 PM: Start on it.]',
      `[This thread is sealed until Saturday 2026-10-31 · 8:00 AM. User can't see it, or anything you do or send here, until then, and your other threads are shown only its label, "Something for you". ` +
        `What you send here waits in the thread for them. Keep what you make for it in ${join(data, "ada", "sealed", "gift")}, which is outside your workspace.]`,
    ], ["Nothing has been said in this thread yet.", wroteLast("21 minutes ago", 'your home thread "main"')])]]);
    expect(script.wakes.map((request) => [request.context?.thread, request.context?.sealed])).toEqual([["gift", true], ["gift", true]]);
    expect(emitted).toEqual([]);
    expect(announced).toEqual([]);
    expect([runtime.callStore?.callCount(), runtime.callStore?.queryTranscripts("wake", "ada", 100).length]).toEqual([captured, transcripts]);
    expect(runtime.autonomy.log("ada", 100).map((event) => [event.kind, event.detail]).slice(-2)).toEqual([
      ["tick_fired", 'Woken in "gift" by a hand-off from "one-offs"'],
      ["message_sent", "A message was left in a sealed thread"],
    ]);
    const sealedEngine = await runtime.registry.sealedEngine("ada", "gift");
    expect(stored(sealedEngine?.messages() ?? []).slice(-2)).toEqual([
      ["assistant", "", "Made a card."],
      ["assistant", "autonomous", "Happy birthday!"],
    ]);
    expect(await runtime.registry.sealedEngine("ada", "gift")).toBe(sealedEngine);
    expect(h.heard("gift")).toBe(false);
    expect(h.events.filter((event) => event.type === "threads_changed" && event.thread === "gift")).toEqual([]);

    at(22);
    await say("anything new?");
    const asked = textOf(script.replies.at(-1) as SidecarRequest);
    expect(asked).toEndWith("\nanything new?");
    expect(asked).not.toContain("Made a card.");
    expect(asked).not.toContain("Happy birthday!");
    expect(await chatLogRows(data, "ada", BIRTHDAY)).toEqual([]);
    script.sends = undefined; script.closing = "Done.";
    at(30);
    await wakeNow();
    expect(textOf(script.wakes.at(-2) as SidecarRequest)).not.toContain("Made a card.");

    script.wakes.length = 0;
    expect(runtime.autonomy.requestWake("ada", { text: "Wrap it.", from: "main", thread: "gift", fromWake: false, limitMs: 30 * 60_000 }, ASKING)).toHaveProperty("wake");
    at(31);
    await runtime.autonomy.runDue();
    const again = turnsOf(script.wakes[0]).at(-1)?.[1] ?? "";
    expect(again).toContain('in your home thread "main".]\n\n[You asked for this wake from "main" at ');
    expect(again).not.toContain("Made a card.");

    runtime.autonomy.forceDormancy("ada", "dormant");
    script.sends = "Open the card."; script.closing = "Gave it.";
    at(20 * 60);
    await runtime.autonomy.runDue();
    await h.shown("gift", (message) => message.content === "Open the card.");
    expect(h.events.filter((event) => event.type === "threads_changed" && event.thread === "gift")).toEqual([{ type: "threads_changed", character: "ada", thread: "gift" }]);
    expect(await runtime.registry.sealedEngine("ada", "gift")).toBeUndefined();
  });
});

test("at its time the seal comes off: the thread joins the user's list with what was sent waiting unread, the character is woken there even when dormant", async () => {
  let root = "";
  await withCharacter(async (h) => {
    const { runtime, script, data, wakeNow } = h;
    root = dirname(data);
    await sealsGift(h);
    script.beatTool = shellCall("wake_in_thread", { thread: "gift", reason: "Start on it.", when: "1m" });
    at(20);
    await wakeNow();
    script.sends = "Happy birthday!"; script.closing = "Made a card.";
    at(21);
    await runtime.autonomy.runDue();
  });

  await withCharacter(async ({ runtime, script, data, emitted, say, thread, shown }) => {
    at(19 * 60 + 59);
    await say("good morning");
    expect(runtime.autonomy.forceDormancy("ada", "dormant")).toBe(true);
    await runtime.autonomy.runDue();
    expect(runtime.registry.sealedThreads("ada").map((sealed) => sealed.id)).toEqual(["gift"]);
    expect(script.wakes).toEqual([]);

    const announced: unknown[][] = [];
    runtime.notifier.notify = (...told) => { announced.push(told); };
    script.sends = "Open the card."; script.closing = "Gave it.";
    emitted.length = 0;
    at(20 * 60);
    await runtime.autonomy.runDue();
    expect(runtime.registry.sealedThreads("ada")).toEqual([]);
    expect(runtime.registry.listThreads("ada").at(-1)).toEqual({ id: "gift", label: "Something for you", created_at: "2026-10-30T12:10:00.000Z", created_by: "character", compaction: true });
    expect(script.wakes.map((request) => [request.context?.thread, request.context?.sealed])).toEqual([["gift", undefined], ["gift", undefined]]);
    expect(turnsOf(script.wakes[0])).toEqual([["user", giftWake("8:00 AM", [
      "[The seal on this thread came off at Saturday 2026-10-31 · 8:00 AM. User can see this thread and everything in it from now on. This wake is for giving them what you made.]",
    ], [
      "Nothing has been said in this thread since your last wake here.",
      wroteLast("a minute ago", 'your home thread "main"'),
    ]).replace("[Current time: Friday 2026-10-30 · 8:00 AM]", "[Current time: Saturday 2026-10-31 · 8:00 AM]")]]);
    expect(emitted.map((each) => [each.thread, each.msg.content])).toEqual([["gift", "Open the card."]]);
    expect(announced).toEqual([["autonomous_message", "Shore - ada", "Open the card.", undefined]]);
    expect(threadActivityNow(data, "ada", "gift").unread).toBe(2);
    expect(runtime.autonomy.log("ada", 100).filter((event) => event.kind === "tick_fired").at(-1)?.detail).toBe('Woken in "gift" by its seal coming off');
    expect((await thread("gift")).at(-1)?.content).toBe("Open the card.");
    await shown("gift", (message) => message.content === "Open the card.");
    expect(await chatLogRows(data, "ada", BIRTHDAY)).toEqual([{ thread: "gift", speaker: "character", text: "Happy birthday!" }]);
    at(20 * 60 + 1);
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(2);
  }, undefined, root);
});

test("the wake a seal coming off starts is its own turn in that thread, which the user can't regenerate, and the thread is left as it was", async () => {
  await withCharacter(async (h) => {
    const { runtime, script, regenerate, thread } = h;
    await sealsGift(h);
    script.sends = "Open the card."; script.closing = "Gave it.";
    at(20 * 60);
    await runtime.autonomy.runDue();
    const gift = await thread("gift");
    expect(gift.at(-1)?.content).toBe("Open the card.");
    const refusal = await rejectionOf(regenerate("gift"));
    expect([(refusal as Error).name, (refusal as Error).message]).toEqual(["WakeTurnError", "The last turn here is a wake of ada's own, not a reply to you, so there is nothing to regenerate. Write to ada instead."]);
    expect(await thread("gift")).toEqual(gift);
  });
});

test("with the character's wakes switched off a seal still comes off at its time, and nothing wakes", async () => {
  let root = "";
  await withCharacter(async (h) => {
    root = dirname(h.data);
    await sealsGift(h);
  });
  await withCharacter(async ({ runtime, script, say }) => {
    at(20 * 60);
    await say("good morning");
    await runtime.autonomy.runDue();
    expect(runtime.registry.listThreads("ada").map((record) => record.id)).toEqual(["main", "one-offs", "gift"]);
    expect(script.wakes).toEqual([]);
  }, (app) => { app.wakes.enabled = false; }, root);
});
