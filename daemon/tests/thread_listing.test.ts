import { afterAll, afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { estimateHistoryTokens } from "../src/engine/prompt.ts";
import { markThreadRead, threadContextTokens } from "../src/engine/threads.ts";
import * as engineThreads from "../src/engine/threads.ts";
import type { AllThreads, ThreadContextUse, ThreadListing } from "../src/protocol/operations.ts";
import type { ServerMessage } from "../src/protocol/server.ts";
import { chatLogRows } from "./support/chat_logs.ts";
import { restoreTestEnv } from "./support/env.ts";
import { rejectionOf } from "./support/outcome.ts";
import { MINUTE, T0, at, compactByHand, keepNothing, repliedAt, withCharacter } from "./support/character_world.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

function listedThread(output: ServerMessage, id: string): ThreadListing["threads"][number] | undefined {
  return (output as unknown as { data: ThreadListing }).data.threads.find((each) => each.id === id);
}

test("every character's threads come in one listing, each with its unread replies, pin, project and archived time, from any session", async () => {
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
    await runtime.registry.setThreadPinned("bo", "rowing", true);
    await runtime.registry.setThreadProject("bo", "shelf", "p1");
    expect(await command("archive_thread", { name: "garden" })).toMatchObject({ type: "command_output" });
    const all = (await command("all_threads", {}, "main") as unknown as { data: AllThreads }).data;
    const shown = all.characters.map(({ character, threads }) => [character, threads.map(({ id, unread, pinned, project, archived }) => [id, unread ?? null, pinned === undefined ? project ?? null : "pinned", archived === undefined ? null : "archived"])]);
    expect(shown, "pinned threads first, then the rest by when they were last active, and archived ones last").toEqual([
      ["ada", [["side", 1, null, null], ["main", 0, null, null], ["garden", 0, null, "archived"]]],
      ["bo", [["rowing", 0, "pinned", null], ["main", 0, null, null], ["shelf", 0, "p1", null]]],
    ]);

    const real = engineThreads.threadActivities;
    const reading = spyOn(engineThreads, "threadActivities").mockImplementation(async (dataDir, character, ids) => {
      if (character === "ada") throw new Error("a transcript won't open");
      return await real(dataDir, character, ids);
    });
    try {
      const broken = (await command("all_threads", {}, "main") as unknown as { data: AllThreads }).data;
      expect(broken.characters.map(({ character, threads }) => [character, threads.map(({ id, unread, pinned }) => [id, unread, pinned === undefined ? null : "pinned"])]), "one character whose replies can't be counted doesn't stop the others").toEqual([
        ["ada", [["main", 0, null], ["side", 0, null], ["garden", 0, null]]],
        ["bo", [["rowing", 0, "pinned"], ["main", 0, null], ["shelf", 0, null]]],
      ]);
    } finally { reading.mockRestore(); }
  });
});


test("the open thread's context use says how full it is, of the room its own prompt leaves, and whether it wants compacting", async () => {
  await withCharacter(async ({ runtime, command, say, workspace, data }) => {
    const use = async (thread = "main") => (await command("context_use", {}, thread) as unknown as { data: ThreadContextUse }).data;
    const fresh = await use();
    expect(fresh).toEqual({ thread: "main", turns: 0, message_tokens: 0, message_budget: fresh.message_budget, room: "enough" });
    expect(fresh.message_budget, "90% of the room the model leaves for messages").toBeLessThanOrEqual(Math.floor(0.9 * (200_000 - 4096)));
    expect(fresh.message_budget).toBeGreaterThan(0.8 * 0.9 * (200_000 - 4096));
    await say("hello");
    await say("and again");
    const used = await use();
    expect(used).toMatchObject({ turns: 2, context_tokens: 1, room: "enough" });
    expect(used.message_tokens).toBe(estimateHistoryTokens(await runtime.registry.getOrCreate("ada", "main").then((engine) => engine.messages())));
    expect(threadContextTokens(data, "ada", "main"), "what the last turn took up is kept").toBe(1);

    await runtime.registry.createThread("ada", "garden");
    expect(await use("garden")).toMatchObject({ thread: "garden", turns: 0 });
    await mkdir(join(workspace, "notes"), { recursive: true });
    await writeFile(join(workspace, "notes", "beds.md"), "Sow the beans along the south fence. ".repeat(400));
    const before = (await use("garden")).message_budget;
    const made = (await command("create_project", { name: "Beds", files: ["notes/beds.md"] }) as unknown as { data: { projects: { id: string }[] } }).data.projects[0]?.id ?? "";
    await command("thread_project", { name: "garden", project: made });
    const pinned = (await use("garden")).message_budget;
    expect(pinned, "a project's file in the prompt leaves less room for messages").toBeLessThan(before);
    await say("water the beans", "garden");
    await writeFile(join(workspace, "notes", "beds.md"), "Sow the beans along the south fence. ".repeat(800));
    expect((await use("garden")).message_budget, "the prompt the next request sends is measured, not the file as it is now").toBe(pinned);

    await compactByHand(runtime, "garden");
    expect((await use("garden")).message_budget, "the handover takes its room too").toBeLessThan(pinned);
  }, keepNothing);
});


