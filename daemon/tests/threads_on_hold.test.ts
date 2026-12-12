import { afterAll, afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { chatLogRows } from "./support/chat_logs.ts";
import { shellCall } from "./support/self.ts";
import { join } from "node:path";

import { estimateHistoryTokens } from "../src/engine/prompt.ts";
import { markThreadRead, threadContextTokens } from "../src/engine/threads.ts";
import * as engineThreads from "../src/engine/threads.ts";
import type { AllThreads, ThreadContextUse, ThreadListing } from "../src/protocol/operations.ts";
import type { ServerMessage } from "../src/protocol/server.ts";
import { restoreTestEnv } from "./support/env.ts";
import { rejectionOf } from "./support/outcome.ts";
import { MINUTE, SHOW, T0, at, fires, handOff, lastToolResult, repliedAt, textOf, withCharacter, withTriggers } from "./support/wakes.ts";
import type { SidecarRequest } from "../src/llm/types.ts";
import { withWakesThread } from "./support/wakes_thread.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

function listedThread(output: ServerMessage, id: string): ThreadListing["threads"][number] | undefined {
  return (output as unknown as { data: ThreadListing }).data.threads.find((each) => each.id === id);
}

test("the user puts any thread but home and the wakes thread on hold and resumes it with its tags, and making a thread on hold home resumes it", async () => {
  await withCharacter(async ({ runtime, command }) => {
    await runtime.registry.createThread("ada", "garden");
    await runtime.registry.changeThreads("ada", (index) => withWakesThread(index, "2026-10-30T12:00:00.000Z"));
    await command("thread_tags", { name: "garden", tags: ["Outside"] });

    expect(listedThread(await command("thread_hold", { name: "garden", on_hold: true }), "garden")).toMatchObject({ on_hold: true, tags: ["Outside"] });
    const resumed = listedThread(await command("thread_hold", { name: "garden", on_hold: false }), "garden");
    expect(resumed).toMatchObject({ tags: ["Outside"] });
    expect(resumed).not.toHaveProperty("on_hold");
    await command("thread_hold", { name: "garden", on_hold: true });
    const home = listedThread(await command("thread_home", { name: "garden" }), "garden");
    expect(home).toMatchObject({ home: true });
    expect(home).not.toHaveProperty("on_hold");
    await command("thread_home", { name: "main" });

    expect(await command("thread_hold", { name: "main", on_hold: true })).toMatchObject({ type: "error", message: 'thread "main" is the home thread for ada, so it can\'t be put on hold' });
    expect(await command("thread_hold", { name: "wakes", on_hold: true })).toMatchObject({ type: "error", message: 'thread "wakes" is where Shore keeps ada\'s working from wakes, so it can\'t be put on hold' });
    expect(await command("thread_hold", { name: "nowhere", on_hold: true })).toMatchObject({ type: "error", code: "not_found" });
    expect(await command("thread_hold", { name: "garden", on_hold: "yes" })).toMatchObject({ type: "error", message: "/on_hold must be boolean" });
    expect(await command("thread_hold", { name: "main", on_hold: false }), "resuming a thread that was never on hold changes nothing").toMatchObject({ type: "command_output" });
    expect(await command("thread_hold", { name: "wakes", on_hold: false })).toMatchObject({ type: "command_output" });
    expect(runtime.registry.listThreads("ada").map((record) => [record.id, record.on_hold ?? false])).toEqual([["main", false], ["garden", false], ["wakes", false]]);
  });
});

test("a favorite and a thread's tags reach every client, a message there leaves them, and the character's request is the same with them or without", async () => {
  await withCharacter(async ({ runtime, command, say, regenerate, script, events, fromReplies }) => {
    await runtime.registry.createThread("ada", "garden");
    await say("hello", "garden");
    events.length = 0;
    const marked = listedThread(await command("thread_favorite", { name: "garden", favorite: true }), "garden");
    expect(Number.isNaN(Date.parse(marked?.favorite ?? ""))).toBe(false);
    expect(listedThread(await command("thread_tags", { name: "garden", tags: ["beans"] }), "garden")).toMatchObject({ favorite: marked?.favorite, tags: ["beans"] });
    expect(events.filter((event) => event.type === "threads_changed")).toEqual([{ type: "threads_changed", character: "ada", thread: "garden" }, { type: "threads_changed", character: "ada", thread: "garden" }]);

    script.replies.length = 0;
    await regenerate("garden");
    await command("thread_favorite", { name: "garden", favorite: false });
    await command("thread_tags", { name: "garden", tags: [] });
    await regenerate("garden");
    const [marks, none] = script.replies.map((request) => JSON.stringify({ system: request.system, messages: request.messages, tools: request.tools }));
    expect(marks, "neither is in the character's prompt").toBe(none);

    const again = listedThread(await command("thread_favorite", { name: "garden", favorite: true }), "garden")?.favorite;
    fromReplies.length = 0;
    await say("back to the beans", "garden");
    expect([typeof again, listedThread(await command("list_threads", {}), "garden")?.favorite]).toEqual(["string", again]);
    expect(fromReplies.filter((event) => event.type === "threads_changed"), "a message changes neither").toEqual([]);

    expect(await command("thread_favorite", { name: "nowhere", favorite: true })).toMatchObject({ type: "error", code: "not_found" });
    expect(await command("thread_favorite", { name: "garden", favorite: "yes" })).toMatchObject({ type: "error", message: "/favorite must be boolean" });
    expect(await command("thread_tags", { name: "garden", tags: "beans" })).toMatchObject({ type: "error", message: "/tags must be array" });
  });
});

test("every character's threads come in one listing, each with its unread replies, favorite, tags and archived time, from any session", async () => {
  await withCharacter(async ({ runtime, command, say, data, workspace, script }) => {
    const bo = join(workspace, "..", "..", "bo", "workspace");
    await mkdir(bo, { recursive: true });
    await writeFile(join(bo, "SOUL.md"), "Bo");
    await runtime.registry.createThread("ada", "side");
    await runtime.registry.createThread("ada", "garden");
    await runtime.registry.createThread("bo", "rowing");
    await runtime.registry.createThread("bo", "shelf");
    markThreadRead(data, "ada", "side", T0 - MINUTE);
    await repliedAt(1, script, () => say("hello", "side"));
    await runtime.registry.setThreadFavorite("bo", "rowing", true);
    await runtime.registry.setThreadTags("bo", "shelf", ["Books"]);
    expect(await command("archive_thread", { name: "garden" })).toMatchObject({ type: "command_output" });
    const all = (await command("all_threads", {}, "main") as unknown as { data: AllThreads }).data;
    const shown = all.characters.map(({ character, threads }) => [character, threads.map(({ id, home, unread, favorite, tags, archived }) => [id, home, unread ?? null, favorite === undefined ? tags ?? null : "favorite", archived === undefined ? null : "archived"])]);
    expect(shown).toEqual([
      ["ada", [["main", true, 0, null, null], ["side", false, 1, null, null], ["garden", false, 0, null, "archived"]]],
      ["bo", [["main", true, 0, null, null], ["rowing", false, 0, "favorite", null], ["shelf", false, 0, ["Books"], null]]],
    ]);

    const real = engineThreads.threadActivities;
    const reading = spyOn(engineThreads, "threadActivities").mockImplementation(async (dataDir, character, ids) => {
      if (character === "ada") throw new Error("a transcript won't open");
      return await real(dataDir, character, ids);
    });
    try {
      const broken = (await command("all_threads", {}, "main") as unknown as { data: AllThreads }).data;
      expect(broken.characters.map(({ character, threads }) => [character, threads.map(({ id, unread, favorite }) => [id, unread, favorite === undefined ? null : "favorite"])]), "one character whose replies can't be counted doesn't stop the others").toEqual([
        ["ada", [["main", 0, null], ["side", 0, null], ["garden", 0, null]]],
        ["bo", [["main", 0, null], ["rowing", 0, "favorite"], ["shelf", 0, null]]],
      ]);
    } finally { reading.mockRestore(); }
  });
});

test("the open thread's context use says how far it is from its next compaction or trim, in the trigger's own terms", async () => {
  await withCharacter(async ({ runtime, command, say, workspace, data }) => {
    const use = async (thread = "main") => (await command("context_use", {}, thread) as unknown as { data: ThreadContextUse }).data;
    const fresh = await use();
    expect(fresh).toMatchObject({ thread: "main", mode: "compaction", turns: 0, min_turns: 2, max_turns: 6, max_context_tokens: 9000, message_tokens: 0 });
    expect(fresh).not.toHaveProperty("context_tokens");
    expect(fresh.trim_at, "90% of the room the model leaves for messages").toBeLessThanOrEqual(Math.floor(0.9 * (200_000 - 4096)));
    expect(fresh.trim_at).toBeGreaterThan(0.8 * 0.9 * (200_000 - 4096));
    await say("hello");
    await say("and again");
    const used = await use();
    expect(used).toMatchObject({ turns: 2, context_tokens: 1 });
    expect(used.message_tokens).toBe(estimateHistoryTokens(await runtime.registry.getOrCreate("ada", "main").then((engine) => engine.messages())));
    expect(threadContextTokens(data, "ada", "main"), "what the compaction trigger was given is kept").toBe(1);

    await runtime.registry.createThread("ada", "garden");
    expect(await use("garden")).toMatchObject({ thread: "garden", mode: "trim", turns: 0 });
    await mkdir(join(workspace, "notes"), { recursive: true });
    await writeFile(join(workspace, "notes", "beds.md"), "Sow the beans along the south fence. ".repeat(400));
    const before = (await use("garden")).trim_at;
    await command("thread_pins", { name: "garden", pins: ["notes/beds.md"] });
    const pinned = (await use("garden")).trim_at;
    expect(pinned, "a pin in the prompt leaves less room for messages").toBeLessThan(before);
    await say("water the beans", "garden");
    await writeFile(join(workspace, "notes", "beds.md"), "Sow the beans along the south fence. ".repeat(800));
    expect((await use("garden")).trim_at, "the prompt the next request sends is measured, not the file as it is now").toBe(pinned);
  }, (app) => {
    app.compaction.enabled = true;
    app.compaction.min_turns = 2;
    app.compaction.max_turns = 6;
    app.compaction.max_context_tokens = 9000;
  });
  await withCharacter(async ({ command }) => {
    expect((await command("context_use", {}) as unknown as { data: ThreadContextUse }).data.mode).toBe("off");
  });
});

test("an archived thread is kept to read: the character can't see or reach it, the user can't write, favorite, hold or make it home, no wake runs there, and unarchiving brings it back for every client", async () => {
  await withCharacter(async ({ runtime, script, data, say, thread, command, events }) => {
    await runtime.registry.createThread("ada", "garden", { label: "Beans", purpose: "Watering" });
    await say("the beans are up", "garden");
    await say("hello");
    const archived = listedThread(await command("archive_thread", { name: "garden" }), "garden") as { archived?: string; label?: string; purpose?: string };
    expect([Number.isNaN(Date.parse(archived.archived ?? "")), archived.label, archived.purpose]).toEqual([false, "Beans", "Watering"]);
    const answer = async (name: string, input: Record<string, unknown>) => {
      script.replyTool = shellCall(name, input);
      await say("go on");
      return lastToolResult(await thread("main"));
    };
    const listed = async () => (await chatLogRows<{ id: string; label: string | null }>(data, "ada", "SELECT id, label FROM threads")).map((row) => `${row.id} ${String(row.label)}`);
    expect(await listed()).toEqual(["main null"]);
    expect(await answer("send_message", { text: "More beans.", thread: "garden" })).toEqual({ text: 'io: you have no thread "garden" to send it in; the `threads` view in your chat logs lists the ones you have', failed: true });
    expect(await answer("wake_in_thread", { thread: "garden", reason: "Water them." })).toEqual({ text: 'io: you have no thread "garden" to be woken in; the `threads` view in your chat logs lists the ones you have', failed: true });
    expect(await answer("threads", { action: "edit", name: "garden", label: "Peas" })).toEqual({ text: 'io: no thread "garden" for ada', failed: true });

    expect(String(await rejectionOf(say("let me in", "garden")))).toBe('ArchivedThreadError: "garden" is archived, so you can read it but not write there. Unarchive it to write to ada there again.');
    expect(await command("thread_home", { name: "garden" })).toMatchObject({ type: "error", message: 'thread "garden" for ada is archived, so it can\'t be home; unarchive it first' });
    expect(await command("thread_hold", { name: "garden", on_hold: true })).toMatchObject({ type: "error", message: 'thread "garden" for ada is archived, so it can\'t be put on hold; unarchive it first' });
    expect(await command("thread_favorite", { name: "garden", favorite: true })).toMatchObject({ type: "error", message: 'thread "garden" for ada is archived, so it can\'t be a favorite; unarchive it first' });
    expect(await command("archive_thread", { name: "garden" })).toMatchObject({ type: "error", message: 'thread "garden" for ada is archived, so it can\'t be archived again; unarchive it first' });

    runtime.autonomy.wakeFor("ada", { name: "water", reason: "r", at: T0 + 30 * MINUTE, thread: "garden" });
    at(30);
    await runtime.autonomy.runDue();
    expect(runtime.autonomy.log("ada", 100).map((event) => [event.kind, event.detail]).at(-1)).toEqual(["call_failed", 'Wake skipped: "garden" is archived']);

    events.length = 0;
    const back = listedThread(await command("unarchive_thread", { name: "garden" }), "garden");
    expect(back).toMatchObject({ label: "Beans", purpose: "Watering" });
    expect(back).not.toHaveProperty("archived");
    expect(events.filter((event) => event.type === "threads_changed")).toEqual([{ type: "threads_changed", character: "ada", thread: "garden" }]);
    expect(await command("unarchive_thread", { name: "garden" })).toMatchObject({ type: "error", message: 'thread "garden" for ada isn\'t archived' });
    expect(await command("unarchive_thread", { name: "nowhere" })).toMatchObject({ type: "error", code: "not_found" });
    expect(await listed()).toEqual(["main null", "garden Beans"]);
    await say("back to the beans", "garden");
    expect((await thread("garden")).map((message) => message.content)).toEqual(["back to the beans", "reply to: back to the beans"]);
  }, handOff());
});

test("the character can start a thread with an archived thread's name, and the archived one stays listed for the user under its archive date, with its old label", async () => {
  await withCharacter(async ({ runtime, script, say, thread, command }) => {
    await runtime.registry.createThread("ada", "garden");
    await say("the beans are up", "garden");
    const archived = listedThread(await command("archive_thread", { name: "garden" }), "garden") as { archived: string };
    script.replyTool = shellCall("threads", { action: "start", name: "garden", label: "Peas" });
    await say("go on");
    expect(lastToolResult(await thread("main"))?.failed).toBe(false);
    const listed = (await command("list_threads", {}) as unknown as { data: ThreadListing }).data.threads;
    const aside = `garden.${archived.archived.slice(0, 10)}`;
    expect(listed.filter((each) => each.id.startsWith("garden")).map(({ id, label, archived: when }) => [id, label, when === undefined])).toEqual([["garden", "Peas", true], [aside, "garden", false]]);
  }, handOff());
});

test("the character can't see a thread on hold: her list leaves it out, and a message, a hand-off, an edit or a new thread of its name is refused, until the user writes there and brings it back for every client", async () => {
  await withCharacter(async ({ runtime, script, data, say, thread, command, fromReplies }) => {
    await runtime.registry.createThread("ada", "garden", { label: "Beans" });
    await say("hello");
    await command("thread_hold", { name: "garden", on_hold: true });
    const answer = async (name: string, input: Record<string, unknown>) => {
      script.replyTool = shellCall(name, input);
      await say("go on");
      return lastToolResult(await thread("main"));
    };
    const listed = async () => (await chatLogRows<{ id: string; label: string | null }>(data, "ada", "SELECT id, label FROM threads")).map((row) => `${row.id} ${String(row.label)}`);
    expect(await listed()).toEqual(["main null"]);
    expect(await answer("send_message", { text: "The beans are up.", thread: "garden" })).toEqual({ text: 'io: you have no thread "garden" to send it in; the `threads` view in your chat logs lists the ones you have', failed: true });
    expect(await answer("wake_in_thread", { thread: "garden", reason: "Water them." })).toEqual({ text: 'io: you have no thread "garden" to be woken in; the `threads` view in your chat logs lists the ones you have', failed: true });
    expect(await answer("threads", { action: "edit", name: "garden", label: "Peas" })).toEqual({ text: 'io: no thread "garden" for ada', failed: true });
    expect(await answer("threads", { action: "start", name: "garden", label: "Peas" })).toEqual({ text: 'io: Not started: peggy has a thread named "garden" on hold, so that name is taken. Choose another.', failed: true });
    expect(await answer("threads", { action: "start", name: "garden", label: "Peas", sealed_until: "2026-12-24 08:00" })).toEqual({ text: 'io: Not started: peggy has a thread named "garden" on hold, so that name is taken. Choose another.', failed: true });
    expect(runtime.registry.listThreads("ada").find((record) => record.id === "garden")).toMatchObject({ label: "Beans", on_hold: true });
    expect(fromReplies.filter((event) => event.type === "threads_changed"), "a reply in a thread that isn't on hold changes no thread").toEqual([]);

    fromReplies.length = 0;
    await say("back to the beans", "garden");
    expect(runtime.registry.listThreads("ada").find((record) => record.id === "garden")).not.toHaveProperty("on_hold");
    expect(fromReplies.filter((event) => event.type === "threads_changed")).toEqual([{ type: "threads_changed", character: "ada", thread: "garden" }]);
    expect(await listed()).toEqual(["main null", "garden Beans"]);
  }, handOff());
});

test("coming back home, the note on where the user was counts side-thread messages after home's last one and up to this one, passes over a thread they never wrote in, and at a tie names the thread made first", async () => {
  await withCharacter(async ({ runtime, say, thread }) => {
    await runtime.registry.createThread("ada", "garden");
    await runtime.registry.createThread("ada", "study");
    await runtime.registry.createThread("ada", "harbor");
    await runtime.registry.createThread("ada", "attic");
    const elsewhere = async () => (await thread("main")).at(-2)?.last_elsewhere;
    await say("hello");
    await say("at the same moment", "garden");
    at(200);
    await say("back");
    expect(await elsewhere()).toBeUndefined();
    at(205);
    await say("the book is open", "study");
    await say("the boats are in", "harbor");
    at(400);
    await say("back again");
    expect(await elsewhere()).toEqual({ thread: "study", at: new Date(T0 + 205 * MINUTE).toISOString() });
    at(600);
    await say("the peas too", "garden");
    await say("and again");
    expect(await elsewhere()).toEqual({ thread: "garden", at: new Date(T0 + 600 * MINUTE).toISOString() });
  });
});

test("coming back home, the note on where the user was in between passes over a thread on hold for the newest one the character can see", async () => {
  await withCharacter(async ({ runtime, say, thread, command }) => {
    await runtime.registry.createThread("ada", "study");
    await runtime.registry.createThread("ada", "garden");
    await say("hello");
    at(1);
    await say("the book is open", "study");
    at(2);
    await say("the beans are up", "garden");
    await command("thread_hold", { name: "garden", on_hold: true });
    at(200);
    await say("back again");
    expect((await thread("main")).at(-2)?.last_elsewhere).toEqual({ thread: "study", at: new Date(T0 + MINUTE).toISOString() });
  });
});

test("a schedule whose scheduled conversation is on hold wakes nobody and doesn't count toward going dormant, and the character is told why, until it is resumed", async () => {
  await withCharacter(async ({ runtime, script, workspace, command, say }) => {
    await writeFile(join(workspace, "show.md"), SHOW);
    await say("hello");
    script.sends = undefined; script.closing = "Done.";
    await fires(runtime, 10);
    expect(script.wakes.map((request) => request.context?.thread)).toEqual(["show", "show"]);
    script.wakes.length = 0;
    await command("thread_hold", { name: "show", on_hold: true });
    const dormantAfter = runtime.autonomy.status("ada")?.wakes_without_user;
    await fires(runtime, 21);
    await fires(runtime, 80);
    expect(script.wakes).toEqual([]);
    expect(runtime.autonomy.status("ada")).toMatchObject({ state: "Active", wakes_without_user: dormantAfter });
    expect(runtime.autonomy.log("ada", 100).filter((event) => event.kind === "call_failed")).toEqual([]);
    await say("still there?");
    expect(textOf(script.replies.at(-1) as SidecarRequest)).toContain('[Your schedule "show" is waiting: its scheduled conversation "show" is on hold.]');
    await command("thread_hold", { name: "show", on_hold: false });
    await fires(runtime, 150);
    expect([...new Set(script.wakes.map((request) => request.context?.thread))]).toEqual(["show"]);
  }, withTriggers);
});

test("a wake already waiting when its scheduled conversation is put on hold or archived doesn't run, and the log says why", async () => {
  await withCharacter(async ({ runtime, script, command, say }) => {
    const last = (): [string, string] | undefined => runtime.autonomy.log("ada", 100).map((event): [string, string] => [event.kind, event.detail]).at(-1);
    const lamp = { name: "lamp", reason: "Trim it.", at: T0, file: "lamp.md" };
    await say("hello");
    script.sends = undefined; script.closing = "Done.";
    at(10);
    expect(runtime.autonomy.wakeFor("ada", lamp)).toBe("queued");
    await runtime.autonomy.runDue();
    expect(script.wakes.map((request) => request.context?.thread)).toEqual(["lamp", "lamp"]);
    script.wakes.length = 0;

    expect(runtime.autonomy.wakeFor("ada", lamp)).toBe("queued");
    expect(await command("thread_hold", { name: "lamp", on_hold: true })).toMatchObject({ type: "command_output" });
    at(20);
    await runtime.autonomy.runDue();
    expect(last()).toEqual(["call_failed", 'Wake skipped: "lamp" is on hold']);

    expect(await command("thread_hold", { name: "lamp", on_hold: false })).toMatchObject({ type: "command_output" });
    expect(runtime.autonomy.wakeFor("ada", lamp)).toBe("queued");
    expect(await command("archive_thread", { name: "lamp" })).toMatchObject({ type: "command_output" });
    at(30);
    await runtime.autonomy.runDue();
    expect(last()).toEqual(["call_failed", 'Wake skipped: no thread "lamp"']);
    expect(script.wakes).toEqual([]);
  }, handOff());
});
