import { afterAll, afterEach, expect, setSystemTime, test } from "bun:test";
import { dirname } from "node:path";

import { registrationFor } from "../src/autonomy/registration.ts";
import { rebuildRequestFromDisk } from "../src/cache/rebuild.ts";
import { type AppConfig } from "../src/config/app.ts";
import { ConfigDuration } from "../src/config/duration.ts";
import { changeAlarms, withNewAlarm } from "../src/engine/alarms.ts";
import { markThreadRead, threadActivityNow } from "../src/engine/threads.ts";
import type { Message } from "../src/engine/types.ts";
import { stopBackgroundCompactions } from "../src/memory/compaction/background.ts";
import { restoreTestEnv } from "./support/env.ts";
import { NO_MCP } from "./support/rebuild.ts";
import { MINUTE, T0, archivedIn, at, compactByHand, keepNothing, repliedAt, turnsOf, withCharacter, type Harness } from "./support/character_world.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

function compactsWhenIdle(app: AppConfig): void {
  app.compaction.enabled = true;
  app.compaction.keep_recent_turns = 0;
  app.compaction.min_turns = 1;
  app.compaction.idle_after = ConfigDuration.fromSecs(50 * 60);
}

async function setAlarm(runtime: Harness["runtime"], data: string, minute: number, note: string): Promise<void> {
  await changeAlarms(data, "ada", (index) => ({ index: withNewAlarm(index, { at: T0 + minute * MINUTE, note, by: "character" }, T0).index, value: undefined }));
  expect(runtime.registry.listThreads("ada").some((record) => record.wake !== undefined)).toBe(false);
}

const shownIn = async (thread: (id: string) => Promise<readonly Message[]>): Promise<string[][]> =>
  (await thread("main")).map((message) => [message.role, message.origin ?? "", message.content]);

test("a reply the user never saw stays in home through idle compaction and the deep-idle archive after it", async () => {
  await withCharacter(async ({ runtime, data, script, say, thread }) => {
    markThreadRead(data, "ada", "main", T0 - MINUTE);
    await repliedAt(1, script, () => say("is the lamp lit?"));
    const unseen = [["assistant", "", "reply to: is the lamp lit?"]];

    at(60);
    await runtime.autonomy.runDue();
    expect(archivedIn(data)).toBe(1);
    expect(await shownIn(thread)).toEqual(unseen);

    at(25 * 60);
    await runtime.autonomy.runDue();
    expect(await shownIn(thread)).toEqual(unseen);
    expect(threadActivityNow(data, "ada", "main").unread).toBe(1);
  }, (app) => {
    compactsWhenIdle(app);
    app.compaction.archive_after = ConfigDuration.fromSecs(24 * 60 * 60);
  });
});

test("an idle conversation is compacted and later archived, which is announced", async () => {
  await withCharacter(async ({ runtime, data, script, say, thread }) => {
    const announced: unknown[][] = [];
    runtime.notifier.notify = (...told) => { announced.push(told); };
    await say("is the lamp lit?");
    await say("and the door?");
    markThreadRead(data, "ada", "main", T0 + MINUTE);

    at(49);
    await runtime.autonomy.runDue();
    expect(archivedIn(data)).toBe(0);

    at(50);
    await runtime.autonomy.runDue();
    expect(archivedIn(data)).toBe(1);
    expect(await shownIn(thread)).toEqual([["user", "", "and the door?"], ["assistant", "", "reply to: and the door?"]]);

    at(24 * 60 + 49);
    await runtime.autonomy.runDue();
    expect(await shownIn(thread)).toHaveLength(2);

    at(24 * 60 + 50);
    await runtime.autonomy.runDue();
    expect(await shownIn(thread)).toEqual([]);
    expect(archivedIn(data)).toBe(2);
    expect(announced.filter(([kind]) => kind === "compaction_complete")).toEqual([["compaction_complete", "Shore - ada", "Idle conversation compacted (2 messages)"]]);
    expect(script.wakes).toEqual([]);
  }, (app) => {
    compactsWhenIdle(app);
    app.compaction.keep_recent_turns = 1;
    app.compaction.min_turns = 2;
    app.compaction.archive_after = ConfigDuration.fromSecs(24 * 60 * 60);
  });
});

test("the wait before an idle conversation is compacted runs from the end of the character's reply, not from the user's message", async () => {
  await withCharacter(async ({ runtime, data, script, say }) => {
    const compactions = (): number => archivedIn(data);
    await repliedAt(20, script, () => say("is the lamp lit?"));
    at(69);
    await runtime.autonomy.runDue();
    expect(compactions()).toBe(0);
    at(70);
    await runtime.autonomy.runDue();
    expect(compactions()).toBe(1);
  }, compactsWhenIdle);
});

