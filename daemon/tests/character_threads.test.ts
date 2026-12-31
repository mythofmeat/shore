import { afterAll, afterEach, expect, setSystemTime, spyOn, test } from "bun:test";

import { writeReminders } from "../src/engine/reminders.ts";
import { NotificationService } from "../src/notifications.ts";
import type { ThreadListing } from "../src/protocol/operations.ts";
import type { ServerMessage } from "../src/protocol/server.ts";
import { restoreTestEnv } from "./support/env.ts";
import { hold, T0, withCharacter } from "./support/character_world.ts";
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

test("a thread the user makes with a title is listed under it in its project, and keeps it once the character has replied", async () => {
  await withCharacter(async ({ command, say, script }) => {
    script.title = "By the model";
    await command("create_project", { name: "House" });
    const shown = (listing: ServerMessage) => (listing as unknown as { data: ThreadListing }).data.threads.filter((each) => each.id === "garden").map((each) => [each.label, each.project, each.turns]);
    expect(shown(await command("create_thread", { name: "garden", label: "The garden", project: "house" }))).toEqual([["The garden", "house", 0]]);
    await say("what goes in first?", "garden");
    await Bun.sleep(20);
    expect([shown(await command("list_threads", {})), script.titles.length]).toEqual([[["The garden", "house", 1]], 0]);
  });
});

test("a message in a thread is answered by its project's model with the thread's own effort, and with the project's effort where the thread has none", async () => {
  await withCharacter(async ({ command, say, script }) => {
    await command("create_project", { name: "House", model: "pinned", effort: "low" });
    for (const name of ["garden", "roof"]) await command("create_thread", { name, project: "house" });
    await command("thread_effort", { name: "garden", effort: "high" });
    for (const thread of ["garden", "roof", "main"]) await say("what goes in first?", thread);
    expect(script.replies.map((request) => [request.model, request.provider_options?.reasoning_effort])).toEqual([["claude-pinned", "high"], ["claude-pinned", "low"], ["claude-fixture", undefined]]);
  });
});

test("writing in a thread a wake kept to itself brings it out of quiet, and the wake's own reply doesn't", async () => {
  await withCharacter(async ({ runtime, data, script, say }) => {
    const notified = spyOn(NotificationService.prototype, "notifyUnread").mockImplementation(() => {});
    try {
      script.closing = "";
      writeReminders(data, "ada", { version: 1, next_id: 2, reminders: [{ id: 1, at: new Date(T0 - 60_000).toISOString(), note: "Look at the sky", created_at: new Date(T0 - 3_600_000).toISOString(), created_by: "character" }] });
      await runtime.reminders.ring("ada", T0);
      const quiet = () => runtime.registry.listThreads("ada").find((each) => each.id === "look-at-the-sky")?.quiet;
      expect(quiet()).toBe(true);
      await say("what did you see?", "look-at-the-sky");
      expect(quiet()).toBeUndefined();
    } finally {
      notified.mockRestore();
    }
  });
});

test("making a project and cancelling a reminder from a client tells every client which changed, and a client's project files are not held to what the character may run", async () => {
  await withCharacter(async ({ data, command, events }) => {
    writeReminders(data, "ada", { version: 1, next_id: 2, reminders: [{ id: 1, at: new Date(T0 + 60_000).toISOString(), note: "Look at the sky", created_at: new Date(T0).toISOString(), created_by: "character" }] });
    events.length = 0;
    expect(await command("create_project", { name: "Garden", files: ["!date"] })).toMatchObject({ type: "command_output" });
    expect(await command("cancel_reminder", { id: 1 })).toMatchObject({ type: "command_output" });
    expect(events.filter((event) => event.type === "projects_changed" || event.type === "reminders_changed")).toEqual([
      { type: "projects_changed", character: "ada" }, { type: "reminders_changed", character: "ada" },
    ]);
  }, (app) => { app.tools.enabled = ["read"]; });
});

