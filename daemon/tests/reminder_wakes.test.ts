import { afterAll, afterEach, expect, setSystemTime, spyOn, test } from "bun:test";

import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { readReminders, writeReminders, type ReminderRecord } from "../src/engine/reminders.ts";
import { systemToText } from "../src/llm/types.ts";
import { shoreLog } from "../src/log.ts";
import { NotificationService } from "../src/notifications.ts";
import { required } from "../src/util/required.ts";
import { restoreTestEnv } from "./support/env.ts";
import { at, T0, textOf, withCharacter } from "./support/character_world.ts";
import { until } from "./support/until.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

test("a reminder going off wakes the character in a new thread named from its note, tells every client the reminders and that thread changed, and passes on what the character wrote there", async () => {
  await withCharacter(async ({ runtime, data, events, script }) => {
    const notified = spyOn(NotificationService.prototype, "notify").mockImplementation(() => {});
    try {
      script.aside = "Let me look at the beds.";
      writeReminders(data, "ada", { version: 1, next_id: 2, reminders: [{ id: 1, at: new Date(T0 - 60_000).toISOString(), note: "Water the beans", created_at: new Date(T0 - 3_600_000).toISOString(), created_by: "character" }] });
      events.length = 0;
      await runtime.reminders.ring("ada", T0);
      const thread = runtime.registry.listThreads("ada").find((record) => record.wake?.reminder === 1)?.id;
      expect(thread).toBe("water-the-beans");
      expect(events.flatMap((event) => event.type === "reminders_changed" || event.type === "threads_changed" ? [[event.type, event.character, "thread" in event ? event.thread : null]] : [])).toEqual([
        ["reminders_changed", "ada", null], ["threads_changed", "ada", "water-the-beans"], ["threads_changed", "ada", "water-the-beans"],
      ]);
      expect(notified.mock.calls).toEqual([["ada", "autonomous_message", "Shore - ada", "Let me look at the beds.\n\nDone.", undefined, "water-the-beans"]]);
      expect(runtime.registry.listThreads("ada").find((record) => record.id === thread)?.quiet).toBeUndefined();
    } finally {
      notified.mockRestore();
    }
  });
});

test("the first reply in a thread a wake opened sends everything the wake sent, word for word, before the new message", async () => {
  await withCharacter(async ({ runtime, data, script, say }) => {
    writeReminders(data, "ada", { version: 1, next_id: 2, reminders: [{ id: 1, at: new Date(T0 - 60_000).toISOString(), note: "Water the beans", created_at: new Date(T0 - 3_600_000).toISOString(), created_by: "character" }] });
    await runtime.reminders.ring("ada", T0);
    await say("thanks", "water-the-beans");
    const [wake, reply] = [required(script.wakes.at(-1)), required(script.replies.at(-1))];
    expect(reply.messages.slice(0, wake.messages.length).map(({ role, content }) => ({ role, content }))).toEqual(wake.messages.map(({ role, content }) => ({ role, content })));
    expect(reply.messages.length).toBe(wake.messages.length + 2);
    expect(reply.system).toEqual(wake.system);
  });
});

test("a wake that writes nothing tells no one, and leaves its thread marked as one the character kept to itself", async () => {
  await withCharacter(async ({ runtime, data, events, script }) => {
    const notified = spyOn(NotificationService.prototype, "notify").mockImplementation(() => {});
    try {
      script.closing = "";
      writeReminders(data, "ada", { version: 1, next_id: 2, reminders: [{ id: 1, at: new Date(T0 - 60_000).toISOString(), note: "Look at the sky", created_at: new Date(T0 - 3_600_000).toISOString(), created_by: "character" }] });
      events.length = 0;
      await runtime.reminders.ring("ada", T0);
      expect(notified.mock.calls).toEqual([]);
      expect(events.filter((event) => event.type === "threads_changed").length).toBe(1);
      expect(runtime.registry.listThreads("ada").find((record) => record.id === "look-at-the-sky")?.quiet).toBe(true);
    } finally {
      notified.mockRestore();
    }
  });
});

