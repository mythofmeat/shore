import { afterAll, afterEach, expect, setSystemTime, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { encodeEvent } from "../src/autonomy/wake_log.ts";
import { userWroteNote } from "../src/autonomy/wake_shape.ts";
import { wakeRunningText } from "../src/engine/prompt.ts";
import { markThreadRead, threadActivityNow } from "../src/engine/threads.ts";
import type { SidecarRequest } from "../src/llm/types.ts";
import { stopBackgroundCompactions } from "../src/memory/compaction/background.ts";
import { hostZone } from "../src/ledger/zoned.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { insertEvent, withStorage } from "../src/storage/store.ts";
import { sizedImage } from "./support/sized_image.ts";
import { restoreTestEnv } from "./support/env.ts";
import { required } from "../src/util/required.ts";
import { testTmp } from "./support/tmp.ts";
import { Texts } from "../src/texts/texts.ts";
import { MINUTE, T0, archivedIn, at, byHand, hold, lastToolResult, stored, textOf, times, turnsOf, withCharacter } from "./support/wakes.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

test("a wake started by hand while a reply in home is still generating waits for that reply, then runs in home and posts there", async () => {
  await withCharacter(async ({ runtime, script, say, wakeNow, thread }) => {
    await say("hello");
    const held = { started: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
    script.held = held;
    at(1);
    const replying = say("is the lamp lit?");
    await held.started.promise;

    at(2);
    const ticking = wakeNow();
    await new Promise<void>((resolve) => { setTimeout(resolve, 50); });
    expect(script.wakes).toHaveLength(0);

    at(3);
    held.release.resolve();
    await replying;
    await ticking;

    expect(script.wakes).toHaveLength(2);
    const home = await thread("main");
    expect(home.slice(0, 4).map((message) => [message.role, message.origin ?? "", message.content])).toEqual([
      ["user", "", "hello"],
      ["assistant", "", "reply to: hello"],
      ["user", "", "is the lamp lit?"],
      ["assistant", "", "reply to: is the lamp lit?"],
    ]);
    expect(home.slice(4).map((message) => [message.role, message.origin ?? ""])).toEqual([
      ["user", "autonomous"],
      ["system", "autonomous"],
      ["assistant", "autonomous"],
    ]);
    expect((await thread("main")).at(-1)?.content_blocks).toEqual([{ type: "text", text: "I found the keeper's log." }]);
    expect(runtime.registry.listThreads("ada").map((record) => [record.id, record.label, record.compaction])).toEqual([["main", undefined, true], ["wakes", "Wakes", false]]);
  });
});

test("a wake in home leaves there how it opened, a line saying where its working went and what it sent, its working goes to the wakes thread for the user to read, and the next one starts fresh with only what was said there since", async () => {
  await withCharacter(async ({ script, say, wakeNow, thread, events }) => {
    await say("the keeper's name is Mara");
    at(10);
    await wakeNow();
    const wakesListed = () => events.filter((event) => event.type === "threads_changed" && event.thread === "wakes");
    expect(wakesListed(), "the clients are told of the wakes thread the first wake made").toEqual([{ type: "threads_changed", character: "ada", thread: "wakes" }]);

    const started = byHand("12:10 PM");
    const kept = (await thread("main")).slice(2);
    expect(stored(kept)).toEqual([
      ["user", "autonomous", `[wake]\n\n${started}`],
      ["system", "autonomous", 'This wake\'s working is in "Wakes": 2 tool calls.'],
      ["assistant", "autonomous", "I found the keeper's log."],
    ]);
    expect(kept.map((message) => message.shown_later)).toEqual([
      undefined,
      '[Your working in this wake is in your thread "wakes", not here: 2 tool calls.]',
      undefined,
    ]);
    const working = await thread("wakes");
    expect(working.map((message) => [message.role, message.origin ?? ""])).toEqual([
      ["user", "autonomous"],
      ["assistant", ""],
      ["user", ""],
      ["assistant", ""],
    ]);
    expect(working[0]?.content).toStartWith(`[wake in "main"]\n\n${started}\n\n[Current time: Friday 2026-10-30 · 12:10 PM]\n\n[This is a wake in your thread "main", not a message from `);
    expect(working[0]?.content).not.toContain("the keeper's name is Mara");
    expect(working[3]?.content_blocks).toEqual([
      { type: "thinking", thinking: "She asked about the lamp, so I'll tell her.", signature: "sig-1" },
      { type: "text", text: "Done." },
    ]);
    expect(working[1]?.content_blocks.flatMap((block) => block.type === "tool_use" ? [[block.name, block.input]] : [])).toEqual([
      ["send_message", { text: "I found the keeper's log." }],
      ["read", { file_path: "SOUL.md" }],
    ]);
    expect(working[2]?.content_blocks.flatMap((block) => block.type === "tool_result" ? [block.content] : []).at(0)).toBe("It will be posted in this thread when this wake ends.");
    const first = script.wakes[0] as SidecarRequest;
    expect(first.messages).toHaveLength(1);
    expect(textOf(first)).toStartWith("[wake]\n\nThe last of what was said in this thread:\n\n");
    expect(textOf(first)).toContain("the keeper's name is Mara");

    at(20);
    await say("she keeps a cat too");
    at(30);
    await wakeNow();

    const next = script.wakes.at(-2) as SidecarRequest;
    expect(next.messages).toHaveLength(1);
    expect(textOf(next)).toStartWith("[wake]\n\nWhat was said in this thread since your last wake here:\n\n");
    expect(textOf(next)).toContain("she keeps a cat too");
    expect(textOf(next)).toContain("reply to: she keeps a cat too");
    expect(textOf(next)).not.toContain("the keeper's name is Mara");
    expect(textOf(next)).not.toContain("She asked about the lamp");
    expect(textOf(next)).not.toContain("Done.");
    expect(next.messages.flatMap((message) => message.content).filter((block) => block.type === "tool_use" || block.type === "tool_result")).toEqual([]);
    expect((await thread("main")).filter((message) => message.role === "user" && message.origin === "autonomous")).toHaveLength(2);
    expect(wakesListed(), "the next wake finds it there").toHaveLength(1);
  });
});

test("what Shore puts with each message for the model is saved on it and reaches clients: a reply's notes on what it was sent, and a wake's whole opening on the opener kept with its working", async () => {
  await withCharacter(async ({ script, say, wakeNow, thread, shown }) => {
    await say("the keeper's name is Mara");
    const noon = "[Friday 2026-10-30 · 12:00 PM]";
    expect(turnsOf(script.replies[0])).toEqual([["user", `${noon}\n\nthe keeper's name is Mara`]]);
    expect((await thread("main")).map((message) => message.notes)).toEqual([[{ place: "start", text: noon }], undefined]);
    await shown("main", (message) => message.notes !== undefined);

    at(10);
    await wakeNow();
    const opened = required((await thread("wakes"))[0]);
    const [[, read] = ["", ""]] = turnsOf(script.wakes[0]);
    const woke = "[Friday 2026-10-30 · 12:10 PM]";
    expect(read).toStartWith(`${woke}\n\n[wake]\n\nThe last of what was said in this thread:`);
    expect(read).toContain("the keeper's name is Mara");
    expect(opened.content).not.toContain("the keeper's name is Mara");
    expect(opened.notes).toEqual([{ place: "start", text: woke }, { place: "instead", text: read.slice(woke.length + 2) }]);
    await shown("wakes", (message) => message.notes !== undefined);

    at(20);
    await say("she keeps a cat too");
    expect((await thread("main")).map((message) => message.notes)).toEqual([
      [{ place: "start", text: noon }],
      undefined,
      [{ place: "start", text: woke }],
      [{ place: "instead", text: '[Your working in this wake is in your thread "wakes", not here: 2 tool calls.]' }],
      [{ place: "before", text: "[wake · Friday 2026-10-30 · 12:10 PM]" }],
      [{ place: "start", text: "[Friday 2026-10-30 · 12:20 PM]" }],
      undefined,
    ]);
  }, (app) => { app.chat.user_timestamps = "always"; });
});

test("a wake's chat logs hold what is still in its own thread's conversation, since a wake isn't shown it, while a reply there searches only the other threads", async () => {
  await withCharacter(async ({ script, say, wakeNow, thread }) => {
    await say("the keeper's name is Mara");
    script.replyTool = { name: "chat_logs", input: { action: "search", query: "Mara" } };
    at(1);
    await say("what did I call the keeper?");
    expect(lastToolResult(await thread("main"))?.text).toStartWith("Mara: 0 matches.\nThere is nothing to search yet; this thread's messages in your context aren't searched.");

    script.beatTool = { name: "chat_logs", input: { action: "search", query: "Mara" } };
    at(20);
    await wakeNow();
    expect(lastToolResult(await thread("main"))?.text).toStartWith("Mara: 0 matches.");
    const found = lastToolResult(await thread("wakes"));
    expect(found?.failed).toBe(false);
    expect(found?.text).toContain("the keeper's name is [Mara]");
  }, (app) => { app.tools.enabled.push("chat_logs"); });
});

test("a reply finds what a wake wrote while working only when its search names the wakes thread, where that working is kept", async () => {
  await withCharacter(async ({ script, say, wakeNow, thread }) => {
    await say("hello");
    script.closing = "The cellar key is under the heron stone.";
    at(20);
    await wakeNow();
    script.replyTool = { name: "chat_logs", input: { action: "search", query: "heron" } };
    at(40);
    await say("where did you leave the cellar key?");
    const unasked = lastToolResult(await thread("main"));
    expect([unasked?.failed, String(unasked?.text).split("\n")[0]]).toEqual([false, "heron: 0 matches."]);
    script.replyTool = { name: "chat_logs", input: { action: "search", query: "heron", thread: "wakes" } };
    at(41);
    await say("and while you were working?");
    const found = lastToolResult(await thread("main"));
    expect(found?.failed).toBe(false);
    expect(found?.text).toContain("under the [heron] stone");
  }, (app) => { app.tools.enabled.push("chat_logs"); });
});

test("a call under a tool's old name is answered with the tool it became, stays in the thread as it was made, and the conversation goes on with it", async () => {
  await withCharacter(async ({ script, say, thread }) => {
    await say("hello");
    script.replyTool = { name: "search_chat_logs", input: { query: "Mara" } };
    at(1);
    await say("what did I call the keeper?");
    expect(lastToolResult(await thread("main"))).toEqual({
      text: "The call to search_chat_logs was not run because it is part of the `chat_logs` tool now, which takes an `action`. Nothing was executed and no state changed. Issue the call again with complete, well-formed arguments.",
      failed: true,
    });

    at(2);
    await say("and now?");
    const sent = script.replies.at(-1) as SidecarRequest;
    expect(sent.messages.flatMap((message) => message.content).flatMap((block) => block.type === "tool_use" ? [block.name] : [])).toEqual(["search_chat_logs"]);
    expect(sent.tools?.map((tool) => tool.name)).toEqual(["read", "chat_logs", "send_message"]);
    expect((await thread("main")).at(-1)?.content).toBe("reply to: and now?");
  }, (app) => { app.tools.enabled.push("chat_logs"); });
});

test("a wake sends as many messages as it calls for, each in the thread it names, and one for another thread lands there unread once the wake is over", async () => {
  await withCharacter(async ({ runtime, script, data, emitted, say, wakeNow, thread }) => {
    await runtime.registry.createThread("ada", "garden");
    markThreadRead(data, "ada", "garden", 0);
    await say("hello");
    script.sends = "The lamp is lit.";
    script.beatTool = { name: "send_message", input: { text: "The beans are up.", thread: "garden" } };
    script.closing = "Lit the lamp, looked at the beans.";
    emitted.length = 0;
    at(10);
    await wakeNow();

    expect((await thread("wakes")).flatMap((message) => message.content_blocks).flatMap((block) => block.type === "tool_result" ? [[block.content, block.is_error]] : [])).toEqual([
      ["It will be posted in this thread when this wake ends.", false],
      ['It will be posted in "garden" when this wake ends.', false],
    ]);
    expect(stored((await thread("main")).slice(3))).toEqual([
      ["system", "autonomous", 'This wake\'s working is in "Wakes": 2 tool calls.'],
      ["assistant", "autonomous", "The lamp is lit."],
    ]);
    expect(stored(await thread("garden"))).toEqual([["assistant", "autonomous", "The beans are up."]]);
    expect(emitted.map((each) => [each.thread, each.msg.content])).toEqual([["main", "The lamp is lit."], ["garden", "The beans are up."]]);
    expect(threadActivityNow(data, "ada", "garden")).toMatchObject({ unread: 1 });
    expect(runtime.autonomy.log("ada", 100).filter((event) => event.kind === "message_sent").map((event) => event.detail)).toEqual([
      "Autonomous message sent: The lamp is lit.",
      "Autonomous message sent: The beans are up.",
    ]);

    at(12);
    await say("oh, are they?", "garden");
    expect(turnsOf(script.replies.at(-1))).toEqual([
      ["user", "[wake · Friday 2026-10-30 · 12:10 PM]"],
      ["assistant", "The beans are up."],
      ["user", "oh, are they?"],
    ]);
  });
});

test("a wake's message for a thread that is archived before the wake ends isn't sent, and the log says so", async () => {
  await withCharacter(async ({ runtime, script, say, command }) => {
    await runtime.registry.createThread("ada", "garden");
    await say("hello");
    script.sends = undefined; script.closing = "Done.";
    script.beatTool = { name: "send_message", input: { text: "The beans are up.", thread: "garden" } };
    const end = hold();
    script.endHeld = end;
    at(10);
    const waking = runtime.autonomy.wakeNow("ada") === undefined ? Promise.resolve() : runtime.autonomy.runDue();
    await end.started.promise;
    expect(await command("archive_thread", { name: "garden" })).toMatchObject({ type: "command_output" });
    end.release.resolve();
    await waking;

    expect(runtime.registry.listThreads("ada").map((record) => [record.id, record.archived !== undefined])).toEqual([["main", false], ["garden", true], ["wakes", false]]);
    expect(runtime.autonomy.log("ada", 100).filter((event) => event.kind === "call_failed").map((event) => event.detail)).toEqual([
      'A message for the thread "garden" was not sent: that thread was gone by the time the wake in "main" ended',
    ]);
    expect(runtime.autonomy.log("ada", 100).map((event) => event.kind)).not.toContain("message_sent");
  });
});

test("a wake whose trigger names no thread runs on home's model, and its ending never compacts home, however many wakes home holds or however long its message makes home", async () => {
  await withCharacter(async ({ runtime, data, script, say, wakeNow, thread, command }) => {
    await runtime.registry.setThreadModel("ada", "main", "pinned");
    await say("hello");
    at(10);
    await wakeNow();
    at(20);
    await wakeNow();

    expect(script.wakes.map((request) => [request.model, request.context?.thread])).toEqual([["claude-pinned", "main"], ["claude-pinned", "main"], ["claude-pinned", "main"], ["claude-pinned", "main"]]);
    expect(archivedIn(data)).toBe(0);
    expect((await thread("main")).filter((message) => message.role === "user" && message.origin === "autonomous")).toHaveLength(2);
    expect(await command("compact", { keep_turns: 99 })).toMatchObject({ type: "error", code: "invalid_request", message: "insufficient messages" });
  }, (app) => {
    app.compaction.enabled = true;
    app.compaction.keep_recent_turns = 0;
    app.compaction.min_turns = 1;
    app.compaction.max_turns = 2;
  });

  await withCharacter(async ({ script, data, say, wakeNow, thread }) => {
    await say("hello");
    script.sends = "The keeper's log runs on. ".repeat(400).trim(); script.closing = "Done.";
    at(10);
    await wakeNow();
    await stopBackgroundCompactions(data);

    expect(archivedIn(data)).toBe(0);
    const home = await thread("main");
    expect(home).toHaveLength(5);
    expect(home.slice(0, 2).map((message) => message.content)).toEqual(["hello", "reply to: hello"]);
    expect(home[2]?.content).toStartWith("[wake]");
    expect(home.at(-1)?.content).toStartWith("The keeper's log runs on.");
    expect(home.at(-1)?.content.length).toBeGreaterThan(10_000);
  }, (app) => {
    app.compaction.enabled = true;
    app.compaction.keep_recent_turns = 0;
    app.compaction.min_turns = 1;
    app.compaction.max_turns = 0;
    app.compaction.max_context_tokens = 200;
  });
});

test("wakes keep the reasoning effort set for them on chat's model, and setting it for them never moves chat's", async () => {
  await withCharacter(async ({ script, say, wakeNow, command }) => {
    const effort = async (args: Record<string, unknown>): Promise<void> => {
      expect((await command("set_model_setting", { key: "reasoning_effort", ...args })).type).toBe("command_output");
    };
    const effortOf = (requests: SidecarRequest[]): (string | undefined)[] =>
      [...new Set(requests.map((request) => request.provider_options?.reasoning_effort))];

    await effort({ value: "high" });
    await effort({ value: "low", background_task: "wake" });
    await say("hello");
    await wakeNow();

    expect(effortOf(script.replies)).toEqual(["high"]);
    expect(script.wakes.map((request) => request.model)).toContain("claude-fixture");
    expect(effortOf(script.wakes)).toEqual(["low"]);

    await effort({ value: "max", background_task: "all" });
    script.wakes.length = 0;
    at(10);
    await wakeNow();
    await say("again");

    expect(effortOf(script.wakes)).toEqual(["max"]);
    expect(effortOf(script.replies)).toEqual(["high"]);

    await effort({ value: null, background_task: "wake" });
    script.wakes.length = 0;
    at(20);
    await wakeNow();

    expect(effortOf(script.wakes)).toEqual(["high"]);
  }, (app) => {
    app.compaction.enabled = true;
    app.compaction.keep_recent_turns = 0;
    app.compaction.min_turns = 1;
  });
});

test("a wake's own turn in home notifies nobody and isn't counted as unread there, while the message it sends is", async () => {
  await withCharacter(async ({ data, emitted, say, wakeNow, thread }) => {
    await say("hello");
    at(5);
    await wakeNow();
    markThreadRead(data, "ada", "main", T0 + 6 * MINUTE);

    at(10);
    await wakeNow();
    expect((await thread("main")).filter((message) => message.content.includes("I found the keeper's log.")).map((message) => message.origin)).toEqual(["autonomous", "autonomous"]);
    expect(emitted.map((event) => [event.thread, event.msg.role, event.msg.content])).toEqual([
      ["main", "assistant", "I found the keeper's log."],
      ["main", "assistant", "I found the keeper's log."],
    ]);
    expect(threadActivityNow(data, "ada", "main").unread).toBe(1);
  });
});

test("a picture in the opening of a thread the character starts is on that message, and one that can't be found starts no thread and is named", async () => {
  await withCharacter(async ({ runtime, script, workspace, say, thread }) => {
    await writeFile(join(workspace, "lamp.png"), await sizedImage(8, 8));
    await say("hello");
    script.replyTool = { name: "threads", input: { action: "start", name: "nights", label: "Nights", opening: "The lamp tonight\n![[missing.png]]" } };
    await say("start it");
    const refused = lastToolResult(await thread("main"));
    expect(refused?.failed).toBe(true);
    expect(String(refused?.text)).toStartWith("io: not started: these pictures in the opening could not be sent:\n- ![[missing.png]]: ");
    expect(String(refused?.text)).toEndWith("\nStart it again with the names fixed.");
    expect(runtime.registry.listThreads("ada").map((each) => each.id)).toEqual(["main"]);

    await writeFile(join(workspace, "lamp.md"), "Trim the wick at dusk.\n");
    script.replyTool = { name: "threads", input: { action: "start", name: "nights", label: "Nights", purpose: "Notes on the lamp.", pins: ["lamp.md"], opening: "The lamp tonight\n![[lamp.png]]" } };
    await say("start it again");
    expect(lastToolResult(await thread("main"))?.failed).toBe(false);
    expect(runtime.registry.listThreads("ada").find((each) => each.id === "nights")).toMatchObject({ label: "Nights", purpose: "Notes on the lamp.", pins: ["lamp.md"] });
    expect((await thread("nights")).map((message) => [message.content, message.images])).toEqual([
      ["The lamp tonight\n![[lamp.png]]", [{ path: expect.stringContaining("/sent/") as string, embed: "![[lamp.png]]", name: "lamp.png" }]],
    ]);
  }, (app) => { app.tools.enabled.push("threads"); });
});

test("a picture a wake sends is on the message it posts in home, and one it only mentions is nowhere", async () => {
  await withCharacter(async ({ script, workspace, say, wakeNow, thread }) => {
    await writeFile(join(workspace, "lamp.png"), await sizedImage(8, 8));
    await writeFile(join(workspace, "sketch.png"), await sizedImage(16, 16));
    script.sends = "The lamp tonight\n![[lamp.png]]"; script.closing = "I kept ![[sketch.png]] to myself.";
    await say("hello");
    at(10);
    await wakeNow();

    const delivered = (await thread("main")).at(-1);
    expect(delivered?.content).toBe("The lamp tonight\n![[lamp.png]]");
    expect(delivered?.images).toEqual([{ path: expect.stringContaining("/sent/") as string, embed: "![[lamp.png]]", name: "lamp.png" }]);
    expect((await thread("main")).slice(0, -1).flatMap((message) => message.images)).toEqual([]);
  });
});

test("bare --background tunes wakes on their pinned model", async () => {
  await withCharacter(async ({ command }) => {
    const set = await command("set_model_setting", { key: "reasoning_effort", value: "low", background_task: "all" });
    expect(set).toMatchObject({ type: "command_output", data: { model: "chat.pinned", background_task: "wake" } });
    expect(await command("model_settings", { background_task: "all" })).toMatchObject({ type: "command_output", data: { model: "chat.pinned" } });
    const listed = await command("list_models", {});
    const roles = listed.type === "command_output" ? (listed.data as { roles: { role: string; model: string | null; source: string | null }[] }).roles : [];
    expect(roles.filter((role) => ["wake", "compaction"].includes(role.role))).toEqual([
      { role: "wake", model: "chat.pinned", source: "triggers.model" },
    ]);
  }, (app) => {
    app.triggers.model = "pinned";
  });
});

test("what a wake says at the end is kept only in its working: the next wake in that thread starts without it, and so does a reply there", async () => {
  await withCharacter(async ({ script, say, wakeNow, thread }) => {
    await say("hello");
    script.sends = "I found the keeper's log."; script.closing = "Read the keeper's log up to March.";
    at(10);
    await wakeNow();
    expect((await thread("main")).at(-1)?.content).toBe("I found the keeper's log.");
    expect((await thread("wakes")).at(-1)?.content).toBe("Read the keeper's log up to March.");

    script.wakes.length = 0;
    script.sends = undefined; script.closing = "Done.";
    at(70);
    await wakeNow();
    const next = textOf(script.wakes[0] as SidecarRequest);
    expect(next).toContain(`in this thread.]\n\n${byHand("1:10 PM")}\n\n[Current time: `);
    expect(next).not.toContain("up to March");

    at(80);
    await say("what did you find?");
    expect(textOf(script.replies.at(-1) as SidecarRequest)).not.toContain("up to March");
  });
});

test("a wake is told once, at its next step, that the user wrote in another thread while it was running, whichever thread that was", async () => {
  await withCharacter(async ({ runtime, script, say, wakeNow, thread }) => {
    await runtime.registry.createThread("ada", "garden");
    await runtime.registry.createThread("ada", "study");
    await say("hello");
    at(10);
    await wakeNow();
    expect(script.wakes.map(textOf).join("\n")).not.toContain("has just written to you");

    for (const [minutes, where] of [[20, "study"], [40, "garden"]] as const) {
      script.wakes.length = 0;
      script.again = 1;
      const held = hold();
      script.beatHeld = held;
      at(minutes);
      const ticking = wakeNow();
      await held.started.promise;
      at(minutes + 1);
      await say("are you there?", where);
      at(minutes + 2);
      await say("hello?", where);
      held.release.resolve();
      await ticking;

      const note = required(userWroteNote(new Texts(), T0 + (minutes + 1) * MINUTE, "User", hostZone()));
      expect(script.wakes).toHaveLength(3);
      expect(textOf(script.wakes[0] as SidecarRequest)).not.toContain("has just written to you");
      expect(textOf(script.wakes[1] as SidecarRequest)).toEndWith(note);
      expect(times(textOf(script.wakes[2] as SidecarRequest), "has just written to you")).toBe(1);
      expect((await thread("wakes")).filter((message) => message.role === "system").at(-1)?.content).toBe(note);
    }
  });
});

test("a message sent while a wake runs tells that turn a wake is running, where and since when, once in each thread, and the note stays with the message", async () => {
  const started = new Date(T0 + 20 * MINUTE).toISOString();
  const running = required(wakeRunningText(new Texts(), { started_at: started, thread: "main" }, hostZone()));
  let root = "";
  await withCharacter(async ({ runtime, script, data, say, wakeNow, thread }) => {
    root = dirname(data);
    await runtime.registry.createThread("ada", "garden");
    await runtime.registry.createThread("ada", "study");
    await say("hello");
    at(10);
    await wakeNow();
    at(11);
    await say("nothing is running now");
    expect(textOf(script.replies.at(-1) as SidecarRequest)).not.toContain("A wake of yours");
    await say("the study is quiet", "study");

    const held = hold();
    script.beatHeld = held;
    at(20);
    const ticking = wakeNow();
    await held.started.promise;
    expect(runtime.autonomy.runningWakes()).toEqual([{ character: "ada", startedAt: T0 + 20 * MINUTE }]);
    expect(runtime.autonomy.runningWake("ada")).toMatchObject({ thread: "main", startedAt: T0 + 20 * MINUTE });
    at(21);
    await say("is the lamp lit?", "garden");
    expect(textOf(script.replies.at(-1) as SidecarRequest)).toEndWith(`${running}\nis the lamp lit?`);

    at(22);
    await say("and the door?", "garden");
    const later = textOf(script.replies.at(-1) as SidecarRequest);
    expect(times(later, "A wake of yours")).toBe(1);
    expect(later).toEndWith("reply to: is the lamp lit?\nand the door?");

    at(23);
    await say("the beans are up", "study");
    expect(textOf(script.replies.at(-1) as SidecarRequest)).toEndWith(`${running}\nthe beans are up`);

    held.release.resolve();
    await ticking;
    expect(runtime.autonomy.runningWakes()).toEqual([]);
    expect((await thread("garden")).flatMap((message) => message.wake_running === undefined ? [] : [[message.content, message.wake_running]])).toEqual([
      ["is the lamp lit?", { started_at: started, thread: "main" }],
    ]);
  });

  await withCharacter(async ({ script, say }) => {
    at(30);
    await say("anything new?", "garden");
    const resumed = textOf(script.replies[0] as SidecarRequest);
    expect(resumed).toContain(`${running}\nis the lamp lit?`);
    expect(times(resumed, "A wake of yours")).toBe(1);
  }, undefined, root);
});

test("what a character's wakes did is listed oldest first, the newest twenty unless a count is given, whether or not anything is waking the character yet", async () => {
  at(0);
  const root = await mkdtemp(testTmp("shore-wakes-"));
  const when = new Date(T0).toISOString();
  initializeDatabase(join(root, "data"));
  withStorage(join(root, "data"), (db) => {
    for (let n = 1; n <= 25; n += 1) {
      insertEvent(db, { character: "ada", kind: "wake", timestamp: when, content: encodeEvent({ timestamp: when, kind: "message_sent", detail: `event ${String(n)}` }) });
    }
  });
  const numbered = (from: number) => Array.from({ length: 26 - from }, (_, index) => ({ timestamp: when, kind: "message_sent", detail: `event ${String(from + index)}` }));

  await withCharacter(async ({ runtime, say, command }) => {
    const listed = async (args: Record<string, unknown>) => (await command("wake_log", args) as unknown as { data: { events: unknown[] } }).data.events;
    expect(runtime.autonomy.runnerFor("ada")).toBeUndefined();
    expect(await listed({ count: 2 })).toEqual(numbered(24));
    expect(await listed({})).toEqual(numbered(6));

    await say("hello");
    expect(runtime.autonomy.runnerFor("ada")).toBeDefined();
    expect(await listed({})).toEqual(numbered(6));
    expect(await listed({ count: 3 })).toEqual(numbered(23));
    expect(await listed({ count: 25 })).toEqual(numbered(1));
  }, undefined, root);
});

test("starting a wake by hand answers that it is queued, and making a character dormant or active says which, with a warning when a wake is asked of a dormant one", async () => {
  await withCharacter(async ({ runtime, script, say, command }) => {
    const answered = async (name: string) => (await command(name, {}) as unknown as { type: string; data?: unknown; message?: string });
    expect(await answered("wake_now")).toMatchObject({ type: "error", message: "No autonomy state for character 'ada'" });
    await say("hello");
    at(10);
    expect((await answered("wake_now")).data).toEqual({ status: "queued", character: "ada" });
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(2);

    expect((await answered("set_dormant")).data).toEqual({ status: "dormant", character: "ada" });
    at(20);
    expect((await answered("wake_now")).data).toEqual({
      status: "queued", character: "ada",
      warning: "ada is dormant, so nothing wakes them and this wake is dropped. Run `shore dormant --off` first.",
    });
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(2);

    expect((await answered("set_active")).data).toEqual({ status: "active", character: "ada" });
    at(30);
    expect((await answered("wake_now")).data).toEqual({ status: "queued", character: "ada" });
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(4);
  });
});

test("each side is told about the other in these words, with the thread the wake is in, and a note kept from when there was an own-time thread still reads as it did", () => {
  const started = new Date(T0).toISOString();
  expect(required(wakeRunningText(new Texts(), { started_at: started }, "UTC"))).toBe(
    "[A wake of yours in your own-time thread has been running since Friday 2026-10-30 · 12:00 PM. It can't see this conversation. It is only told that a message arrived.]",
  );
  expect(required(wakeRunningText(new Texts(), { started_at: started, thread: "ring" }, "UTC"))).toBe(
    '[A wake of yours in "ring" has been running since Friday 2026-10-30 · 12:00 PM. It can\'t see this conversation. It is only told that a message arrived.]',
  );
  expect(required(userWroteNote(new Texts(), T0 + MINUTE, "eve", "UTC"))).toBe(
    "[eve has just written to you, at Friday 2026-10-30 · 12:01 PM, while this wake is running. " +
    "Another turn of you is answering them, and it knows this wake is running.]",
  );
});
