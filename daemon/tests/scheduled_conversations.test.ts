import { afterAll, afterEach, expect, setSystemTime, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { ASKED_FEED, feedOf, readThreadsIndexIn, type ThreadRecord } from "../src/engine/threads.ts";
import { characterDataDir } from "../src/config/dirs.ts";
import type { Message } from "../src/engine/types.ts";
import type { SidecarRequest } from "../src/llm/types.ts";
import { chatLogRows } from "./support/chat_logs.ts";
import { restoreTestEnv } from "./support/env.ts";
import { outcomeOf, rejectionOf } from "./support/outcome.ts";
import { selfLine } from "./support/self.ts";
import { at, fires, hold, lastToolResult, stored, textOf, withCharacter, type Harness } from "./support/wakes.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

const LAMP = "---\nscheduled:\n  every: 10m\n  cooldown: 0s\n---\nTrim the lamp.\n";

async function put(workspace: string, path: string, content: string): Promise<void> {
  await mkdir(dirname(join(workspace, path)), { recursive: true });
  await writeFile(join(workspace, path), content);
}

function record(h: Harness, id: string): ThreadRecord | undefined {
  return h.runtime.registry.listThreads("ada").find((each) => each.id === id);
}

function opening(request: SidecarRequest | undefined): string {
  return request === undefined ? "" : textOf(request);
}

const sentIn = (messages: readonly Message[]): string[] => messages.filter((message) => message.role === "assistant" && message.origin === "autonomous").map((message) => message.content);

test("a schedule's wakes run in a scheduled conversation of its own, made at its first wake and named for it, and nothing of them lands in a chat thread", async () => {
  await withCharacter(async (h) => {
    const { runtime, workspace, say, script, thread, events } = h;
    await put(workspace, "lamp.md", LAMP);
    await say("hello");
    expect(record(h, "lamp")).toBeUndefined();
    script.sends = "The lamp is trimmed.";
    await fires(runtime, 10);

    expect(record(h, "lamp")).toMatchObject({ id: "lamp", label: "lamp", feed: true, schedule: "lamp" });
    expect(record(h, "lamp") !== undefined && "pins" in (record(h, "lamp") ?? {})).toBe(false);
    expect(events.some((event) => event.type === "threads_changed" && event.thread === "lamp")).toBe(true);
    expect(script.wakes.map((request) => request.context?.thread)).toEqual(["lamp", "lamp"]);
    expect(opening(script.wakes[0])).toContain('[This is a wake in your scheduled conversation "lamp", not a message from User.');
    const feed = stored(await thread("lamp"));
    expect(feed.map(([role, origin]) => `${role}/${origin}`)).toEqual(["user/autonomous", "assistant/", "user/", "assistant/", "assistant/autonomous"]);
    expect(feed.at(-1)?.[2]).toBe("The lamp is trimmed.");
    expect(stored(await thread("main")).map(([, , content]) => content)).toEqual(["hello", "reply to: hello"]);
    expect(runtime.registry.wakesThread("ada")).toBeUndefined();

    script.sends = "Trimmed again.";
    await fires(runtime, 20);
    expect(sentIn(await thread("lamp"))).toEqual(["The lamp is trimmed.", "Trimmed again."]);
    const second = opening(script.wakes.findLast((request) => request.context?.call_type === "wake"));
    expect(second).not.toContain("The lamp is trimmed.");
    expect(second).not.toContain("Nothing has been said");
    expect(runtime.registry.listThreads("ada").filter((each) => each.feed === true).map((each) => each.id)).toEqual(["lamp"]);
  });
});

test("each schedule gets its own scheduled conversation, under a free id when a chat thread has its name, and a feed can't be made home", async () => {
  await withCharacter(async (h) => {
    const { runtime, workspace, say } = h;
    await runtime.registry.createThread("ada", "lamp");
    await put(workspace, "lamp.md", LAMP);
    await put(workspace, "notes/Tide Table.md", "---\nscheduled:\n  every: 10m\n---\nRead the tide.\n");
    await say("hello");
    await fires(runtime, 10);
    await fires(runtime, 11);
    const feeds = runtime.registry.listThreads("ada").filter((each) => each.feed === true).map((each) => [each.id, each.label, each.schedule]);
    expect(feeds).toEqual([["lamp-2", "lamp", "lamp"], ["tide-table", "Tide Table", "tide table"]]);
    expect(record(h, "lamp")?.feed).toBeUndefined();
    expect(feedOf(await readThreadsIndexIn(characterDataDir(h.data, "ada")), "TIDE table")).toBe("tide-table");
    expect(await outcomeOf(runtime.registry.setHomeThread("ada", "lamp-2"))).toThrow("scheduled conversations");
  });
});

test("the user can't write in a scheduled conversation", async () => {
  await withCharacter(async (h) => {
    const { runtime, workspace, say, thread } = h;
    await put(workspace, "lamp.md", LAMP);
    await say("hello");
    await fires(runtime, 10);
    const before = (await thread("lamp")).length;
    expect(String(await rejectionOf(say("let me in", "lamp")))).toBe("FeedThreadError: \"lamp\" is one of ada's scheduled conversations, so you can read it but not write there. To answer one of its messages, respond to it in a chat thread.");
    expect((await thread("lamp")).length).toBe(before);
  });
});

test("a wake asked for with shore self wake runs in the scheduled conversation for one-offs, and --to takes only a sealed thread", async () => {
  await withCharacter(async (h) => {
    const { runtime, say, script, thread } = h;
    await runtime.registry.createThread("ada", "ring");
    script.replyTool = { name: "bash", input: { command: selfLine("wake", "--to", "ring", "Ring the bell.") } };
    await say("hello");
    const refused = lastToolResult(await thread("main"));
    expect(refused?.failed).toBe(true);
    expect(String(refused?.text)).toContain('Nothing wakes in a chat thread, so a wake can\'t be asked for in "ring".');
    expect(runtime.autonomy.askedWakes("ada")).toEqual([]);

    script.replyTool = { name: "bash", input: { command: selfLine("wake", "Check the oven.") } };
    at(1);
    await say("and the oven");
    expect(String(lastToolResult(await thread("main"))?.text)).toContain(`It runs in "${ASKED_FEED}", and what it sends is posted there.`);
    script.sends = "The oven is off.";
    at(2);
    await runtime.autonomy.runDue();
    expect(record(h, ASKED_FEED)).toMatchObject({ id: ASKED_FEED, label: "One-offs", feed: true });
    expect(record(h, ASKED_FEED)?.schedule).toBeUndefined();
    expect(opening(script.wakes[0])).toContain("Check the oven.");
    expect(sentIn(await thread(ASKED_FEED))).toEqual(["The oven is off."]);
    expect(sentIn(await thread("main"))).toEqual([]);
    expect(sentIn(await thread("ring"))).toEqual([]);
  });
});

test("a wake that a schedule's wake asks for runs in the one-offs and links back to no chat thread", async () => {
  await withCharacter(async (h) => {
    const { runtime, workspace, say, script, thread } = h;
    await put(workspace, "lamp.md", LAMP);
    await say("hello");
    script.beatTool = { name: "bash", input: { command: selfLine("wake", "Look at the lamp again.") } };
    await fires(runtime, 10);
    script.beatTool = undefined;
    at(11);
    await runtime.autonomy.runDue();
    const opener = (await thread(ASKED_FEED)).find((message) => message.role === "user" && message.origin === "autonomous");
    expect([opener?.wake?.thread, opener?.wake?.asked]).toEqual([ASKED_FEED, undefined]);
    expect(opening(script.wakes.at(-1))).toContain("Look at the lamp again.");
    expect(opening(script.wakes.at(-1))).not.toContain("This is where you asked for it");
  });
});

const promptOf = (request: SidecarRequest | undefined): string => (request?.system ?? []).map((block) => block.text).join("\n\n");

test("a schedule's files are its scheduled conversation's prompt files, from its folder, read again for every wake, and not put in the wake's opening", async () => {
  await withCharacter(async (h) => {
    const { runtime, workspace, say, script } = h;
    await put(workspace, "garden/README.md", "---\nscheduled:\n  every: 10m\n  cooldown: 0s\n  files: [beds.md, '!cat ../shed.md', gone.md]\n---\nWalk the garden.\n");
    await put(workspace, "garden/beds.md", "Roses by the wall.");
    await put(workspace, "shed.md", "The shears are blunt.");
    await say("hello");
    await fires(runtime, 10);
    expect(record(h, "garden")?.pins).toEqual(["garden/beds.md", "!cd 'garden' && cat ../shed.md", "garden/gone.md"]);
    const first = script.wakes[0];
    expect(promptOf(first)).toContain("Roses by the wall.");
    expect(promptOf(first)).toContain("The shears are blunt.");
    expect(opening(first)).not.toContain("Roses by the wall.");
    expect(opening(first)).toContain("Walk the garden.");
    await put(workspace, "garden/beds.md", "Tulips by the wall.");
    await fires(runtime, 20);
    expect(promptOf(script.wakes.findLast((request) => request.context?.call_type === "wake"))).toContain("Tulips by the wall.");
  });
});

test("a schedule's files that change are its scheduled conversation's next prompt files, and none leaves it none, and the browser is told each time they change", async () => {
  await withCharacter(async (h) => {
    const { runtime, workspace, say, script, events } = h;
    const told = () => events.filter((event) => event.type === "threads_changed" && event.thread === "pond").length;
    await put(workspace, "pond.md", "---\nscheduled:\n  every: 10m\n  cooldown: 0s\n  files: [fish.md]\n---\nFeed the fish.\n");
    await put(workspace, "fish.md", "Three koi.");
    await put(workspace, "weeds.md", "Duckweed everywhere.");
    await say("hello");
    await fires(runtime, 10);
    expect(record(h, "pond")?.pins).toEqual(["fish.md"]);
    expect(promptOf(script.wakes[0])).toContain("Three koi.");
    const made = told();
    await fires(runtime, 20);
    expect([made > 0, told()], "a wake with the same files changes nothing").toEqual([true, made]);
    await put(workspace, "pond.md", "---\nscheduled:\n  every: 10m\n  cooldown: 0s\n  files: [weeds.md]\n---\nFeed the fish.\n");
    await fires(runtime, 30);
    expect([record(h, "pond")?.pins, told()]).toEqual([["weeds.md"], made + 1]);
    const second = promptOf(script.wakes.findLast((request) => request.context?.call_type === "wake"));
    expect([second.includes("Duckweed everywhere."), second.includes("Three koi.")]).toEqual([true, false]);
    await say("keep going");
    await put(workspace, "pond.md", "---\nscheduled:\n  every: 10m\n  cooldown: 0s\n---\nFeed the fish.\n");
    await fires(runtime, 40);
    expect([record(h, "pond")?.pins, told()]).toEqual([undefined, made + 2]);
    expect(promptOf(script.wakes.findLast((request) => request.context?.call_type === "wake"))).not.toContain("Duckweed everywhere.");
  });
});

test("a scheduled conversation's prompt files change only with its schedule's files: the user's and the character's edits are refused, and its purpose can still be set", async () => {
  await withCharacter(async (h) => {
    const { runtime, workspace, say, script, command, thread } = h;
    await put(workspace, "pond.md", "---\nscheduled:\n  every: 10m\n  cooldown: 0s\n  files: [fish.md]\n---\nFeed the fish.\n");
    await put(workspace, "weeds.md", "Duckweed.");
    await say("hello");
    await fires(runtime, 10);
    const refusal = 'Nothing changed: "pond" is a scheduled conversation, so its prompt files are its schedule\'s `files`, read again for every wake. Change them in the schedule\'s file.';
    const answer = await command("thread_pins", { name: "pond", pins: ["weeds.md"] });
    expect([answer.type, "message" in answer && answer.message.includes(refusal)]).toEqual(["error", true]);
    script.replyTool = { name: "bash", input: { command: selfLine("thread", "edit", "pond", "--file", "weeds.md") } };
    await say("change the pond's files");
    const told = lastToolResult(await thread("main"));
    expect([String(told?.text).includes(refusal), told?.failed]).toEqual([true, true]);
    expect(record(h, "pond")?.pins).toEqual(["fish.md"]);
    await command("thread_purpose", { name: "pond", purpose: "The koi." });
    expect(record(h, "pond")?.purpose).toBe("The koi.");
  });
});

test("a schedule's thread setting is gone: a file with one doesn't run, and says which settings there are", async () => {
  await withCharacter(async (h) => {
    const { runtime, workspace, say, script } = h;
    await put(workspace, "ring.md", "---\nscheduled:\n  every: 10m\n  thread: ring\n---\nRing.\n");
    await say("hello");
    await fires(runtime, 10);
    expect(script.wakes).toEqual([]);
    const view = await runtime.triggers.view("ada");
    expect(view.problems.join("\n")).toContain("`scheduled` has no setting `thread`. Its settings are every, at, when, after, follows, check, files, limit, cooldown, between, wake, name.");
  });
});

test("an answer to a message from a scheduled conversation shows the character the message it answers, the chat logs link the two, and the schedule's next wake is told what was said and answered", async () => {
  await withCharacter(async (h) => {
    const { runtime, workspace, say, script, thread } = h;
    await put(workspace, "lamp.md", LAMP);
    await say("hello");
    script.sends = "The lamp is low.\nShall I buy oil?";
    await fires(runtime, 10);
    const asked = (await thread("lamp")).findLast((message) => message.origin === "autonomous" && message.role === "assistant");
    expect(asked).toBeDefined();
    at(12);
    await say("Yes, buy oil.", "main", { thread: "lamp", msg_id: asked?.msg_id ?? "" });
    const answered = (await thread("main")).find((message) => message.content === "Yes, buy oil.");
    expect(answered?.responds_to).toMatchObject({ thread: "lamp", msg_id: asked?.msg_id, feed: "lamp", text: "The lamp is low.\nShall I buy oil?" });
    expect(textOf(script.replies.at(-1) as SidecarRequest)).toContain('[This answers your message in the scheduled conversation "lamp", from Friday 2026-10-30 · 12:10 PM:]\n\n> The lamp is low.\n> Shall I buy oil?');
    expect(await chatLogRows(h.data, "ada", "SELECT thread, text, answers_thread, answers_message_id FROM messages WHERE answers_thread IS NOT NULL")).toEqual([
      { thread: "main", text: "Yes, buy oil.", answers_thread: "lamp", answers_message_id: asked?.msg_id },
    ]);

    await fires(runtime, 20);
    const next = opening(script.wakes.findLast((request) => request.context?.call_type === "wake"));
    expect(next).toContain("[Since the last wake here, User answered a message from this scheduled conversation in a chat thread. That conversation is in your chat logs.]");
    expect(next).toContain('[In "main" at Friday 2026-10-30 · 12:12 PM, User answered your message from Friday 2026-10-30 · 12:10 PM:]\n\n> Yes, buy oil.\n\n[You replied there:]\n\n> reply to: Yes, buy oil.');

    await fires(runtime, 30);
    expect(opening(script.wakes.findLast((request) => request.context?.call_type === "wake"))).not.toContain("answered your message");
  });
});

test("the message an answer quotes is kept whole up to 4000 characters and cut with an ellipsis past that, counting characters, not code units", async () => {
  await withCharacter(async (h) => {
    const { runtime, workspace, say, script, thread } = h;
    await put(workspace, "lamp.md", LAMP);
    await say("hello");
    const quoted = async (minute: number, sent: string) => {
      script.sends = sent;
      await fires(runtime, minute);
      const asked = (await thread("lamp")).findLast((message) => message.origin === "autonomous" && message.role === "assistant");
      at(minute + 1);
      await say(`Seen at ${String(minute)}.`, "main", { thread: "lamp", msg_id: asked?.msg_id ?? "" });
      return (await thread("main")).find((message) => message.content === `Seen at ${String(minute)}.`)?.responds_to?.text;
    };
    expect(await quoted(10, `a${"🕯".repeat(3999)}`)).toBe(`a${"🕯".repeat(3999)}`);
    expect(await quoted(20, `b${"🕯".repeat(4000)}`)).toBe(`b${"🕯".repeat(3999)}…`);
  });
});

test("an answer is refused for a message that isn't in a scheduled conversation, and nothing is written", async () => {
  await withCharacter(async (h) => {
    const { runtime, workspace, say, thread } = h;
    await put(workspace, "lamp.md", LAMP);
    await say("hello");
    await fires(runtime, 10);
    const chat = (await thread("main"))[0];
    expect(String(await rejectionOf(say("about that", "main", { thread: "main", msg_id: chat?.msg_id ?? "" })))).toBe("RespondsToError: \"main\" isn't one of ada's scheduled conversations, so there is nothing there to respond to.");
    expect(String(await rejectionOf(say("about that", "main", { thread: "lamp", msg_id: "m_nowhere" })))).toBe("RespondsToError: The message you are responding to is no longer in \"lamp\".");
    expect((await thread("main")).map((message) => message.content)).toEqual(["hello", "reply to: hello"]);
  });
});

test("a message a scheduled wake sends to a chat thread links back to the wake it came from and says what set it off, which a later reply there is shown above it", async () => {
  await withCharacter(async (h) => {
    const { runtime, workspace, say, script, thread } = h;
    await put(workspace, "lamp.md", LAMP);
    await say("hello");
    script.beatTool = { name: "bash", input: { command: selfLine("send", "--to", "main", "Come see the lamp.") } };
    script.sends = undefined;
    await fires(runtime, 10);
    const posted = (await thread("main")).find((message) => message.content === "Come see the lamp.");
    expect(posted?.wake).toEqual({ at: new Date(at10()).toISOString(), thread: "lamp", set_off: '[Your schedule "lamp" came due at Friday 2026-10-30 · 12:10 PM]' });
    at(15);
    await say("what about it?");
    expect(textOf(script.replies.at(-1) as SidecarRequest)).toContain('[wake · Friday 2026-10-30 · 12:10 PM]\n\n[Your schedule "lamp" came due at Friday 2026-10-30 · 12:10 PM]\nCome see the lamp.');
  });
});

function at10(): number {
  return Date.UTC(2026, 9, 30, 12, 10);
}

test("a thread opened to answer a scheduled conversation keeps the link, and only a scheduled conversation can be named for it", async () => {
  await withCharacter(async (h) => {
    const { runtime, workspace, say, command } = h;
    await put(workspace, "lamp.md", LAMP);
    await say("hello");
    await fires(runtime, 10);
    const made = await command("create_thread", { name: "oil", pins: ["lamp.md"], from_schedule: "lamp" });
    expect(made.type).toBe("command_output");
    expect(record(h, "oil")).toMatchObject({ id: "oil", pins: ["lamp.md"], from_schedule: "lamp" });
    expect(record(h, "oil")?.feed).toBeUndefined();
    const refused = await command("create_thread", { name: "wick", from_schedule: "main" });
    expect(refused.type === "error" ? refused.message : "").toContain(`"main" isn't one of ada's scheduled conversations`);
    expect(record(h, "wick")).toBeUndefined();
    await runtime.autonomy.runDue();
  });
});

test("a thread opened to answer a schedule keeps its files where the schedule's file has moved to and as its files change, around the files of its own", async () => {
  await withCharacter(async (h) => {
    const { runtime, workspace, say, command } = h;
    await put(workspace, "lamp.md", "---\nscheduled:\n  every: 10m\n  files: [wick.md]\n---\nTrim the lamp.\n");
    for (const file of ["wick.md", "notes.md", "plan.md", "shed/wick.md"]) await put(workspace, file, "Notes.\n");
    await say("hello");
    await fires(runtime, 10);
    expect((await command("create_thread", { name: "oil", pins: ["notes.md", "lamp.md", "wick.md", "plan.md"], from_schedule: "lamp" })).type).toBe("command_output");
    expect((await command("create_thread", { name: "own", pins: ["lamp.md"] })).type).toBe("command_output");
    await rm(join(workspace, "lamp.md"));
    await put(workspace, "shed/lamp.md", "---\nscheduled:\n  every: 10m\n  files: [wick.md, \"!date\"]\n---\nTrim the lamp.\n");
    await fires(runtime, 20);
    expect(record(h, "oil")?.pins).toEqual(["notes.md", "shed/lamp.md", "shed/wick.md", "!cd 'shed' && date", "plan.md"]);
    expect(record(h, "own")?.pins).toEqual(["lamp.md"]);

    await command("thread_pins", { name: "oil", pins: ["notes.md"] });
    await put(workspace, "shed/lamp.md", "---\nscheduled:\n  every: 10m\n---\nTrim the lamp.\n");
    await fires(runtime, 30);
    expect(record(h, "oil")?.pins).toEqual(["notes.md"]);
  });
});

test("shore self wake --run takes text, and the wake of the schedule is told it under the file's text", async () => {
  await withCharacter(async (h) => {
    const { runtime, workspace, say, script, thread } = h;
    await put(workspace, "lamp.md", LAMP);
    script.replyTool = { name: "bash", input: { command: selfLine("wake", "--run", "lamp", "Use the new wick.") } };
    await say("hello");
    expect(lastToolResult(await thread("main"))?.failed).toBe(false);
    expect(runtime.autonomy.askedWakes("ada").map((wake) => [wake.schedule, wake.text])).toEqual([["lamp", "Use the new wick."]]);
    at(1);
    await runtime.autonomy.runDue();
    const shown = opening(script.wakes[0]);
    expect(shown).toContain("Trim the lamp.\n\n[What you added when you asked for this wake:]\n\nUse the new wick.");
    expect(script.wakes[0]?.context?.thread).toBe("lamp");
  });
});

test("a schedule without a check says only that it came due, and one with a check and no text shows no file", async () => {
  await withCharacter(async ({ runtime, script, workspace, say }) => {
    await put(workspace, "lamp.md", "---\nscheduled:\n  every: 10m\n---\nTrim the lamp.\n");
    await say("hello");
    await fires(runtime, 10);
    expect(opening(script.wakes[0])).toContain('[Your schedule "lamp" came due at Friday 2026-10-30 · 12:10 PM]\n\n[This is its file, `lamp.md`:]\n\nTrim the lamp.');
  });

  await withCharacter(async ({ runtime, script, workspace, say }) => {
    await put(workspace, "tide.md", "---\nscheduled:\n  every: 10m\n  check: echo the tide is out\n---\n");
    await say("hello");
    await fires(runtime, 10);
    const woken = opening(script.wakes[0]);
    expect(woken).toContain('[Your schedule "tide" came due at Friday 2026-10-30 · 12:10 PM, and its check printed: the tide is out]');
    expect(woken).not.toContain("This is its file");
  });
});

test("a reply written while a wake runs in a scheduled conversation is told where it runs and that she asked for it, and it isn't told twice", async () => {
  await withCharacter(async ({ runtime, script, say, thread }) => {
    script.replyTool = { name: "bash", input: { command: selfLine("wake", "Check the oven.") } };
    await say("hello");
    script.replyTool = undefined;
    const first = hold();
    script.beatHeld = first;
    at(1);
    const waking = runtime.autonomy.runDue();
    await first.started.promise;
    at(2);
    await say("is it done?");
    await say("and now?");
    first.release.resolve();
    await waking;
    expect(textOf(script.replies.at(-2) as SidecarRequest)).toContain('[A wake of yours that you asked for in "one-offs" has been running since Friday 2026-10-30 · 12:01 PM. It can\'t see this conversation. It is only told that a message arrived.]');
    expect((await thread("main")).filter((message) => message.wake_running !== undefined).map((message) => message.content)).toEqual(["is it done?"]);
  });
});

test("purging a message in a scheduled conversation while a wake runs there waits for the wake to end and leaves it alone", async () => {
  await withCharacter(async ({ runtime, script, workspace, say, thread, command }) => {
    await put(workspace, "lamp.md", LAMP);
    await say("hello");
    script.sends = "Part one.";
    await fires(runtime, 10);
    const sent = (await thread("lamp")).find((message) => message.content === "Part one.");
    script.sends = "Part two.";
    const first = hold();
    script.beatHeld = first;
    const waking = fires(runtime, 20);
    await first.started.promise;
    const purging = command("purge", { refs: [sent?.msg_id ?? ""] }, "lamp");
    first.release.resolve();
    await waking;
    expect((await purging).type).toBe("command_output");
    expect(sentIn(await thread("lamp"))).toEqual(["Part two."]);
    expect(runtime.autonomy.log("ada", 100).filter((event) => /stopped|changed while it ran/.test(event.detail))).toEqual([]);
  });
});

test("deleting a wake in a scheduled conversation takes its working, what it sent and the file it changed, and deleting one while another runs there waits for it to end and leaves it alone", async () => {
  await withCharacter(async ({ runtime, script, workspace, say, thread, command }) => {
    await put(workspace, "lamp.md", LAMP);
    await say("hello");
    script.sends = "Part one.";
    await fires(runtime, 10);
    const earlier = (await thread("lamp")).find((message) => message.role === "user" && message.origin === "autonomous");

    script.beatTool = { name: "bash", input: { command: "printf 'Pip' > cat.md" } };
    script.sends = "The cat is called Pip.";
    const first = hold();
    script.beatHeld = first;
    const waking = fires(runtime, 20);
    await first.started.promise;
    const deleting = command("delete_wake", { ref: earlier?.msg_id }, "lamp");
    first.release.resolve();
    await waking;
    expect((await deleting).type).toBe("command_output");
    expect(sentIn(await thread("lamp"))).toEqual(["The cat is called Pip."]);
    expect(runtime.autonomy.log("ada", 100).filter((event) => /stopped|changed while it ran/.test(event.detail))).toEqual([]);
    expect(await Bun.file(join(workspace, "cat.md")).text()).toBe("Pip");

    const later = (await thread("lamp")).find((message) => message.role === "user" && message.origin === "autonomous");
    expect(await command("delete_wake", { ref: later?.msg_id }, "lamp")).toMatchObject({ type: "command_output", data: { threads: [{ thread: "lamp", workspace: { restored: ["cat.md"] } }] } });
    expect(await thread("lamp")).toEqual([]);
    expect(existsSync(join(workspace, "cat.md"))).toBe(false);
    expect(stored(await thread("main")).map(([, , content]) => content)).toEqual(["hello", "reply to: hello"]);
  });
});