test("each thread a repeating reminder starts is named from what the character wrote in it, by the model or else from its first words, and from the reminder's note only when it wrote nothing", async () => {
  await withCharacter(async ({ runtime, data, script }) => {
    const notified = spyOn(NotificationService.prototype, "notify").mockImplementation(() => {});
    const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      const threads = () => runtime.registry.listThreads("ada");
      const woken = async (closing: string, title: string | Error): Promise<{ label: string | undefined; asked: string[] }> => {
        Object.assign(script, { closing, title, titles: [] });
        const before = new Set(threads().map((record) => record.id));
        writeReminders(data, "ada", { version: 1, next_id: 2, reminders: [{ id: 1, at: new Date(T0 - 60_000).toISOString(), every: "1h", note: "Maintenance, see to the jobs named below", check: "echo the backup is late", created_at: new Date(T0 - 3_600_000).toISOString(), created_by: "character" }] });
        await runtime.reminders.ring("ada", T0);
        const made = () => threads().find((record) => !before.has(record.id));
        await until(() => made()?.label !== undefined, "the wake's thread being named");
        return { label: made()?.label, asked: script.titles.map((request) => request.messages[0]?.content.flatMap((block) => block.type === "text" ? [block.text] : [])[0] ?? "") };
      };
      expect(await woken("The backup ran out of disk.", "{\"title\": \"Backup disk full\"}")).toEqual({ label: "Backup disk full", asked: ["ada: The backup ran out of disk."] });
      expect(await woken("The index was stale, so I rebuilt it.", "{\"title\": \"Stale index\"}")).toEqual({ label: "Stale index", asked: ["ada: The index was stale, so I rebuilt it."] });
      expect(await woken("Two certificates expire on Friday, both renewed.", new Error("overloaded"))).toEqual({ label: "Two certificates expire on Friday, both…", asked: ["ada: Two certificates expire on Friday, both renewed."] });
      expect(await woken("", "{\"title\": \"Unused\"}")).toEqual({ label: "Maintenance, see to the jobs named…", asked: [] });
      expect(warned.mock.calls.length, "only the call that failed is warned about").toBe(1);
    } finally {
      warned.mockRestore();
      notified.mockRestore();
    }
  });
});

test("a check that fails is in the prompt of the next thread the character is in, until a run of it works", async () => {
  await withCharacter(async ({ runtime, data, script, say, workspace }) => {
    await runtime.registry.createThread("ada", "after", {});
    await runtime.registry.createThread("ada", "later", {});
    writeReminders(data, "ada", { version: 1, next_id: 2, reminders: [{ id: 1, at: new Date(T0 - 60_000).toISOString(), every: "1h", note: "Look after the jobs", check: "test -e fixed || { echo broken on purpose >&2; exit 3; }", created_at: new Date(T0 - 3_600_000).toISOString(), created_by: "character" }] });
    const reminderLines = async (thread: string): Promise<string[]> => {
      await say("hello", thread);
      const lines = systemToText(script.replies.at(-1)?.system).split("\n");
      const first = lines.findIndex((line) => line.startsWith("- #1 "));
      return lines.slice(first, first + 2).map((line) => line.replace(/\w+ \d{4}-\d\d-\d\d · \d+:\d\d [AP]M/u, "<when>"));
    };
    await runtime.reminders.ring("ada", T0);
    expect(script.wakes).toEqual([]);
    const [reminder, failure] = await reminderLines("after");
    expect(reminder).toBe("- #1 <when>, every 1h: Look after the jobs");
    expect(failure).toMatch(/^ {2}Check failed <when>: .*exited with status 3: broken on purpose$/u);
    await writeFile(join(workspace, "fixed"), "");
    await runtime.reminders.ring("ada", T0 + 3_600_000);
    expect(await reminderLines("later")).toEqual(["- #1 <when>, every 1h: Look after the jobs", ""]);
  });
});

const once = (more: Partial<ReminderRecord> = {}): ReminderRecord => ({ id: 1, at: new Date(T0 - 60_000).toISOString(), note: "The download is done, go tell Sam", created_at: new Date(T0 - 3_600_000).toISOString(), created_by: "character", ...more });

const TOLD = "the-download-is-done-go";

test("a reminder that goes off once and whose check fails wakes the character, which reads that the check failed before it reads the note", async () => {
  await withCharacter(async ({ runtime, data, script }) => {
    writeReminders(data, "ada", { version: 1, next_id: 2, reminders: [once({ check: "echo no route to host >&2; exit 7" })] });
    await runtime.reminders.ring("ada", T0);
    const opening = textOf(required(script.wakes[0]));
    expect(opening).toContain("exited with status 7: no route to host");
    expect(opening.indexOf("no route to host")).toBeLessThan(opening.indexOf("The download is done, go tell Sam"));
    expect(readReminders(data, "ada").reminders).toEqual([]);
  });
});