test("an archived thread is kept to read: the character finds it marked archived in its chat logs, the user can't write in it or pin it, and unarchiving brings it back for every client", async () => {
  await withCharacter(async ({ runtime, data, say, thread, command, events }) => {
    await runtime.registry.createThread("ada", "garden", { label: "Beans" });
    await say("the beans are up", "garden");
    await say("hello");
    const archived = listedThread(await command("archive_thread", { name: "garden" }), "garden") as { archived?: string; label?: string };
    expect([Number.isNaN(Date.parse(archived.archived ?? "")), archived.label]).toEqual([false, "Beans"]);
    const listed = async () => (await chatLogRows<{ id: string; label: string | null; archived: string | null }>(data, "ada", "SELECT id, label, archived FROM threads")).map((row) => `${row.id} ${String(row.label)}${row.archived === null ? "" : " archived"}`);
    expect(await listed()).toEqual(["main null", "garden Beans archived"]);
    expect((await chatLogRows<{ text: string }>(data, "ada", "SELECT text FROM messages WHERE thread = 'garden' ORDER BY id")).map((row) => row.text), "what was said in it is still there to find").toEqual(["the beans are up", "reply to: the beans are up"]);

    expect(String(await rejectionOf(say("let me in", "garden")))).toBe('ArchivedThreadError: "garden" is archived, so you can read it but not write there. Unarchive it to write to ada there again.');
    expect(await command("thread_pin", { name: "garden", pinned: true })).toMatchObject({ type: "error", message: 'thread "garden" for ada is archived, so it can\'t be pinned; unarchive it first' });
    expect(await command("archive_thread", { name: "garden" })).toMatchObject({ type: "error", message: 'thread "garden" for ada is archived, so it can\'t be archived again; unarchive it first' });

    events.length = 0;
    const back = listedThread(await command("unarchive_thread", { name: "garden" }), "garden");
    expect(back).toMatchObject({ label: "Beans" });
    expect(back).not.toHaveProperty("archived");
    expect(events.filter((event) => event.type === "threads_changed")).toEqual([{ type: "threads_changed", character: "ada", thread: "garden" }]);
    expect(await command("unarchive_thread", { name: "garden" })).toMatchObject({ type: "error", message: 'thread "garden" for ada isn\'t archived' });
    expect(await command("unarchive_thread", { name: "nowhere" })).toMatchObject({ type: "error", code: "not_found" });
    expect(await listed()).toEqual(["main null", "garden Beans"]);
    await say("back to the beans", "garden");
    expect((await thread("garden")).map((message) => message.content)).toEqual(["back to the beans", "reply to: back to the beans"]);
  });
});

test("archiving a thread with exclude hides its compacted and active turns from chat logs and keeps them excluded after unarchiving", async () => {
  await withCharacter(async ({ runtime, data, say, command }) => {
    await runtime.registry.createThread("ada", "garden", { label: "Beans" });
    await say("first sowing", "garden");
    await compactByHand(runtime, "garden");
    await say("second sowing", "garden");
    await say("hello on main");
    expect((await chatLogRows<{ text: string }>(data, "ada", "SELECT text FROM messages WHERE thread = 'garden' AND speaker = 'user' ORDER BY id")).map((row) => row.text)).toEqual(["first sowing", "second sowing"]);

    expect(await command("archive_thread", { name: "garden", exclude: true })).toMatchObject({ type: "command_output" });
    expect(await chatLogRows(data, "ada", "SELECT text FROM messages WHERE thread = 'garden'")).toEqual([]);
    expect(await chatLogRows(data, "ada", "SELECT number FROM conversations WHERE thread = 'garden'")).toEqual([]);
    expect((await chatLogRows<{ text: string }>(data, "ada", "SELECT text FROM messages WHERE thread = 'main' AND speaker = 'user'")).map((row) => row.text)).toEqual(["hello on main"]);

    expect(await command("unarchive_thread", { name: "garden" })).toMatchObject({ type: "command_output" });
    expect(await chatLogRows(data, "ada", "SELECT text FROM messages WHERE thread = 'garden'")).toEqual([]);
    await say("fresh start", "garden");
    expect((await chatLogRows<{ text: string }>(data, "ada", "SELECT text FROM messages WHERE thread = 'garden' AND speaker = 'user'")).map((row) => row.text)).toEqual(["fresh start"]);
  }, keepNothing);
});


test("coming back to a thread, the note on where the user was counts messages in the others after this one's last and up to now, passes over a thread they never wrote in, and at a tie names the thread made first", async () => {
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

