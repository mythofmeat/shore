import { afterAll, afterEach, expect, setSystemTime, spyOn, test } from "bun:test";

import { writeAlarms } from "../src/engine/alarms.ts";
import { NotificationService } from "../src/notifications.ts";
import { restoreTestEnv } from "./support/env.ts";
import { T0, withCharacter } from "./support/character_world.ts";
import { shellCall } from "./support/self.ts";
import { until } from "./support/until.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

test("a thread the character starts with only its first message is named by the model, and every client hears when it is", async () => {
  await withCharacter(async ({ runtime, script, say, fromReplies }) => {
    script.replyTool = shellCall("thread", "new", "Plant the garlic before the frost");
    await say("start a thread about the garlic");
    const record = () => runtime.registry.listThreads("ada").find((each) => each.id === "plant-the-garlic-before-the");
    await until(() => record()?.label !== undefined, "the thread being named");
    expect(record()?.auto_label).toBe(true);
    expect(fromReplies.filter((event) => event.type === "threads_changed" && event.thread === "plant-the-garlic-before-the").length, "once for the thread, once for its name").toBe(2);
  });
});

test("writing in a thread a wake kept to itself brings it out of quiet, and the wake's own reply doesn't", async () => {
  await withCharacter(async ({ runtime, data, script, say }) => {
    const notified = spyOn(NotificationService.prototype, "notify").mockImplementation(() => {});
    try {
      script.closing = "";
      writeAlarms(data, "ada", { version: 1, next_id: 2, alarms: [{ id: 1, at: new Date(T0 - 60_000).toISOString(), note: "Look at the sky", created_at: new Date(T0 - 3_600_000).toISOString(), created_by: "character" }] });
      await runtime.alarms.ring("ada", T0);
      const quiet = () => runtime.registry.listThreads("ada").find((each) => each.id === "look-at-the-sky")?.quiet;
      expect(quiet()).toBe(true);
      await say("what did you see?", "look-at-the-sky");
      expect(quiet()).toBeUndefined();
    } finally {
      notified.mockRestore();
    }
  });
});

test("making a project and cancelling an alarm from a client tells every client which changed, and a client's project files are not held to what the character may run", async () => {
  await withCharacter(async ({ data, command, events }) => {
    writeAlarms(data, "ada", { version: 1, next_id: 2, alarms: [{ id: 1, at: new Date(T0 + 60_000).toISOString(), note: "Look at the sky", created_at: new Date(T0).toISOString(), created_by: "character" }] });
    events.length = 0;
    expect(await command("create_project", { name: "Garden", files: ["!date"] })).toMatchObject({ type: "command_output" });
    expect(await command("cancel_alarm", { id: 1 })).toMatchObject({ type: "command_output" });
    expect(events.filter((event) => event.type === "projects_changed" || event.type === "alarms_changed")).toEqual([
      { type: "projects_changed", character: "ada" }, { type: "alarms_changed", character: "ada" },
    ]);
  }, (app) => { app.tools.enabled = ["read"]; });
});