test("a reminder that goes off once is kept while the model can't be reached, and tried again in the same thread with one opening that says it is late, until a wake goes through", async () => {
  await withCharacter(async ({ runtime, data, script, thread, command }) => {
    const ring = async (minutes: number) => { at(minutes); await runtime.reminders.ring("ada", Date.now()); };
    const notified = spyOn(NotificationService.prototype, "notify").mockImplementation(() => {});
    const logged = spyOn(shoreLog, "error").mockImplementation(() => {});
    try {
      const listed = async () => (await command("list_reminders", {}) as unknown as { data: { reminders: { id: number; at: string; wake_failed?: { text: string; thread: string } }[] } }).data.reminders;
      writeReminders(data, "ada", { version: 1, next_id: 2, reminders: [once()] });
      script.fails = new Error("no internet");
      await ring(0);
      const [kept] = await listed();
      expect([kept?.id, kept?.at, kept?.wake_failed?.thread]).toEqual([1, new Date(T0 + 60_000).toISOString(), TOLD]);
      expect(kept?.wake_failed?.text).toContain("no internet");
      script.fails = new Error("no internet");
      await ring(1);
      expect((await listed())[0]?.at, "the second wait is longer").toBe(new Date(T0 + 3 * 60_000).toISOString());
      await ring(2);
      expect(script.wakes.length, "nothing is tried before its time").toBe(2);
      await ring(3);
      expect(await listed()).toEqual([]);
      expect(runtime.registry.listThreads("ada").filter((record) => record.wake !== undefined).map((record) => record.id)).toEqual([TOLD]);
      const messages = await thread(TOLD);
      expect(messages.filter((message) => message.origin === "autonomous" && message.role === "user").length, "one opening, not one for each try").toBe(1);
      const last = textOf(required(script.wakes.at(-1)));
      expect(last.match(/The download is done, go tell Sam/gu)?.length).toBe(1);
      expect(last).toContain("no internet");
      expect(script.calls.filter((call) => call.startsWith("wake")).length).toBe(script.wakes.length);
      expect(notified.mock.calls.filter(([, event]) => event === "autonomous_message")).toEqual([["ada", "autonomous_message", "Shore - ada", "Done.", undefined, TOLD]]);
    } finally {
      logged.mockRestore();
      notified.mockRestore();
    }
  });
});

test("a wake cut off partway is carried on in its thread, after what it had done, and only what it writes then is passed on", async () => {
  await withCharacter(async ({ data, script, thread, runtime }) => {
    const ring = async (minutes: number) => { at(minutes); await runtime.reminders.ring("ada", Date.now()); };
    const notified = spyOn(NotificationService.prototype, "notify").mockImplementation(() => {});
    const logged = spyOn(shoreLog, "error").mockImplementation(() => {});
    try {
      writeReminders(data, "ada", { version: 1, next_id: 2, reminders: [once()] });
      script.aside = "Let me look first.";
      script.beatHeld = { started: Promise.withResolvers(), release: Promise.withResolvers() };
      const beat = script.beatHeld;
      const rung = ring(0);
      await beat.started.promise;
      script.fails = new Error("no internet");
      beat.release.resolve();
      await rung;
      expect(notified.mock.calls.map(([, , , body]) => body)).toEqual(["Let me look first."]);
      script.aside = undefined;
      await ring(1);
      expect(readReminders(data, "ada").reminders).toEqual([]);
      expect(runtime.registry.listThreads("ada").filter((record) => record.wake !== undefined).length).toBe(1);
      const openings = (await thread(TOLD)).filter((message) => message.origin === "autonomous" && message.role === "user").map((message) => message.content);
      expect([openings.length, openings[0]?.includes("go tell Sam"), openings[1]?.includes("go tell Sam"), openings[1]?.includes("no internet")]).toEqual([2, true, false, true]);
      expect(required(script.wakes.at(-1)).messages.some((message) => message.content.some((block) => block.type === "text" && block.text.includes("Let me look first.")))).toBe(true);
      expect(notified.mock.calls.map(([, , , body]) => body)).toEqual(["Let me look first.", "Done."]);
    } finally {
      logged.mockRestore();
      notified.mockRestore();
    }
  });
});