test("an idle conversation is compacted once the user has written min_turns turns in it, before or after a restart", async () => {
  const fewTurns = (app: AppConfig): void => {
    compactsWhenIdle(app);
    app.compaction.min_turns = 3;
  };
  const compactions = (data: string): number => archivedIn(data);
  let root = "";
  await withCharacter(async ({ runtime, data, say }) => {
    root = dirname(data);
    await say("one");
    at(4);
    await say("two");
    at(60);
    await runtime.autonomy.runDue();
    expect(compactions(data)).toBe(0);
  }, fewTurns);

  at(120);
  await withCharacter(async ({ runtime, data, say }) => {
    await runtime.autonomy.register(registrationFor("ada", runtime.registry.effectiveConfig("ada")));
    await runtime.autonomy.runDue();
    expect(compactions(data)).toBe(0);

    at(121);
    await say("three");
    at(180);
    await runtime.autonomy.runDue();
    expect(compactions(data)).toBe(1);
  }, fewTurns, root);

  at(0);
  await withCharacter(async ({ data, say }) => {
    root = dirname(data);
    for (const [minute, turn] of [[0, "one"], [1, "two"], [2, "three"]] as const) {
      at(minute);
      await say(turn);
    }
  }, fewTurns);
  at(120);
  await withCharacter(async ({ runtime, data }) => {
    await runtime.autonomy.register(registrationFor("ada", runtime.registry.effectiveConfig("ada")));
    await runtime.autonomy.runDue();
    expect(compactions(data)).toBe(1);
  }, fewTurns, root);
});

test("a side thread trimmed for room without compaction keeps its newest reply while the user hasn't read it", async () => {
  await withCharacter(async ({ runtime, data, script, say, thread }) => {
    await runtime.registry.createThread("ada", "side");
    markThreadRead(data, "ada", "side", T0 - MINUTE);
    await repliedAt(1, script, () => say(`${"the lamp ".repeat(80_000)}\nwhich lamp?`, "side"));

    expect((await thread("side")).map((message) => [message.role, message.content])).toEqual([["assistant", "reply to: which lamp?"]]);
    expect(threadActivityNow(data, "ada", "side").unread).toBe(1);
  }, (app) => {
    app.compaction.keep_recent_turns = 0;
  });
});

test("after a compaction that kept nothing, the next reply and the request rebuilt from disk open with how long it had been", async () => {
  await withCharacter(async ({ runtime, script, data, say, thread }) => {
    await say("goodnight");
    await compactByHand(runtime, "main");
    expect(await thread("main")).toEqual([]);

    at(300);
    await say("good morning");
    const opening: [role: string, text: string] = ["user", "[5 hours later · Friday 2026-10-30 · 5:00 PM]\n\ngood morning"];
    expect(turnsOf(script.replies.at(-1))[0]).toEqual(opening);

    const rebuilt = await rebuildRequestFromDisk("ada", data, runtime.config, { ...NO_MCP, thread: "main" });
    expect(turnsOf(rebuilt?.request)[0]).toEqual(opening);
  }, keepNothing);
});

test("an alarm wakes the character in a thread of its own, which the user is shown once the wake has written something, and the wake never compacts the thread it was in", async () => {
  await withCharacter(async ({ runtime, script, data, say, ring }) => {
    await say("hello");
    await stopBackgroundCompactions(data);
    const before = archivedIn(data);
    script.closing = "The keeper's log runs on. ".repeat(400).trim();
    await setAlarm(runtime, data, 20, "Read the keeper's log.");
    await ring(20);
    await stopBackgroundCompactions(data);
    const woken = runtime.registry.listThreads("ada").find((record) => record.wake !== undefined);
    expect(woken).toMatchObject({ id: "read-the-keeper-s-log", created_by: "character", auto_label: true, wake: { alarm: 1, note: "Read the keeper's log.", at: new Date(T0 + 20 * MINUTE).toISOString(), set: new Date(T0).toISOString() } });
    expect(woken).not.toHaveProperty("quiet");
    expect(archivedIn(data), "home isn't compacted by a wake elsewhere").toBe(before);
    const messages = await runtime.registry.getOrCreate("ada", woken?.id ?? "").then((engine) => engine.messages());
    expect(messages.map((message) => [message.role, message.origin ?? ""]), "the alarm's opening is the wake's, and the turn after it is an ordinary one").toEqual([["user", "autonomous"], ["assistant", ""], ["user", ""], ["assistant", ""]]);
    expect(script.wakes).toHaveLength(2);
  }, (app) => {
    app.compaction.enabled = true;
    app.compaction.keep_recent_turns = 0;
    app.compaction.min_turns = 1;
    app.compaction.max_turns = 1;
  });
});