test("a project's model is used by every thread in it without a model of its own, wakes included, and is named as where the chat model comes from", async () => {
  await withCharacter(async ({ data, script, say, command, runtime }) => {
    const notified = spyOn(NotificationService.prototype, "notifyUnread").mockImplementation(() => {});
    try {
      script.closing = "";
      const made = await command("create_project", { name: "Garden", model: "pinned" });
      expect(made).toMatchObject({ type: "command_output", data: { projects: [{ id: "garden", chat_model: "chat.pinned" }] } });
      await command("create_thread", { name: "beds", project: "garden" });
      await say("what goes in first?", "beds");
      await say("and here?");
      expect(script.replies.map((request) => request.model)).toEqual(["claude-pinned", "claude-fixture"]);
      const chat = async (thread: string) => {
        const listed = await command("list_models", {}, thread) as { data: { active: string; roles: { role: string; source: string }[] } };
        return [listed.data.active, listed.data.roles.find((role) => role.role === "chat")?.source];
      };
      expect([await chat("beds"), await chat("main")]).toEqual([["chat.pinned", "project Garden"], ["chat.fixture", "character"]]);

      writeReminders(data, "ada", { version: 1, next_id: 2, reminders: [{ id: 1, at: new Date(T0 - 60_000).toISOString(), note: "Water the beds", project: "garden", created_at: new Date(T0 - 3_600_000).toISOString(), created_by: "character" }] });
      await runtime.reminders.ring("ada", T0);
      expect([runtime.registry.listThreads("ada").find((each) => each.id === "water-the-beds")?.project, [...new Set(script.wakes.map((request) => request.model))]]).toEqual(["garden", ["claude-pinned"]]);

      await command("thread_model", { name: "beds", model: "fixture" });
      await say("and now?", "beds");
      expect([script.replies.at(-1)?.model, await chat("beds")]).toEqual(["claude-fixture", ["chat.fixture", "thread beds"]]);

      expect(await command("edit_project", { id: "garden", model: "nothing-like-it" })).toMatchObject({ type: "error" });
      const cleared = await command("edit_project", { id: "garden", model: "" }) as { data: { projects: object[] } };
      expect(cleared.data.projects[0]).not.toHaveProperty("chat_model");
      await command("thread_model", { name: "beds", model: null });
      expect(await chat("beds")).toEqual(["chat.fixture", "character"]);
    } finally {
      notified.mockRestore();
    }
  });
});

test("editing, deleting or purging a message, or choosing another response, stops the reply being written in its thread, keeps none of it, and makes the change", async () => {
  type Said = [words: string, response: number | undefined];
  const hello: Said = ["Hello", undefined];
  const beans: Said = ["And the beans?", undefined];
  const changes: [name: string, args: Record<string, unknown>, left: Said[]][] = [
    ["edit", { ref: "-2", content: "Hello again" }, [hello, ["Hello again", 1], beans]],
    ["delete", { refs: ["-2"] }, [hello, beans]],
    ["alt", { ref: "-2", direction: "prev" }, [hello, ["reply to: Hello", 0], beans]],
    ["purge", { refs: ["-2"] }, [hello, beans]],
  ];
  for (const [name, args, left] of changes) {
    await withCharacter(async ({ script, say, regenerate, thread, command }) => {
      const kept = async () => (await thread("main")).map((message): Said => [message.content, message.alt_index]);
      await say("Hello");
      await regenerate("main");
      const held = hold();
      Object.assign(script, { held, begins: "Water the", cutOff: true });
      const replying = say("And the beans?").then(() => "finished", String);
      await held.started.promise;
      expect(await kept(), name).toEqual([hello, ["reply to: Hello", 1], beans]);
      const unstopped = setTimeout(held.release.resolve, 1_000);
      expect(await command(name, args), name).toMatchObject({ type: "command_output" });
      expect([await replying, await kept()], name).toEqual(["AbortError: Conversation was rewritten", left]);
      clearTimeout(unstopped);
    });
  }
});
