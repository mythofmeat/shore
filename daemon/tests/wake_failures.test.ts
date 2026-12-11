import { Database } from "bun:sqlite";
import { afterAll, afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { chatLogRows } from "./support/chat_logs.ts";
import { printed, shellCall } from "./support/self.ts";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { isWakeOpener } from "../src/engine/threads.ts";
import type { ThreadListing } from "../src/protocol/operations.ts";
import type { Message } from "../src/engine/types.ts";
import { shoreLog } from "../src/log.ts";
import * as execute from "../src/tools/execute.ts";
import { restoreTestEnv } from "./support/env.ts";
import { rejectionOf } from "./support/outcome.ts";
import { required } from "../src/util/required.ts";
import { MINUTE, T0, at, byHand, compactByHand, handOff, hold, lastToolResult, stored, turnsOf, withCharacter } from "./support/wakes.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

test("the ledger records which schedules set off each of a wake's calls, a wake started by hand has none, and usage can be grouped by schedule", async () => {
  await withCharacter(async ({ runtime, data, say, wakeNow, command }) => {
    await say("hello");
    at(20);
    runtime.autonomy.wakeFor("ada", { name: "tide-table", reason: "the tide is out", at: T0 + 19 * MINUTE, file: "tide-table.md" });
    runtime.autonomy.wakeFor("ada", { name: "lamp", reason: "the lamp is low", at: T0 + 20 * MINUTE, file: "lamp.md" });
    runtime.autonomy.wakeFor("ada", { name: "lamp", reason: "the lamp is lower", at: T0 + 20 * MINUTE, file: "lamp.md" });
    await runtime.autonomy.runDue();
    at(200);
    await wakeNow();

    const ledger = new Database(join(data, "shore.db"), { readonly: true });
    try {
      expect(ledger.query("SELECT call_type, wake_trigger FROM calls ORDER BY id").values()).toEqual([
        ["message", null],
        ["wake", "tide-table, lamp"], ["wake_tool_loop", "tide-table, lamp"],
        ["wake", null], ["wake_tool_loop", null],
      ]);
    } finally {
      ledger.close();
    }
    const grouped = await command("usage", { group_by: "trigger" });
    if (grouped.type !== "command_output") throw new Error(`usage answered ${grouped.type}`);
    const report = grouped.data as { mode: string; dimension: string; summary: { group: string; call_count: number }[] };
    expect([report.mode, report.dimension, Object.fromEntries(report.summary.map((row) => [row.group, row.call_count]))]).toEqual(["summary_by", "trigger", { none: 3, "tide-table, lamp": 2 }]);
  });
});

test("a wake on a model that thinks through its reasoning effort is booked as thinking in each of its rounds, as a reply is, and as a call in the background", async () => {
  await withCharacter(async ({ runtime, script, data, say, wakeNow }) => {
    required(runtime.config.models.chat.get("chat.fixture")).reasoningEffort = "high";
    await say("hello");
    at(20);
    await wakeNow();

    const ledger = new Database(join(data, "shore.db"), { readonly: true });
    try {
      expect(ledger.query("SELECT call_type, thinking_enabled FROM calls ORDER BY id").values()).toEqual([
        ["message", 1], ["wake", 1], ["wake_tool_loop", 1],
      ]);
    } finally {
      ledger.close();
    }
    expect(script.wakes.map((request) => request.context?.foreground)).toEqual([false, false]);
  });
});

test("each round of a wake is kept for the trace of what wakes thought and did", async () => {
  await withCharacter(async ({ runtime, say, wakeNow }) => {
    await say("hello");
    at(1);
    await wakeNow();
    const kept = runtime.callStore?.queryTranscripts("wake", "ada", 100).map((row) => [row.call_type, row.iteration, row.finish_reason]);
    expect(kept?.reverse()).toEqual([
      ["wake", 0, "tool_use"],
      ["wake_tool_loop", 1, "end_turn"],
    ]);
  });
});

test("the log shows each tool a wake called with the start of what came back", async () => {
  await withCharacter(async ({ runtime, script, workspace, say, wakeNow }) => {
    await writeFile(join(workspace, "tides.md"), "high water ".repeat(40));
    await say("hello");
    script.sends = undefined;
    script.beatTool = { name: "read", input: { file_path: "tides.md" } };
    at(1);
    await wakeNow();
    const called = runtime.autonomy.log("ada", 100).filter((event) => event.kind === "tool_use").map((event) => event.detail);
    expect(called).toHaveLength(1);
    expect(called[0]).toMatch(/^Tool: read → .*…$/);
    expect(called[0]).toContain(workspace.slice(0, 40));
    expect(Buffer.byteLength(called[0] ?? "")).toBe(Buffer.byteLength("Tool: read → …") + 80);
  });
});

test("a wake whose model call ends in an error is logged as failed on that round, with the reason the provider gave", async () => {
  await withCharacter(async ({ runtime, script, say, wakeNow }) => {
    await say("hello");
    script.finishes = ["error"];
    at(1);
    await wakeNow();

    expect(script.wakes).toHaveLength(2);
    expect(runtime.autonomy.log("ada", 100).filter((event) => event.kind === "call_failed").map((event) => event.detail)).toEqual([
      "Model call failed on round 1 — Wake generation ended with error",
    ]);
  });
});

test("a wake's message with a picture Shore can't find is refused as it is sent, with the picture's name, and nothing is posted or asked for again", async () => {
  await withCharacter(async ({ runtime, script, say, wakeNow, thread }) => {
    script.sends = "The lamp tonight\n![[missing.png]]"; script.closing = "Done.";
    await say("hello");
    at(1);
    await wakeNow();

    expect(script.wakes).toHaveLength(2);
    const refused = (await thread("wakes")).flatMap((message) => message.content_blocks).flatMap((block) => block.type === "tool_result" && block.is_error === true && typeof block.content === "string" ? [block.content] : []);
    expect(refused).toHaveLength(1);
    expect(printed(refused[0])).toStartWith("io: not sent: these pictures in it could not be sent:\n- ![[missing.png]]: ");
    expect(refused[0]).toEndWith("\nSend it again with the names fixed.");
    expect((await thread("main")).filter((message) => message.role === "assistant" && message.origin === "autonomous")).toEqual([]);
    expect(runtime.autonomy.log("ada", 100).map((event) => [event.kind, event.detail]).at(-1)).toEqual(["message_skipped", "Wake completed — no message sent"]);
  });
});

test("a wake whose tool call breaks off leaves its working with an answer to that call and a line saying it failed, its thread as it was, and the log says what went wrong", async () => {
  await withCharacter(async ({ runtime, script, say, thread, wakeNow }) => {
    await say("hello");
    script.sends = undefined;
    const broken = spyOn(execute, "runToolUse").mockRejectedValueOnce(new Error("the tool runner broke"));
    try {
      at(1);
      await wakeNow();
    } finally {
      broken.mockRestore();
    }
    expect(script.wakes).toHaveLength(1);
    const shape = (messages: readonly Message[]): unknown[] => messages.map((message) => [message.role, message.content_blocks.map((block) => block.type === "tool_result" ? [block.type, block.is_error, block.content] : block.type)]);
    expect(stored(await thread("main"))).toEqual([["user", "", "hello"], ["assistant", "", "reply to: hello"]]);
    expect(shape(await thread("wakes"))).toEqual([
      ["user", ["text"]],
      ["assistant", ["tool_use"]],
      ["user", [["tool_result", true, "The wake ended before this tool returned a result."]]],
      ["system", ["text"]],
    ]);
    expect((await thread("wakes")).at(-1)).toMatchObject({ origin: "autonomous", content: '[This wake failed here, before it had finished, with this error: "the tool runner broke".]' });
    expect(runtime.autonomy.log("ada", 100).map((event) => [event.kind, event.detail]).slice(-2)).toEqual([
      ["tick_fired", 'Woken in "main" by a start by hand'],
      ["call_failed", "Model call failed on round 0 — the tool runner broke"],
    ]);
  });
});

test("a wake whose thread the user edits while it runs goes on, and what it sent is posted there after the edit", async () => {
  await withCharacter(async ({ runtime, script, say, thread, command }) => {
    await runtime.registry.createThread("ada", "ring");
    await say("hello");
    at(1);
    await say("tell me a story in parts", "ring");
    const asked = (await thread("ring"))[0];
    const held = hold();
    script.beatHeld = held;
    script.sends = "Part one."; script.closing = "Told part one.";
    runtime.autonomy.wakeFor("ada", { name: "show", reason: "r", at: T0 + 20 * MINUTE, file: "show.md", thread: "ring" });
    at(20);
    const waking = runtime.autonomy.runDue();
    await held.started.promise;
    expect(await command("delete", { refs: asked?.msg_id }, "ring")).toMatchObject({ type: "command_output" });
    expect(stored(await thread("ring"))).toEqual([["assistant", "", "reply to: tell me a story in parts"]]);
    held.release.resolve();
    await waking;
    expect(script.wakes).toHaveLength(2);
    expect(stored(await thread("ring"))).toEqual([
      ["assistant", "", "reply to: tell me a story in parts"],
      ["assistant", "autonomous", "Part one."],
    ]);
    expect(stored(await thread("wakes")).map(([role]) => role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(runtime.autonomy.log("ada", 100).filter((event) => event.kind !== "tool_use").map((event) => [event.kind, event.detail]).slice(-2)).toEqual([
      ["tick_fired", 'Woken in "ring" by trigger "show"'],
      ["message_sent", "Autonomous message sent: Part one."],
    ]);
  });
});

test("the wakes thread is for reading: nothing is sent or regenerated there, it is never home or compacted, no wake runs there, the character's list says what it is, and the next wake makes it again once it is archived", async () => {
  await withCharacter(async ({ runtime, script, data, say, regenerate, wakeNow, thread, command }) => {
    await say("hello");
    script.sends = undefined; script.closing = "Done.";
    at(10);
    await wakeNow();
    const listed = await command("list_threads", {});
    expect(listed.type === "command_output" ? (listed.data as ThreadListing).threads.map((view) => [view.id, view.label, view.wakes, view.compaction]) : listed).toEqual([
      ["main", undefined, undefined, true],
      ["wakes", "Wakes", true, false],
    ]);

    const refused = "\"wakes\" is where Shore keeps the working from ada's wakes, so you can read it but not write there. Write to ada in another thread.";
    expect(String(await rejectionOf(say("hi", "wakes")))).toBe(`WakesThreadError: ${refused}`);
    expect(String(await rejectionOf(regenerate("wakes")))).toBe(`WakesThreadError: ${refused}`);
    expect(await command("thread_home", { name: "wakes" })).toMatchObject({ type: "error", message: 'thread "wakes" is where Shore keeps ada\'s working from wakes, so it can\'t be home' });
    expect(await command("thread_compaction", { name: "wakes", compaction: true })).toMatchObject({ type: "error", message: 'thread "wakes" is where Shore keeps ada\'s working from wakes, and it is never compacted' });
    expect(await command("thread_compaction", { name: "wakes", compaction: false })).toMatchObject({ type: "command_output" });
    expect(String(await rejectionOf(compactByHand(runtime, "wakes")))).toBe('CompactionError: "wakes" is where Shore keeps the working from ada\'s wakes. It is only a log, so it is never compacted');
    expect(await command("compact", {}, "wakes")).toMatchObject({ type: "error", code: "invalid_request" });
    expect(runtime.registry.homeThread("ada")).toBe("main");

    script.replyTool = shellCall("wake_in_thread", { thread: "wakes", reason: "Look back." });
    at(11);
    await say("go on");
    expect(lastToolResult(await thread("main"))).toEqual({ text: 'io: "wakes" is where Shore keeps the working from your wakes, so no wake runs there', failed: true });
    expect(await chatLogRows(data, "ada", "SELECT id, label, kind FROM threads")).toEqual([{ id: "main", label: null, kind: "home" }, { id: "wakes", label: "Wakes", kind: "wakes" }]);

    script.wakes.length = 0;
    runtime.autonomy.wakeFor("ada", { name: "look", reason: "r", at: T0 + 30 * MINUTE, file: "look.md", thread: "wakes" });
    at(30);
    await runtime.autonomy.runDue();
    expect(script.wakes).toEqual([]);
    expect(runtime.autonomy.log("ada", 100).map((event) => [event.kind, event.detail]).at(-1)).toEqual(["call_failed", 'Wake skipped: "wakes" keeps the working from wakes']);

    expect(await command("archive_thread", { name: "wakes" })).toMatchObject({ type: "command_output" });
    expect(runtime.registry.listThreads("ada").map((record) => [record.id, record.archived !== undefined])).toEqual([["main", false], ["wakes", true]]);
    expect(runtime.registry.wakesThread("ada")).toBeUndefined();
    at(40);
    await wakeNow();
    expect(runtime.registry.listThreads("ada").map((record) => [record.id, record.archived !== undefined])).toEqual([["main", false], ["wakes", true], ["wakes-2", false]]);
    expect((await thread("wakes-2")).filter(isWakeOpener).map((message) => message.content.split("\n")[0])).toEqual(['[wake in "main"]']);
  }, handOff());
});

test("a character's own thread called wakes is left alone, and Shore keeps the working in one named after it, which the wake is told", async () => {
  await withCharacter(async ({ runtime, script, say, wakeNow, thread }) => {
    await runtime.registry.createThread("ada", "wakes", { label: "Mine" });
    await say("hello");
    at(10);
    await wakeNow();
    expect(runtime.registry.listThreads("ada").map((record) => [record.id, record.label])).toEqual([["main", undefined], ["wakes", "Mine"], ["wakes-2", "Wakes"]]);
    expect(runtime.registry.wakesThread("ada")).toBe("wakes-2");
    expect(await thread("wakes")).toEqual([]);
    expect((await thread("wakes-2")).map((message) => message.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(stored(await thread("main"))).toEqual([["user", "", "hello"], ["assistant", "", "reply to: hello"], ["assistant", "autonomous", "I found the keeper's log."]]);
    expect(turnsOf(script.wakes[0]).at(-1)?.[1]).toContain('Everything you do in it is kept as your working in "wakes-2", the thread Shore keeps for it, where User can read it.');
    await say("hi", "wakes");
    expect((await thread("wakes")).map((message) => message.content)).toEqual(["hi", "reply to: hi"]);
  });
});

test("a wake whose first call fails leaves its thread as it was, its working says how it opened and that it failed with what error, and the next wake there is told", async () => {
  await withCharacter(async ({ runtime, script, say, wakeNow, thread }) => {
    await say("hello");
    script.fails = new Error("overloaded");
    const quiet = spyOn(shoreLog, "error").mockImplementation(() => {});
    try {
      at(10);
      await wakeNow();
    } finally {
      quiet.mockRestore();
    }
    const failed = '[This wake failed here, before it had finished, with this error: "overloaded".]';
    expect(stored(await thread("main"))).toEqual([["user", "", "hello"], ["assistant", "", "reply to: hello"]]);
    expect(stored(await thread("wakes")).map(([role, origin, content]) => [role, origin, role === "system" ? content : ""])).toEqual([["user", "autonomous", ""], ["system", "autonomous", failed]]);
    expect(runtime.autonomy.log("ada", 100).map((event) => event.kind).slice(-2)).toEqual(["tick_fired", "call_failed"]);

    script.wakes.length = 0;
    at(20);
    await wakeNow();
    expect(turnsOf(script.wakes[0]).at(-1)?.[1]).toContain("\n\n[Your last wake here failed at Friday 2026-10-30 · 12:10 PM, after 0 rounds, before it had finished, with this error: \"overloaded\". Nothing from it was sent to User. Whatever it had already changed with its tools is still in place.]\n\n");
  });
});

test("a wake whose working can't be kept still runs to its end and posts what it sent, and the log says why the working is missing", async () => {
  await withCharacter(async ({ runtime, say, wakeNow, thread }) => {
    await say("hello");
    at(10);
    await wakeNow();
    const kept = await runtime.registry.getOrCreate("ada", "wakes");
    const before = kept.messages().length;
    const full = spyOn(kept, "appendMessage").mockRejectedValue(new Error("the disk is full"));
    const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
    let warnings: string[];
    try {
      at(20);
      await wakeNow();
      warnings = warned.mock.calls.map(([line]) => String(line)).filter((line) => line.includes("working"));
    } finally {
      full.mockRestore();
      warned.mockRestore();
    }
    expect(kept.messages()).toHaveLength(before);
    const home = await thread("main");
    expect(stored(home)).toEqual([
      ["user", "", "hello"],
      ["assistant", "", "reply to: hello"],
      ["assistant", "autonomous", "I found the keeper's log."],
      ["assistant", "autonomous", "I found the keeper's log."],
    ]);
    expect(home.at(-1)?.wake).toEqual({ at: new Date(T0 + 20 * MINUTE).toISOString(), thread: "main", set_off: byHand("12:20 PM") });
    expect(warnings).toEqual(Array.from({ length: 4 }, () => 'shore: could not keep a wake\'s working in "wakes": Error: the disk is full'));
  });
});
