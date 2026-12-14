import { afterAll, afterEach, expect, setSystemTime, spyOn, test } from "bun:test";

import { writeAlarms } from "../src/engine/alarms.ts";
import { shoreLog } from "../src/log.ts";
import { NotificationService } from "../src/notifications.ts";
import { restoreTestEnv } from "./support/env.ts";
import { T0, withCharacter } from "./support/character_world.ts";
import { until } from "./support/until.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

test("an alarm going off wakes the character in a new thread named from its note, tells every client the alarms and that thread changed, and passes on what the character wrote there", async () => {
  await withCharacter(async ({ runtime, data, events, script }) => {
    const notified = spyOn(NotificationService.prototype, "notify").mockImplementation(() => {});
    try {
      script.aside = "Let me look at the beds.";
      writeAlarms(data, "ada", { version: 1, next_id: 2, alarms: [{ id: 1, at: new Date(T0 - 60_000).toISOString(), note: "Water the beans", created_at: new Date(T0 - 3_600_000).toISOString(), created_by: "character" }] });
      events.length = 0;
      await runtime.alarms.ring("ada", T0);
      const thread = runtime.registry.listThreads("ada").find((record) => record.wake?.alarm === 1)?.id;
      expect(thread).toBe("water-the-beans");
      expect(events.flatMap((event) => event.type === "alarms_changed" || event.type === "threads_changed" ? [[event.type, event.character, "thread" in event ? event.thread : null]] : [])).toEqual([
        ["alarms_changed", "ada", null], ["threads_changed", "ada", "water-the-beans"], ["threads_changed", "ada", "water-the-beans"],
      ]);
      expect(notified.mock.calls).toEqual([["ada", "autonomous_message", "Shore - ada", "Let me look at the beds.\n\nDone."]]);
      expect(runtime.registry.listThreads("ada").find((record) => record.id === thread)?.quiet).toBeUndefined();
    } finally {
      notified.mockRestore();
    }
  });
});

test("a wake that writes nothing tells no one, and leaves its thread marked as one the character kept to itself", async () => {
  await withCharacter(async ({ runtime, data, events, script }) => {
    const notified = spyOn(NotificationService.prototype, "notify").mockImplementation(() => {});
    try {
      script.closing = "";
      writeAlarms(data, "ada", { version: 1, next_id: 2, alarms: [{ id: 1, at: new Date(T0 - 60_000).toISOString(), note: "Look at the sky", created_at: new Date(T0 - 3_600_000).toISOString(), created_by: "character" }] });
      events.length = 0;
      await runtime.alarms.ring("ada", T0);
      expect(notified.mock.calls).toEqual([]);
      expect(events.filter((event) => event.type === "threads_changed").length).toBe(1);
      expect(runtime.registry.listThreads("ada").find((record) => record.id === "look-at-the-sky")?.quiet).toBe(true);
    } finally {
      notified.mockRestore();
    }
  });
});

test("each thread a repeating alarm starts is named from what the character wrote in it, by the model or else from its first words, and from the alarm's note only when it wrote nothing", async () => {
  await withCharacter(async ({ runtime, data, script }) => {
    const notified = spyOn(NotificationService.prototype, "notify").mockImplementation(() => {});
    const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      const threads = () => runtime.registry.listThreads("ada");
      const woken = async (closing: string, title: string | Error): Promise<{ label: string | undefined; asked: string[] }> => {
        Object.assign(script, { closing, title, titles: [] });
        const before = new Set(threads().map((record) => record.id));
        writeAlarms(data, "ada", { version: 1, next_id: 2, alarms: [{ id: 1, at: new Date(T0 - 60_000).toISOString(), every: "1h", note: "Maintenance, see to the jobs named below", check: "echo the backup is late", created_at: new Date(T0 - 3_600_000).toISOString(), created_by: "character" }] });
        await runtime.alarms.ring("ada", T0);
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
