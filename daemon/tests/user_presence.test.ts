import { afterAll, afterEach, expect, setSystemTime, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { changePresence, lastSeen, presence, presenceState } from "../src/autonomy/presence.ts";
import { ThreadUnreadTracker } from "../src/handler/thread_unread.ts";
import type { SidecarRequest } from "../src/llm/types.ts";
import { type ShoreRuntime } from "../src/runtime.ts";
import { restoreTestEnv } from "./support/env.ts";
import { MINUTE, T0, at, firedOf, lastToolResult, textOf, times, withCharacter, withTriggers } from "./support/wakes.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

test("the user's statuses reach a conversation with their next message after any change, once, and a clearing once", async () => {
  let root = "";
  await withCharacter(async ({ script, data, say, thread }) => {
    root = dirname(data);
    const last = (): string => textOf(script.replies.at(-1) as SidecarRequest);
    await say("hello");
    expect(last()).not.toContain("status");
    changePresence(data, { on: ["home"] }, T0 + 5 * MINUTE);
    at(15);
    await say("you up?");
    expect(last()).toEndWith('[Their status: "home" for 10 minutes]\nyou up?');
    at(16);
    await say("hello?");
    expect(times(last(), "Their status")).toBe(1);

    changePresence(data, { on: ["on the couch", "sick"] }, T0 + 20 * MINUTE);
    at(25);
    await say("back at it");
    expect(last()).toEndWith('[Their status: "home" for 20 minutes, "on the couch" for 5 minutes, "sick" for 5 minutes]\nback at it');
    changePresence(data, { on: ["in bed"], off: ["on the couch"] }, T0 + 26 * MINUTE);
    changePresence(data, { on: ["out"] }, T0 + 27 * MINUTE);
    changePresence(data, { off: ["out"] }, T0 + 28 * MINUTE);
    at(30);
    await say("moved");
    expect(last()).toEndWith('[Their status: "home" for 25 minutes, "sick" for 10 minutes, "in bed" for 4 minutes]\nmoved');
    changePresence(data, { clear: true }, T0 + 31 * MINUTE);
    at(32);
    await say("done for the day");
    expect(last()).toEndWith("[Their status was cleared a minute ago.]\ndone for the day");
    at(33);
    await say("night");
    expect(times(last(), "Their status")).toBe(4);
    expect((await thread("main")).flatMap((message) => message.presence === undefined ? [] : [[message.content, message.presence.statuses.map((status) => status.status).join(", ")]])).toEqual([
      ["you up?", "home"], ["back at it", "home, on the couch, sick"], ["moved", "home, sick, in bed"], ["done for the day", ""],
    ]);
  });

  await withCharacter(async ({ script, say }) => {
    at(40);
    await say("anything new?");
    const resumed = textOf(script.replies[0] as SidecarRequest);
    expect(resumed).toContain('[Their status: "home" for 10 minutes]\nyou up?');
    expect(times(resumed, "Their status")).toBe(4);
  }, undefined, root);
});

test("a wake starts with the user's statuses and how long each has been on while any is on, and a change sets off the trigger for it, which is told what went on and off", async () => {
  await withCharacter(async ({ runtime, script, workspace, data, say, wakeNow }) => {
    await writeFile(join(workspace, "TRIGGERS.toml"), `[status]\nwhen = "status_changed"\ncheck = 'printf "on: %s; added: %s; removed: %s" "$SHORE_USER_STATUSES" "$SHORE_USER_STATUSES_ADDED" "$SHORE_USER_STATUSES_REMOVED"'\n`);
    await say("hello");
    script.sends = undefined; script.closing = "Done.";
    at(1);
    await wakeNow();
    expect(textOf(script.wakes[0] as SidecarRequest)).not.toContain("status");

    changePresence(data, { on: ["home", "on the couch"] }, T0 + 2 * MINUTE);
    at(2);
    await runtime.triggers.tick();
    changePresence(data, { on: ["asleep"], off: ["on the couch"] }, T0 + 5 * MINUTE);
    await runtime.triggers.statusChanged();
    script.wakes.length = 0;
    at(65);
    await runtime.triggers.tick();
    await runtime.autonomy.runDue();
    expect(textOf(script.wakes[0] as SidecarRequest)).toContain(`in this thread.]\n\n[User's status: "home" for about an hour, "asleep" for about an hour]\n\n[Your trigger "status" fired at Friday 2026-10-30 · 1:05 PM: on: home\nasleep; added: asleep; removed: on the couch]\n\n[Current time: `);

    changePresence(data, { clear: true }, T0 + 70 * MINUTE);
    script.wakes.length = 0;
    at(130);
    await wakeNow();
    expect(textOf(script.wakes[0] as SidecarRequest)).not.toContain("User's status");
  }, withTriggers);
});

test("the user was last seen when they last wrote, or when a client of theirs last marked a thread read, and not when a reply is only asked for again", async () => {
  await withCharacter(async ({ data, say }) => {
    expect(lastSeen(data)).toBeUndefined();
    at(3);
    await say("hello");
    expect(lastSeen(data)).toBe(T0 + 3 * MINUTE);
    at(8);
    await say("");
    expect(lastSeen(data)).toBe(T0 + 3 * MINUTE);

    const reads = new ThreadUnreadTracker({ dataDir: data, broadcast: () => {}, now: () => T0 + 20 * MINUTE });
    reads.markRead("ada", "main", T0 + 15 * MINUTE);
    expect(lastSeen(data)).toBe(T0 + 20 * MINUTE);
  });
});

test("the presence command turns statuses on and off, and sets off the trigger for a change with what was on before", async () => {
  await withCharacter(async ({ runtime, workspace, data, say, command }) => {
    await writeFile(join(workspace, "TRIGGERS.toml"), `[status]\nwhen = "status_changed"\ncheck = 'echo "added: $SHORE_USER_STATUSES_ADDED"'\nwake = false\n`);
    await say("hello");
    at(1);
    await runtime.triggers.tick();
    expect((await command("presence", {}) as { data?: unknown }).data).toEqual({ statuses: [], history: [] });
    await runtime.triggers.tick();
    expect(await firedOf(runtime, "status")).toBe(0);

    at(5);
    const set = await command("presence", { on: ["  at work "] });
    expect(set).toMatchObject({ type: "command_output", name: "presence" });
    expect((set as { data?: unknown }).data).toEqual({ statuses: [{ status: "at work", set_at: new Date(T0 + 5 * MINUTE).toISOString() }], history: ["at work"] });
    expect(presence(data)?.statuses).toEqual([{ status: "at work", set_at: new Date(T0 + 5 * MINUTE).toISOString() }]);
    at(6);
    await runtime.triggers.tick();
    expect(await firedOf(runtime, "status")).toBe(1);

    at(7);
    const refused = await command("presence", { on: ["at work"], off: ["at work"] });
    expect(refused.type).toBe("error");
    expect(JSON.stringify(refused)).toContain(`\\"at work\\" can't be turned on and off at once`);
    expect((await command("presence", { forget: ["at work"] }) as { data?: unknown }).data).toMatchObject({ history: [] });
    await runtime.triggers.tick();
    expect(await firedOf(runtime, "status")).toBe(1);

    at(8);
    const cleared = await command("presence", { clear: true });
    expect((cleared as { data?: unknown }).data).toEqual({ statuses: [], history: [] });
    expect(presenceState(data).presence).toEqual({ statuses: [], changed_at: new Date(T0 + 8 * MINUTE).toISOString() });
    at(9);
    await runtime.triggers.tick();
    expect(await firedOf(runtime, "status")).toBe(2);
  }, withTriggers);
});

test("the activity record a start rebuilds holds the user's messages of the last ninety days and none from before", async () => {
  const counted = (runtime: ShoreRuntime): number | undefined => runtime.autonomy.activityStats("ada", T0)?.messageCount;
  const day = 24 * 60;
  let root = "";
  at(0);
  await withCharacter(async ({ runtime, script, data, say, thread }) => {
    root = dirname(data);
    await say("hello");
    at(2 * day);
    script.replyTool = { name: "read", input: { file_path: "SOUL.md" } };
    await say("two days on");
    expect(counted(runtime)).toBe(2);
    runtime.autonomy.wakeFor("ada", { name: "lamp", reason: "r", at: T0 + (2 * day + 20) * MINUTE, thread: "main" });
    at(2 * day + 20);
    await runtime.autonomy.runDue();
    expect((await thread("main")).filter((message) => message.role === "user").map((message) => message.origin === "autonomous" ? "wake" : message.content_blocks[0]?.type)).toEqual([
      "text", "text", "tool_result", "wake",
    ]);
    expect(counted(runtime)).toBe(2);
  });

  at(91 * day);
  await withCharacter(async ({ runtime, say }) => {
    await say("a season later");
    expect(counted(runtime)).toBe(2);
    at(91 * day + 1);
    await say("and again");
    expect(counted(runtime)).toBe(3);
  }, undefined, root);
});

test("the activity heatmap tells the character how many messages the user has sent, the figure the status shows", async () => {
  await withCharacter(async ({ runtime, script, say, thread }) => {
    await say("hello");
    at(1);
    await say("the beans are up");
    script.replyTool = { name: "activity_heatmap", input: { days: 7 } };
    at(2);
    await say("how often do we talk?");
    expect(runtime.autonomy.activityStats("ada", T0)?.messageCount).toBe(3);
    expect(String(lastToolResult(await thread("main"))?.text).split("\n")[0]).toBe("Activity over 7 days: 3 messages (3 total)");
  }, (app) => {
    app.tools.enabled = [...app.tools.enabled, "activity_heatmap"];
  });
});

test("a message is counted once in the character's activity record, whether it is the first after a start or follows a restart in the middle of a conversation", async () => {
  const counted = (runtime: ShoreRuntime): number | undefined => runtime.autonomy.activityStats("ada", T0)?.messageCount;
  let root = "";
  await withCharacter(async ({ runtime, data, say }) => {
    root = dirname(data);
    await runtime.registry.createThread("ada", "garden");
    await say("hello");
    expect(counted(runtime)).toBe(1);
    at(1);
    await say("the beans are up", "garden");
    at(2);
    await say("and the lamp?");
    expect(counted(runtime)).toBe(3);
  });

  await withCharacter(async ({ runtime, say, regenerate }) => {
    expect(counted(runtime)).toBeUndefined();
    at(10);
    await say("back again", "garden");
    expect(counted(runtime)).toBe(4);
    at(11);
    await say("and here");
    expect(counted(runtime)).toBe(5);
    await regenerate("main");
    expect(counted(runtime)).toBe(5);
  }, undefined, root);

  await withCharacter(async ({ runtime, regenerate }) => {
    at(20);
    await regenerate("main");
    expect(counted(runtime)).toBe(5);
  }, undefined, root);
});
