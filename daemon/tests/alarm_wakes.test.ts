import { afterAll, afterEach, expect, setSystemTime, spyOn, test } from "bun:test";

import { writeAlarms } from "../src/engine/alarms.ts";
import { NotificationService } from "../src/notifications.ts";
import { restoreTestEnv } from "./support/env.ts";
import { T0, withCharacter } from "./support/character_world.ts";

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
