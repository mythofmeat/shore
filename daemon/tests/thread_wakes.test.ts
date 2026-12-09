import { afterAll, afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { shellCall } from "./support/self.ts";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { rebuildRequestFromDisk } from "../src/cache/rebuild.ts";
import { decodeEvent } from "../src/autonomy/wake_log.ts";
import { wakeRecord } from "../src/autonomy/wake_record.ts";
import { historyIndexPath } from "../src/memory/history_index.ts";
import { unpack, withStorage } from "../src/storage/store.ts";
import { triggerFiredNote } from "../src/autonomy/wake_shape.ts";
import { isWakeOpener, markThreadRead, threadActivityNow } from "../src/engine/threads.ts";
import type { SidecarRequest } from "../src/llm/types.ts";
import { stopBackgroundCompactions } from "../src/memory/compaction/background.ts";
import { serializeMessages } from "../src/engine/message_store.ts";
import { shoreLog } from "../src/log.ts";
import { hostZone } from "../src/ledger/zoned.ts";
import { type ShoreRuntime } from "../src/runtime.ts";
import { restoreTestEnv } from "./support/env.ts";
import { NO_MCP } from "./support/rebuild.ts";
import { required } from "../src/util/required.ts";
import { Texts } from "../src/texts/texts.ts";
import { conversationOf, writeConversation } from "../src/storage/conversations.ts";
import { MINUTE, SHOW, T0, archivedIn, at, compactByHand, firedOf, fires, hold, keepNothing, said, setOffBy, stored, textOf, turnsOf, wakeSeenLater, wakeShown, withCharacter, withTriggers, wroteLast } from "./support/wakes.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

const FIRED = '[Your trigger "show" fired at Friday 2026-10-30 · 12:11 PM: Tell the next part.]';

function wakeText(now: string, lines: readonly string[], limit = "30 minutes", nudgeAfter = "25 minutes"): string {
  return wakeShown(now, [], lines, limit, nudgeAfter);
}

const AFTER = '\n[after]\nfollows = "show"\ncheck = "echo written"\nwake = false\n';

const RING_FIRED = (time: string): string => `[Your trigger "show" fired at Friday 2026-10-30 · ${time}: r]`;

async function wakesInRing(runtime: ShoreRuntime, minutes: number): Promise<void> {
  runtime.autonomy.wakeFor("ada", { name: "show", reason: "r", at: T0 + minutes * MINUTE, thread: "ring" });
  at(minutes);
  await runtime.autonomy.runDue();
}

test("a trigger that names a thread wakes the character there, fresh, with what was said there since its last wake there, and what it sends lands there unread", async () => {
  await withCharacter(async ({ runtime, script, workspace, data, emitted, say, thread }) => {
    await runtime.registry.createThread("ada", "ring");
    await runtime.registry.setThreadModel("ada", "ring", "pinned");
    await writeFile(join(workspace, "TRIGGERS.toml"), SHOW);
    await say("hello");
    at(1);
    await say("tell me a story in parts", "ring");
    await runtime.triggers.tick();
    markThreadRead(data, "ada", "ring", 2);
    script.sends = "Part one: the fox came to the gate."; script.closing = "Told part one; the fox is at the gate.";
    emitted.length = 0;
    const held = hold();
    script.beatHeld = held;
    const waking = fires(runtime, 11);
    await held.started.promise;
    at(11.5);
    held.release.resolve();
    await waking;

    const opener = wakeText("12:11 PM", [FIRED]);
    expect(script.wakes.map((request) => [request.model, request.context?.call_type, request.context?.thread])).toEqual([
      ["claude-pinned", "wake", "ring"],
      ["claude-pinned", "wake_tool_loop", "ring"],
    ]);
    expect(turnsOf(script.wakes[0])).toEqual([["user", wakeShown("12:11 PM", [
      `The last of what was said in this thread:\n\n${said("User", "12:01 PM", "tell me a story in parts")}\n\n${said("you", "12:01 PM", "reply to: tell me a story in parts")}`,
      wroteLast("10 minutes ago"),
    ], [FIRED])]]);
    expect(stored(await thread("ring"))).toEqual([
      ["user", "", "tell me a story in parts"],
      ["assistant", "", "reply to: tell me a story in parts"],
      ["user", "autonomous", wakeSeenLater(FIRED)],
      ["system", "autonomous", 'This wake\'s working is in "Wakes": 2 tool calls.'],
      ["assistant", "autonomous", "Part one: the fox came to the gate."],
    ]);
    expect(stored(await thread("wakes"))).toEqual([
      ["user", "autonomous", opener.replace("[wake]", '[wake in "ring"]')],
      ["assistant", "", ""],
      ["user", "", "<SOUL.md>"],
      ["assistant", "", 'Told part one; the fox is at the gate.'],
    ]);
    expect(emitted.map((each) => [each.thread, each.msg.content])).toEqual([["ring", "Part one: the fox came to the gate."]]);
    expect(runtime.registry.listThreads("ada").map((record) => record.id)).toEqual(["main", "ring", "wakes"]);
    expect(threadActivityNow(data, "ada", "wakes")).toMatchObject({ turns: 1, user_turns: 0, unread: 0 });
    expect(threadActivityNow(data, "ada", "ring")).toEqual({
      turns: 2, user_turns: 1, last_active: new Date(T0 + 11.5 * MINUTE).toISOString(), last_user: new Date(T0 + MINUTE).toISOString(), unread: 1,
    });

    at(12);
    await say("and then?", "ring");
    expect(turnsOf(script.replies.at(-1)).slice(2)).toEqual([
      ["user", wakeSeenLater(FIRED)],
      ["system", '[Your working in this wake is in your thread "wakes", not here: 2 tool calls.]'],
      ["user", "[wake · Friday 2026-10-30 · 12:11 PM]"],
      ["assistant", "Part one: the fox came to the gate."],
      ["user", "and then?"],
    ]);
    at(13);
    await say("anything new?");
    expect(textOf(script.replies.at(-1) as SidecarRequest)).toEndWith("reply to: hello\nanything new?");
    expect(textOf(script.replies.at(-1) as SidecarRequest)).not.toContain("fox");

    script.wakes.length = 0;
    script.sends = undefined; script.closing = "Done.";
    await fires(runtime, 71);
    expect(script.wakes.map((request) => request.context?.thread)).toEqual(["ring", "ring"]);
    expect(turnsOf(script.wakes[0])).toEqual([["user", wakeShown("1:11 PM", [
      `What was said in this thread since your last wake here:\n\n${said("you, in a wake", "12:11 PM", "Part one: the fox came to the gate.")}\n\n${said("User", "12:12 PM", "and then?")}\n\n${said("you", "12:12 PM", "reply to: and then?")}`,
      wroteLast("58 minutes ago", 'your home thread "main"'),
    ], ['[Your trigger "show" fired at Friday 2026-10-30 · 1:11 PM: Tell the next part.]'])]]);

    script.wakes.length = 0;
    await fires(runtime, 25 * 60 + 11);
    expect(turnsOf(script.wakes[0])).toEqual([["user", wakeShown("1:11 PM", [
      "Nothing has been said in this thread since your last wake here.",
      wroteLast("about a day ago", 'your home thread "main"'),
    ], ['[Your trigger "show" fired at Saturday 2026-10-31 · 1:11 PM: Tell the next part.]']).replace("[Current time: Friday 2026-10-30", "[Current time: Saturday 2026-10-31")]]);
  }, (app) => {
    withTriggers(app);
    app.triggers.max_idle_wakes = 10;
  });
});

test("a trigger that names a thread the character doesn't have wakes nothing, and the log says so", async () => {
  await withCharacter(async ({ runtime, script, workspace, say }) => {
    await say("hello");
    at(1);
    await writeFile(join(workspace, "TRIGGERS.toml"), '[lost]\nevery = "10m"\nreason = "r"\nthread = "nowhere"\n');
    await runtime.triggers.tick();
    await fires(runtime, 12);
    expect(script.wakes).toEqual([]);
    expect(runtime.autonomy.log("ada", 100).map((event) => [event.kind, event.detail]).slice(-2)).toEqual([
      ["tick_fired", 'Woken in "nowhere" by trigger "lost"'],
      ["call_failed", 'Wake skipped: no thread "nowhere"'],
    ]);
  }, withTriggers);
});

test("the user's message stops a wake in that thread at the end of its step and is answered, and once they have been quiet there for ten minutes a fresh wake picks it up, told how the last one stopped", async () => {
  await withCharacter(async ({ runtime, script, workspace, emitted, say, thread }) => {
    await runtime.registry.createThread("ada", "ring");
    await writeFile(join(workspace, "TRIGGERS.toml"), SHOW + AFTER);
    await say("hello");
    at(1);
    await say("tell me a story in parts", "ring");
    await runtime.triggers.tick();
    script.again = 3;
    script.aside = "Let me look.";
    const held = hold();
    script.beatHeld = held;
    emitted.length = 0;
    const waking = fires(runtime, 11);
    await held.started.promise;
    const running = runtime.autonomy.runningWake("ada");
    expect([running?.thread, running?.startedAt]).toEqual(["ring", T0 + 11 * MINUTE]);
    at(12);
    const asking = say("wait, what is the fox called?", "ring");
    held.release.resolve();
    await waking;
    await asking;

    const opener = wakeText("12:11 PM", [FIRED]);
    const stopped = "[User wrote here while this wake was running, so Shore stopped it here for you to answer them. Once they have been quiet in this thread for 10 minutes, Shore wakes you here again to pick it up, unless by then every trigger that set it off has been taken out of `TRIGGERS.toml` or given a new time.]";
    expect(script.wakes).toHaveLength(1);
    expect(stored(await thread("ring")).slice(2)).toEqual([
      ["user", "autonomous", wakeSeenLater(FIRED)],
      ["system", "autonomous", 'This wake\'s working is in "Wakes": 2 tool calls.'],
      ["system", "autonomous", stopped],
      ["user", "", "wait, what is the fox called?"],
      ["assistant", "", "reply to: wait, what is the fox called?"],
    ]);
    expect(stored(await thread("wakes"))).toEqual([
      ["user", "autonomous", opener.replace("[wake]", '[wake in "ring"]')],
      ["assistant", "", "Let me look."],
      ["user", "", "<SOUL.md>"],
      ["system", "autonomous", stopped],
    ]);
    const cutShort: [role: string, text: string][] = [
      ["user", wakeSeenLater(FIRED)],
      ["system", "[Your working in this wake is in your thread \"wakes\", not here: 2 tool calls, ending with `read`. It ended before you had finished. The last thing you wrote in it: \"Let me look.\"]"],
      ["system", stopped],
      ["user", "wait, what is the fox called?"],
    ];
    expect(turnsOf(script.replies.at(-1)).slice(2)).toEqual(cutShort);
    expect(emitted.filter((each) => each.msg.origin === "autonomous")).toEqual([]);
    expect(runtime.autonomy.log("ada", 100).filter((event) => event.kind !== "tool_use").map((event) => [event.kind, event.detail]).slice(-4)).toEqual([
      ["tick_fired", 'Woken in "ring" by trigger "show"'],
      ["wake", 'Wake in "ring" stopped for User\'s message'],
      ["message_skipped", "Wake completed — no message sent"],
      ["wake", "User active in another thread — idle counter reset"],
    ]);
    await runtime.triggers.tick();
    expect(await firedOf(runtime, "after")).toBe(0);

    script.again = 0;
    script.aside = undefined;
    at(13);
    await say("is the lamp lit?");
    at(21);
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(1);
    script.sends = "Part one: Rue came to the gate."; script.closing = "Told part one.";
    at(22);
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(3);
    expect(turnsOf(script.wakes[1])).toEqual([["user", wakeShown("12:22 PM", [
      `The last of what was said in this thread:\n\n${said("User", "12:01 PM", "tell me a story in parts")}\n\n${said("you", "12:01 PM", "reply to: tell me a story in parts")}\n\n${said("User", "12:12 PM", "wait, what is the fox called?")}\n\n${said("you", "12:12 PM", "reply to: wait, what is the fox called?")}`,
      "[Your last wake here was stopped for User's message at Friday 2026-10-30 · 12:12 PM, after 1 round, before it had finished. Nothing from it was sent to User. The last thing it wrote: \"Let me look.\" Whatever it had already changed with its tools is still in place.]",
      wroteLast("9 minutes ago", 'your home thread "main"'),
    ], [FIRED])]]);
    expect((await thread("ring")).at(-1)?.content).toBe("Part one: Rue came to the gate.");
    await runtime.triggers.tick();
    expect(await firedOf(runtime, "after")).toBe(1);
    at(40);
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(3);
  }, withTriggers);
});

test("a wake's working goes to the wakes thread for the user, and a reply in the thread it ran in and the request rebuilt from disk are sent how it opened, the line and its message, while a later wake there starts fresh", async () => {
  await withCharacter(async ({ runtime, script, data, say, thread }) => {
    await runtime.registry.createThread("ada", "ring");
    await say("hello");
    at(1);
    await say("tell me a story in parts", "ring");
    script.aside = "Let me find my place.";
    script.again = 1;
    script.sends = "Part one: the fox came to the gate."; script.closing = "Told part one.";
    await wakesInRing(runtime, 11);

    const first = wakeText("12:11 PM", [RING_FIRED("12:11 PM")]);
    expect(stored(await thread("ring")).slice(2)).toEqual([
      ["user", "autonomous", wakeSeenLater(RING_FIRED("12:11 PM"))],
      ["system", "autonomous", 'This wake\'s working is in "Wakes": 3 tool calls.'],
      ["assistant", "autonomous", "Part one: the fox came to the gate."],
    ]);
    expect(stored(await thread("wakes"))).toEqual([
      ["user", "autonomous", first.replace("[wake]", '[wake in "ring"]')],
      ["assistant", "", "Let me find my place."],
      ["user", "", "<SOUL.md>"],
      ["assistant", "", ""],
      ["user", "", "<SOUL.md>"],
      ["assistant", "", 'Told part one.'],
    ]);
    expect((await thread("wakes")).at(-1)?.content_blocks.map((block) => block.type)).toEqual(["thinking", "text"]);
    const firstSeen: [role: string, text: string][] = [
      ["user", "tell me a story in parts"],
      ["assistant", "reply to: tell me a story in parts"],
      ["user", wakeSeenLater(RING_FIRED("12:11 PM"))],
      ["system", '[Your working in this wake is in your thread "wakes", not here: 3 tool calls.]'],
      ["user", "[wake · Friday 2026-10-30 · 12:11 PM]"],
      ["assistant", "Part one: the fox came to the gate."],
    ];

    script.wakes.length = 0;
    script.aside = undefined;
    script.sends = undefined; script.closing = "Nothing to add yet.";
    await wakesInRing(runtime, 12);
    const second = wakeText("12:12 PM", [RING_FIRED("12:12 PM")]);
    const shownSecond = wakeShown("12:12 PM", [
      "Nothing has been said in this thread since your last wake here.",
      wroteLast("11 minutes ago"),
    ], [RING_FIRED("12:12 PM")]);
    expect(turnsOf(script.wakes[0])).toEqual([["user", shownSecond]]);
    expect(turnsOf(script.wakes[1])).toEqual([
      ["user", shownSecond],
      ["assistant", "<tool_use>"],
      ["user", "<tool_result>"],
    ]);

    at(13);
    await say("and then?", "ring");
    const bothSeen: [role: string, text: string][] = [
      ...firstSeen,
      ["user", wakeSeenLater(RING_FIRED("12:12 PM"))],
      ["system", '[Your working in this wake is in your thread "wakes", not here: 1 tool call.]'],
      ["user", "and then?"],
    ];
    expect(turnsOf(script.replies.at(-1))).toEqual(bothSeen);
    expect((await thread("ring")).filter(isWakeOpener).map((message) => [message.content, message.shown_later])).toEqual([
      [wakeSeenLater(RING_FIRED("12:11 PM")), undefined],
      [wakeSeenLater(RING_FIRED("12:12 PM")), undefined],
    ]);
    expect((await thread("wakes")).filter(isWakeOpener).map((message) => [message.content, message.shown_later])).toEqual([
      [first.replace("[wake]", '[wake in "ring"]'), undefined],
      [second.replace("[wake]", '[wake in "ring"]'), undefined],
    ]);
    expect((await thread("ring")).filter((message) => message.content_blocks.some((block) => block.type === "tool_use"))).toHaveLength(0);
    expect((await thread("wakes")).filter((message) => message.content_blocks.some((block) => block.type === "tool_use"))).toHaveLength(3);

    const answered: [role: string, text: string][] = [...bothSeen, ["assistant", "reply to: and then?"]];
    const rebuilt = await rebuildRequestFromDisk("ada", data, runtime.config, { ...NO_MCP, thread: "ring" });
    expect(turnsOf(rebuilt?.request)).toEqual(answered);

    markThreadRead(data, "ada", "ring", T0 + 14 * MINUTE);
    await compactByHand(runtime, "ring");
    expect(await thread("ring")).toEqual([]);
  }, keepNothing);
});

test("a wake's working doesn't count towards its thread's size, which it isn't kept in, however much the wake wrote or ended on, and the wakes thread is trimmed once its working fills it", async () => {
  const aLot = "the lamp ".repeat(80_000);
  await withCharacter(async ({ runtime, script, say, thread, command }) => {
    await runtime.registry.createThread("ada", "ring");
    await say("hello");
    at(1);
    await say("tell me a story in parts", "ring");
    script.aside = aLot;
    script.sends = undefined; script.closing = "Told part one.";
    await wakesInRing(runtime, 11);
    at(12);
    await say("and then?", "ring");
    expect((await thread("ring")).map((message) => message.content.length > 100_000 ? "a lot" : message.role)).toEqual([
      "user", "assistant", "user", "system", "user", "assistant",
    ]);
    expect((await thread("wakes")).map((message) => message.content.length > 100_000 ? "a lot" : message.role)).toEqual([
      "user", "a lot", "user", "assistant",
    ]);
    const status = await command("status", {}, "ring");
    expect(status.type === "command_output" ? (status.data as { context_tokens: number }).context_tokens : undefined).toBeLessThan(1000);

    script.aside = undefined;
    script.closing = aLot;
    await wakesInRing(runtime, 23);
    expect((await thread("ring")).map((message) => message.content.length > 100_000 ? "a lot" : message.role)).toEqual([
      "user", "assistant", "user", "system", "user", "assistant", "user", "system",
    ]);
    expect((await thread("wakes")).map((message) => message.content.length > 100_000 ? "a lot" : message.role)).toEqual([
      "user", "assistant", "user", "a lot",
    ]);
    const after = await command("status", {}, "ring");
    expect(after.type === "command_output" ? (after.data as { context_tokens: number }).context_tokens : undefined).toBeLessThan(1000);
  }, (app) => {
    app.compaction.keep_recent_turns = 0;
  });

  const compactions = (data: string): number => archivedIn(data, "ring");
  await withCharacter(async ({ runtime, script, data, say }) => {
    await runtime.registry.createThread("ada", "ring", { compaction: true });
    await say("hello");
    at(1);
    await say("tell me a story in parts", "ring");
    script.aside = aLot;
    script.sends = undefined; script.closing = "Told part one.";
    await wakesInRing(runtime, 11);
    await stopBackgroundCompactions(data);
    expect(compactions(data)).toBe(0);

    script.aside = undefined;
    script.closing = aLot;
    await wakesInRing(runtime, 12);
    await stopBackgroundCompactions(data);
    expect(compactions(data)).toBe(0);
  }, (app) => {
    app.compaction.enabled = true;
    app.compaction.keep_recent_turns = 0;
    app.compaction.min_turns = 1;
    app.compaction.max_context_tokens = 100_000;
  });
});

test("a wake waits for the user to have been quiet in its thread for ten minutes, however lately they wrote elsewhere", async () => {
  await withCharacter(async ({ runtime, script, say }) => {
    await runtime.registry.createThread("ada", "ring");
    await say("hello");
    at(5);
    await say("one more thing", "ring");
    script.sends = undefined; script.closing = "Done.";
    expect(runtime.autonomy.wakeFor("ada", { name: "show", reason: "Tell the next part.", at: T0 + 6 * MINUTE, thread: "ring" })).toBe("queued");
    at(14);
    await say("is the lamp lit?");
    await runtime.autonomy.runDue();
    at(14.999);
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(0);
    at(15);
    await runtime.autonomy.runDue();
    expect(script.wakes.map((request) => request.context?.thread)).toEqual(["ring", "ring"]);
    expect(turnsOf(script.wakes[0])).toEqual([["user", wakeShown("12:15 PM", [
      `The last of what was said in this thread:\n\n${said("User", "12:05 PM", "one more thing")}\n\n${said("you", "12:05 PM", "reply to: one more thing")}`,
      wroteLast("a minute ago", 'your home thread "main"'),
    ], ['[Your trigger "show" fired at Friday 2026-10-30 · 12:06 PM: Tell the next part.]'])]]);
  }, withTriggers);
});

test("a wake in a thread takes in what fires for that thread while it runs, leaves the rest to their own turns, and carries all of it when the user interrupts", async () => {
  await withCharacter(async ({ runtime, script, say, thread }) => {
    const zone = hostZone();
    const fired = (name: string, minutes: number, where?: string) => ({ name, reason: `${name} is due`, at: T0 + minutes * MINUTE, ...(where === undefined ? {} : { thread: where }) });
    const where = (): (string | undefined)[] => script.wakes.map((request) => request.context?.thread);
    await runtime.registry.createThread("ada", "ring");
    await runtime.registry.createThread("ada", "garden");
    await runtime.registry.createThread("ada", "study");
    await say("hello");
    script.sends = undefined; script.closing = "Done.";

    let held = hold();
    script.beatHeld = held;
    script.again = 1;
    at(10);
    expect(runtime.autonomy.wakeFor("ada", fired("show", 9, "ring"))).toBe("queued");
    expect(runtime.autonomy.wakeFor("ada", fired("show", 10, "ring"))).toBe("queued");
    let waking = runtime.autonomy.runDue();
    await held.started.promise;
    expect(turnsOf(script.wakes[0])).toEqual([["user", wakeShown("12:10 PM", ["Nothing has been said in this thread yet.", wroteLast("10 minutes ago", 'your home thread "main"')], [required(triggerFiredNote(new Texts(), fired("show", 10), zone))])]]);
    at(11);
    expect(runtime.autonomy.wakeFor("ada", fired("encore", 11, "ring"))).toBe("handed");
    expect(runtime.autonomy.wakeFor("ada", fired("lamp", 11))).toBe("queued");
    expect(runtime.autonomy.wakeFor("ada", fired("beans", 11, "garden"))).toBe("queued");
    await say("is the lamp lit?", "study");
    held.release.resolve();
    await waking;
    expect(where()).toEqual(["ring", "ring", "ring"]);
    expect(textOf(script.wakes[1] as SidecarRequest)).toEndWith(
      `${required(triggerFiredNote(new Texts(), fired("encore", 11), zone))}\n\n[User has just written to you, at Friday 2026-10-30 · 12:11 PM, while this wake is running. Another turn of you is answering them, and it knows this wake is running.]`,
    );
    expect(textOf(script.replies.at(-1) as SidecarRequest)).toEndWith(
      `[A wake of yours in "ring" has been running since Friday 2026-10-30 · 12:10 PM. It can't see this conversation. It is only told that a message arrived.]\nis the lamp lit?`,
    );
    expect((await thread("ring")).some((message) => message.content.includes("Shore stopped it"))).toBe(false);

    at(12);
    await runtime.autonomy.runDue();
    expect(where().slice(3)).toEqual(["main", "main", "garden", "garden"]);
    expect(textOf(script.wakes[3] as SidecarRequest)).toContain(required(triggerFiredNote(new Texts(), fired("lamp", 11), zone)));
    expect(textOf(script.wakes[3] as SidecarRequest)).not.toContain("beans");
    expect(setOffBy(turnsOf(script.wakes[5]).at(-1)?.[1])).toEqual([required(triggerFiredNote(new Texts(), fired("beans", 11), zone))]);

    script.wakes.length = 0;
    held = hold();
    script.beatHeld = held;
    script.again = 2;
    at(40);
    expect(runtime.autonomy.wakeFor("ada", fired("show", 40, "ring"))).toBe("queued");
    waking = runtime.autonomy.runDue();
    await held.started.promise;
    at(41);
    expect(runtime.autonomy.wakeFor("ada", fired("encore", 41, "ring"))).toBe("handed");
    expect(runtime.autonomy.requestWake("ada", { ...fired("", 41, "ring"), from: "main" }, false)).toEqual({ kind: "queued", replaced: undefined });
    const asking = say("wait", "ring");
    held.release.resolve();
    await waking;
    await asking;
    expect(where()).toEqual(["ring"]);
    script.again = 0;

    at(45);
    expect(runtime.autonomy.wakeFor("ada", fired("show", 45, "ring"))).toBe("queued");
    at(50.999);
    await runtime.autonomy.runDue();
    expect(where()).toEqual(["ring"]);
    at(51);
    await runtime.autonomy.runDue();
    expect(where()).toEqual(["ring", "ring", "ring"]);
    const pickUp = turnsOf(script.wakes[1]).at(-1)?.[1] ?? "";
    expect(turnsOf(script.wakes[1])).toHaveLength(1);
    expect(pickUp).toContain("[Your last wake here was stopped for User's message at Friday 2026-10-30 · 12:41 PM, after 1 round, before it had finished.");
    expect(setOffBy(pickUp)).toEqual([
      '[You asked for this wake from "main" at Friday 2026-10-30 · 12:41 PM:  is due]',
      required(triggerFiredNote(new Texts(), fired("encore", 41), zone)),
      required(triggerFiredNote(new Texts(), fired("show", 45), zone)),
    ]);
    expect(runtime.autonomy.log("ada", 100).filter((event) => event.kind === "tick_fired").at(-1)?.detail).toBe('Woken in "ring" by trigger "encore", "show" and a hand-off from "main"');
  });
});

test("a wake asked for in a thread where a wake is running waits for that wake to end and starts as a wake of its own, on the limit it asked for, and a second one asked for there meanwhile is refused", async () => {
  await withCharacter(async ({ runtime, script, say }) => {
    const asked = (reason: string, minutes: number, limitMs: number) => ({ name: "", from: "main", reason, at: T0 + minutes * MINUTE, thread: "ring", limitMs });
    const show = (reason: string, minutes: number) => ({ name: "show", reason, at: T0 + minutes * MINUTE, thread: "ring" });
    await runtime.registry.createThread("ada", "ring");
    await say("hello");
    script.sends = undefined; script.closing = "Done.";
    const held = hold();
    script.beatHeld = held;
    at(9);
    expect(runtime.autonomy.wakeFor("ada", show("the early show", 9))).toBe("queued");
    at(10);
    expect(runtime.autonomy.wakeFor("ada", show("the late show", 10))).toBe("queued");
    const waking = runtime.autonomy.runDue();
    await held.started.promise;
    expect(textOf(script.wakes[0] as SidecarRequest)).toContain('[Your trigger "show" fired at Friday 2026-10-30 · 12:10 PM: the late show]');
    expect(textOf(script.wakes[0] as SidecarRequest)).not.toContain("the early show");
    at(11);
    expect(runtime.autonomy.requestWake("ada", asked("carry on with the first plan", 11, 90 * MINUTE), false)).toEqual({ kind: "queued", replaced: undefined });
    at(12);
    expect(runtime.autonomy.requestWake("ada", asked("carry on with the second plan", 12, 45 * MINUTE), false)).toEqual({ kind: "waiting", waiting: asked("carry on with the first plan", 11, 90 * MINUTE) });
    held.release.resolve();
    await waking;
    expect(script.wakes).toHaveLength(2);
    expect(script.wakes.map(textOf).join("\n")).not.toContain("You asked for this wake");

    at(13);
    await runtime.autonomy.runDue();
    expect(script.wakes.map((request) => request.context?.thread)).toEqual(["ring", "ring", "ring", "ring"]);
    const opener = turnsOf(script.wakes[2]).at(-1)?.[1] ?? "";
    expect(opener).toStartWith("[wake]\n\nNothing has been said in this thread since your last wake here.\n\n");
    expect(setOffBy(opener)).toEqual(['[You asked for this wake from "main" at Friday 2026-10-30 · 12:11 PM: carry on with the first plan]']);
    expect(opener).toContain("A wake here can run for up to 90 minutes.");
  });
});

test("a wake in a side thread reads that thread's files afresh, unless the user has just been writing there, and a wake in the home thread leaves its prompt as it was", async () => {
  await withCharacter(async ({ runtime, script, workspace, say }) => {
    const systemOf = (request: SidecarRequest | undefined): string => (request?.system ?? []).map((block) => block.text).join("\n");
    const wake = async (minute: number, thread: string): Promise<string> => {
      script.wakes.length = 0;
      runtime.autonomy.wakeFor("ada", { name: "show", reason: "r", at: T0 + minute * MINUTE, thread });
      at(minute);
      await runtime.autonomy.runDue();
      return systemOf(script.wakes.find((request) => request.context?.thread === thread));
    };
    await mkdir(join(workspace, "notes"), { recursive: true });
    await writeFile(join(workspace, "notes", "ring.md"), "the fox is at the gate");
    await runtime.registry.createThread("ada", "ring", { pins: ["notes/ring.md"] });
    await say("hello");
    script.sends = undefined; script.closing = "Done.";

    expect(await wake(1, "ring")).toContain("the fox is at the gate");
    await writeFile(join(workspace, "notes", "ring.md"), "the fox is in the yard");
    expect(await wake(2, "ring"), "no one has written there, so nothing of its conversation is cached").toContain("the fox is in the yard");

    at(10);
    await say("how is the fox?", "ring");
    await writeFile(join(workspace, "notes", "ring.md"), "the fox is asleep");
    const warm = await wake(69.9, "ring");
    expect(warm).toContain("the fox is in the yard");
    expect(warm).not.toContain("asleep");
    expect(await wake(70, "ring"), "an hour after they last wrote there").toContain("the fox is asleep");

    await writeFile(join(workspace, "SOUL.md"), "Ada, older now");
    const home = await wake(300, "main");
    expect(home).toContain("Ada");
    expect(home).not.toContain("older now");
  }, (app) => {
    app.triggers.max_idle_wakes = 10;
  });
});

test("the message a wake sends in a side thread is announced, and deleting it puts back the files that wake changed", async () => {
  await withCharacter(async ({ runtime, script, workspace, say, thread, command }) => {
    await runtime.registry.createThread("ada", "ring");
    await say("hello");
    const announced: unknown[][] = [];
    runtime.notifier.notify = (...told) => { announced.push(told); };
    script.beatTool = { name: "bash", input: { command: "printf 'part one' > story.md" } };
    script.sends = "Part one is written."; script.closing = "Wrote it down.";
    runtime.autonomy.wakeFor("ada", { name: "show", reason: "r", at: T0 + 20 * MINUTE, thread: "ring" });
    at(20);
    await runtime.autonomy.runDue();
    expect(announced).toEqual([["autonomous_message", "Shore - ada", "Part one is written.", undefined]]);
    expect(await Bun.file(join(workspace, "story.md")).text()).toBe("part one");

    const sent = (await thread("ring")).at(-1);
    expect(sent?.content).toBe("Part one is written.");
    await command("delete", { refs: sent?.msg_id }, "ring");
    expect(existsSync(join(workspace, "story.md"))).toBe(false);
  }, (app) => { app.tools.enabled = [...app.tools.enabled, "bash"]; });
});

function wakeLines(data: string): { kind: string; detail: string; wake: string | null }[] {
  return withStorage(data, (db) => (db.query("SELECT content, event_key FROM events WHERE character = 'ada' AND kind = 'wake' ORDER BY id").all() as { content: Uint8Array; event_key: string | null }[])
    .map((row) => ({ ...required(decodeEvent(unpack(row.content))), wake: row.event_key })).map(({ kind, detail, wake }) => ({ kind, detail, wake })));
}

async function readable(runtime: ShoreRuntime, data: string): Promise<string[]> {
  await runtime.historyIndex.reconcileAll();
  const db = new Database(historyIndexPath(join(dirname(data), "cache"), "ada"), { readonly: true });
  try {
    return (db.query("SELECT detail FROM wake_events ORDER BY id").all() as { detail: string }[]).map((row) => row.detail);
  } finally {
    db.close();
  }
}

test("deleting a wake from the wakes thread takes everything it wrote out of the thread it ran in, puts back the files it changed, and the next wake there opens as if it never ran", async () => {
  await withCharacter(async ({ runtime, script, workspace, data, say, wakeNow, thread, command }) => {
    await say("the keeper's name is Mara");
    at(10);
    await wakeNow();
    at(20);
    await say("she keeps a cat too");
    const before = { main: structuredClone(await thread("main")), wakes: structuredClone(await thread("wakes")) };
    script.beatTool = { name: "bash", input: { command: "printf 'Pip' > cat.md" } };
    script.sends = "The cat is called Pip.";
    at(30);
    await wakeNow();
    expect(await Bun.file(join(workspace, "cat.md")).text()).toBe("Pip");
    expect(wakeRecord(join(data, "ada"), "main")).toEqual({ through: T0 + 30 * MINUTE });
    const ours = { at: new Date(T0 + 30 * MINUTE).toISOString(), thread: "main" };
    expect((await thread("main")).slice(before.main.length).map((message) => message.wake)).toEqual([ours, ours, ours]);
    expect((await thread("wakes")).slice(before.wakes.length).map((message) => message.wake)).toEqual([ours, ours, ours, ours]);
    const earlier = `main ${new Date(T0 + 10 * MINUTE).toISOString()}`;
    const theirs = wakeLines(data).filter((line) => line.wake === `main ${ours.at}`);
    expect(theirs.map((line) => line.kind)).toEqual(["tick_fired", "tool_use", "tool_use", "message_sent"]);
    expect(theirs.at(-1)?.detail).toBe("Autonomous message sent: The cat is called Pip.");
    expect(wakeLines(data).filter((line) => line.wake === earlier).map((line) => line.kind)).toEqual(["tick_fired", "tool_use", "tool_use", "message_sent"]);
    expect(await readable(runtime, data)).toContain("Autonomous message sent: The cat is called Pip.");

    const opening = (await thread("wakes")).filter(isWakeOpener).at(-1);
    const deleted = await command("delete_wake", { ref: required(opening).msg_id }, "wakes");
    expect(deleted).toMatchObject({ type: "command_output", data: { threads: [
      { thread: "main", deleted: [expect.any(String), expect.any(String), expect.any(String)], workspace: { restored: ["cat.md"] } },
      { thread: "wakes", deleted: [required(opening).msg_id, expect.any(String), expect.any(String), expect.any(String)] },
    ] } });
    expect(await thread("main")).toEqual(before.main);
    expect(await thread("wakes")).toEqual(before.wakes);
    expect(existsSync(join(workspace, "cat.md"))).toBe(false);
    expect(wakeRecord(join(data, "ada"), "main")).toEqual({ through: T0 + 10 * MINUTE });
    expect(wakeLines(data).filter((line) => line.wake === `main ${ours.at}` || line.detail.includes("Pip"))).toEqual([]);
    expect(wakeLines(data).filter((line) => line.wake === earlier).map((line) => line.kind)).toEqual(["tick_fired", "tool_use", "tool_use", "message_sent"]);
    expect((await readable(runtime, data)).filter((detail) => detail.includes("Pip") || detail.includes("cat.md"))).toEqual([]);

    script.wakes.length = 0;
    script.sends = undefined;
    at(40);
    await wakeNow();
    const next = textOf(required(script.wakes[0]));
    expect(next).toStartWith("[wake]\n\nWhat was said in this thread since your last wake here:\n\n");
    expect(next).toContain("she keeps a cat too");
    expect(next).not.toContain("Pip");
  }, (app) => { app.tools.enabled = [...app.tools.enabled, "bash"]; });
});

test("a wake from before wakes were marked is deleted from the wakes thread out of the thread its opening names, from its opening up to the user's next message", async () => {
  await withCharacter(async ({ runtime, data, say, wakeNow, thread, command }) => {
    await say("hello");
    const before = structuredClone(await thread("main"));
    at(10);
    await wakeNow();
    for (const id of ["main", "wakes"]) {
      writeConversation(conversationOf(data, "ada", id), serializeMessages((await thread(id)).map(({ wake: _marked, ...unmarked }) => unmarked)));
      await (await runtime.registry.getOrCreate("ada", id)).reload();
    }
    expect([...await thread("main"), ...await thread("wakes")].filter((message) => message.wake !== undefined)).toEqual([]);
    const opening = required((await thread("wakes")).filter(isWakeOpener).at(-1));
    expect(await command("delete_wake", { ref: opening.msg_id }, "wakes")).toMatchObject({ type: "command_output", data: { threads: [
      { thread: "main", deleted: [expect.any(String), expect.any(String), expect.any(String)] },
      { thread: "wakes", deleted: [opening.msg_id, expect.any(String), expect.any(String), expect.any(String)] },
    ] } });
    expect([(await thread("main")).map((message) => message.msg_id), await thread("wakes")]).toEqual([before.map((message) => message.msg_id), []]);
  });
});

test("a message another thread sent to where a wake ran, after it and before the user wrote there again, stays when the wake is deleted, and so do the files the wake changed, since a reply after it may rest on them", async () => {
  await withCharacter(async ({ runtime, script, workspace, say, wakeNow, thread, command }) => {
    await runtime.registry.createThread("ada", "garden");
    await say("hello");
    const before = structuredClone(await thread("main"));
    script.beatTool = { name: "bash", input: { command: "printf 'Pip' > cat.md" } };
    at(10);
    await wakeNow();
    script.sends = undefined;
    script.replyTool = shellCall("send_message", { text: "The beans are up.", thread: "main" });
    at(12);
    await say("how are the beans?", "garden");
    const fromGarden = required((await thread("main")).at(-1));
    expect([fromGarden.content, fromGarden.wake]).toEqual(["The beans are up.", undefined]);

    const opening = required((await thread("main")).filter(isWakeOpener).at(-1));
    expect(await command("delete_wake", { ref: opening.msg_id })).toMatchObject({ type: "command_output", data: { threads: [
      { thread: "main", deleted: [opening.msg_id, expect.any(String), expect.any(String)], workspace: { restored: [], skipped: [], kept: "later_turns" } },
      { thread: "wakes", deleted: [expect.any(String), expect.any(String), expect.any(String), expect.any(String)] },
    ] } });
    expect(await thread("main")).toEqual([...before, fromGarden]);
    expect(await Bun.file(join(workspace, "cat.md")).text()).toBe("Pip");
  }, (app) => { app.tools.enabled = [...app.tools.enabled, "bash"]; });
});

test("deleting from the wakes thread a wake that ran in a thread archived since takes it from the wakes thread and says where it ran, since its part there is in that thread's archive", async () => {
  await withCharacter(async ({ runtime, say, wakeNow, thread, command }) => {
    await runtime.registry.createThread("ada", "garden");
    await say("hello");
    at(10);
    await wakeNow();
    expect(await command("thread_home", { name: "garden" })).toMatchObject({ type: "command_output" });
    expect(await command("archive_thread", { name: "main" })).toMatchObject({ type: "command_output" });
    const opening = required((await thread("wakes")).filter(isWakeOpener).at(-1));
    expect(await command("delete_wake", { ref: opening.msg_id }, "wakes")).toMatchObject({ type: "command_output", data: {
      threads: [{ thread: "wakes", deleted: [opening.msg_id, expect.any(String), expect.any(String), expect.any(String)] }],
      archived: "main",
    } });
    expect(await thread("wakes")).toEqual([]);
    expect(runtime.registry.listThreads("ada").find((record) => record.id === "main")?.archived).toBeDefined();
  });
});

test("deleting a wake that failed from the thread it ran in takes its working too, and the next wake there isn't told how it ended", async () => {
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
    const failed = (await thread("main")).at(-1);
    expect(failed?.content).toStartWith("[This wake failed here");
    expect(await command("delete_wake", { ref: required(failed).msg_id })).toMatchObject({ type: "command_output", data: { threads: [
      { thread: "main", deleted: [expect.any(String), required(failed).msg_id] },
      { thread: "wakes", deleted: [expect.any(String), expect.any(String)] },
    ] } });
    expect([(await thread("main")).map((message) => message.content), await thread("wakes")]).toEqual([["hello", "reply to: hello"], []]);

    script.wakes.length = 0;
    at(20);
    await wakeNow();
    const next = textOf(required(script.wakes[0]));
    expect(next).toStartWith("[wake]\n\nThe last of what was said in this thread:\n\n");
    expect(next).not.toContain("Your last wake here");
    expect(next).not.toContain("overloaded");
  });
});
