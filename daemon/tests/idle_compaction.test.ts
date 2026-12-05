import { afterAll, afterEach, expect, setSystemTime, test } from "bun:test";
import { dirname } from "node:path";

import { registrationFor } from "../src/autonomy/registration.ts";
import { rebuildRequestFromDisk } from "../src/cache/rebuild.ts";
import { type AppConfig } from "../src/config/app.ts";
import { ConfigDuration } from "../src/config/duration.ts";
import { isWakeOpener, markThreadRead, threadActivityNow } from "../src/engine/threads.ts";
import type { Message } from "../src/engine/types.ts";
import type { SidecarRequest } from "../src/llm/types.ts";
import { stopBackgroundCompactions } from "../src/memory/compaction/background.ts";
import { characterWorkspace } from "../src/tools/character_workspace.ts";
import { recordedTurns, replyVersions, workspaceTurnsFor } from "../src/tools/workspace_turns.ts";
import { restoreTestEnv } from "./support/env.ts";
import { NO_MCP } from "./support/rebuild.ts";
import { MINUTE, T0, archivedIn, at, compactByHand, hold, keepNothing, repliedAt, said, setOffBy, textOf, turnsOf, wakeShown, withCharacter, wroteLast, type Harness } from "./support/wakes.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

function compactsWhenIdle(app: AppConfig): void {
  app.compaction.enabled = true;
  app.compaction.keep_recent_turns = 0;
  app.compaction.min_turns = 1;
  app.compaction.idle_after = ConfigDuration.fromSecs(50 * 60);
}

const shownIn = async (thread: (id: string) => Promise<readonly Message[]>): Promise<string[][]> =>
  (await thread("main")).map((message) => [message.role, message.origin ?? "", message.content]);

interface WakesIn {
  wake: (minute: number, closing: string, sends?: string) => Promise<void>;
  openers: () => Promise<string[]>;
}

async function wakesIn(name: string, compaction: boolean, configure: (app: AppConfig) => void, run: (h: Harness, wakes: WakesIn) => Promise<void>): Promise<void> {
  await withCharacter(async (h) => {
    await h.runtime.registry.createThread("ada", name, { compaction });
    await h.say("hello");
    await run(h, {
      wake: async (minute, closing, sends) => {
        h.script.closing = closing;
        h.script.sends = sends;
        h.runtime.autonomy.wakeFor("ada", { name: "show", reason: `at ${String(minute)}`, at: T0 + minute * MINUTE, thread: name });
        at(minute);
        await h.runtime.autonomy.runDue();
        await stopBackgroundCompactions(h.data);
      },
      openers: async () => (await h.thread(name)).filter(isWakeOpener).map((message) => /fired at [^:]+:\d\d [AP]M: at (\d+)\]/.exec(message.content)?.[1] ?? ""),
    });
  }, (app) => {
    app.compaction.enabled = true;
    app.compaction.min_turns = 1;
    app.triggers.max_idle_wakes = 10;
    configure(app);
  });
}

test("a wake's message that lands in home just before idle compaction stays there unread, and the next reply has it in context", async () => {
  await withCharacter(async ({ data, script, say, wakeNow, thread }) => {
    await say("the keeper's name is Mara");
    markThreadRead(data, "ada", "main", T0);

    at(60);
    await wakeNow();

    expect(archivedIn(data)).toBe(1);
    expect(await shownIn(thread)).toEqual([["assistant", "autonomous", "I found the keeper's log."]]);
    expect(threadActivityNow(data, "ada", "main").unread).toBe(1);

    at(8 * 60);
    await say("good morning");
    const next = script.replies.at(-1) as SidecarRequest;
    expect(next.messages[0]?.role).toBe("user");
    expect(textOf(next)).toContain("I found the keeper's log.");
  }, compactsWhenIdle);
});

test("a reply the user never saw stays in home through idle compaction and the deep-idle archive after it", async () => {
  await withCharacter(async ({ runtime, data, script, say, thread }) => {
    markThreadRead(data, "ada", "main", T0 - MINUTE);
    await repliedAt(1, script, () => say("is the lamp lit?"));
    runtime.autonomy.forceDormancy("ada", "dormant");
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

test("with triggers off an idle conversation is still compacted and later archived, which is announced, and nothing wakes the character", async () => {
  await withCharacter(async ({ runtime, data, script, say, thread }) => {
    const announced: unknown[][] = [];
    runtime.notifier.notify = (...told) => { announced.push(told); };
    await say("is the lamp lit?");
    await say("and the door?");
    markThreadRead(data, "ada", "main", T0 + MINUTE);
    expect(runtime.autonomy.wakeFor("ada", { name: "lamp", reason: "the lamp is low", at: T0 })).toBe("queued");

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
    app.triggers.enabled = false;
  });
});

test("home is compacted for the turns the user wrote, however many wakes ran there, and a reply after a wake is sent what set the wake off without the wake's prompt", async () => {
  await withCharacter(async ({ script, data, say, wakeNow }) => {
    const compactions = (): number => archivedIn(data);
    script.sends = undefined; script.closing = "Done.";
    let minute = 0;
    for (const [turn, wakes] of [["one", 2], ["two", 2], ["three", 1]] as const) {
      at(minute += 1);
      await say(turn);
      for (let wake = 0; wake < wakes; wake += 1) {
        at(minute += 1);
        await wakeNow();
      }
      await stopBackgroundCompactions(data);
    }
    expect(script.wakes).toHaveLength(10);
    expect(compactions()).toBe(0);

    at(minute += 1);
    await say("four");
    const asked = textOf(script.replies.at(-1) as SidecarRequest);
    expect(asked).toContain("[wake]\n\n[This wake was started by hand at Friday 2026-10-30 · 12:08 PM, from Shore's command line or its settings.]\n[Your working in this wake is in your thread \"wakes\", not here: 1 tool call.]\nfour");
    expect(asked).not.toContain("This is a wake in your thread");
    await stopBackgroundCompactions(data);
    expect(compactions()).toBe(1);
  }, (app) => {
    app.compaction.enabled = true;
    app.compaction.keep_recent_turns = 0;
    app.compaction.min_turns = 1;
    app.compaction.max_turns = 4;
    app.triggers.max_idle_wakes = 10;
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

test("an idle conversation is compacted once the user has written min_turns turns in it, and wakes there don't count, before or after a restart", async () => {
  const fewTurns = (app: AppConfig): void => {
    compactsWhenIdle(app);
    app.compaction.min_turns = 3;
    app.triggers.max_idle_wakes = 10;
  };
  const compactions = (data: string): number => archivedIn(data);
  let root = "";
  await withCharacter(async ({ runtime, script, data, say, wakeNow }) => {
    root = dirname(data);
    script.sends = undefined; script.closing = "Done.";
    await say("one");
    for (const minute of [1, 2, 3]) {
      at(minute);
      await wakeNow();
    }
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

test("a wake doesn't bring a thread nearer its compaction, which counts the turns the user wrote, and a side thread grown long by a wake compacts once the wake is over", async () => {
  const long = (app: AppConfig): void => {
    app.compaction.enabled = true;
    app.compaction.keep_recent_turns = 0;
    app.compaction.min_turns = 1;
    app.compaction.max_turns = 2;
  };
  const compactions = (data: string): number => archivedIn(data, "ring");
  await withCharacter(async ({ runtime, script, data, say, thread }) => {
    await runtime.registry.createThread("ada", "ring", { compaction: true });
    await say("hello");
    at(1);
    await say("tell me a story in parts", "ring");
    script.sends = undefined; script.closing = "Told part one.";
    for (const minute of [20, 21]) {
      runtime.autonomy.wakeFor("ada", { name: "show", reason: "r", at: T0 + minute * MINUTE, thread: "ring" });
      at(minute);
      await runtime.autonomy.runDue();
      await stopBackgroundCompactions(data);
    }
    expect(compactions(data)).toBe(0);
    expect((await thread("ring")).filter(isWakeOpener)).toHaveLength(2);
    expect(runtime.autonomy.log("ada", 100).filter((event) => event.kind !== "tool_use").map((event) => [event.kind, event.detail]).slice(-2)).toEqual([
      ["tick_fired", 'Woken in "ring" by trigger "show"'],
      ["message_skipped", "Wake completed — no message sent"],
    ]);

    const held = hold();
    script.beatHeld = held;
    script.again = 1;
    runtime.autonomy.wakeFor("ada", { name: "show", reason: "r", at: T0 + 40 * MINUTE, thread: "ring" });
    at(40);
    const waking = runtime.autonomy.runDue();
    await held.started.promise;
    const reply = hold();
    script.held = reply;
    const asking = say("wait", "ring");
    held.release.resolve();
    await waking;
    await reply.started.promise;
    expect(compactions(data)).toBe(0);
    expect((await thread("ring")).at(-2)?.content).toStartWith("[User wrote here while this wake was running");
    reply.release.resolve();
    await asking;
    await stopBackgroundCompactions(data);
    expect(compactions(data), "the user's second turn there").toBe(1);
    expect(await thread("ring")).toEqual([]);
  }, long);

  await withCharacter(async ({ runtime, script, data, say, thread }) => {
    await say("hello");
    script.sends = undefined; script.closing = "Looked in.";
    runtime.autonomy.wakeFor("ada", { name: "lamp", reason: "r", at: T0 + 20 * MINUTE, thread: "main" });
    at(20);
    await runtime.autonomy.runDue();
    await stopBackgroundCompactions(data);
    expect(compactions(data)).toBe(0);
    expect(await thread("main")).toHaveLength(4);
  }, long);

  await withCharacter(async ({ runtime, script, data, say, thread }) => {
    await runtime.registry.createThread("ada", "ring", { compaction: true });
    await say("tell me a story in parts", "ring");
    script.sends = undefined; script.closing = "Told part one.";
    runtime.autonomy.wakeFor("ada", { name: "show", reason: "r", at: T0 + 20 * MINUTE, thread: "ring" });
    at(20);
    await runtime.autonomy.runDue();
    await stopBackgroundCompactions(data);
    expect(compactions(data), "by the size of the thread, which the wake itself was never sent").toBe(1);
    expect(await thread("ring")).toEqual([]);
    expect(runtime.autonomy.log("ada", 100).filter((event) => event.kind !== "tool_use").map((event) => [event.kind, event.detail]).slice(-2)).toEqual([
      ["tick_fired", 'Woken in "ring" by trigger "show"'],
      ["message_skipped", "Wake completed — no message sent"],
    ]);
  }, (app) => {
    long(app);
    app.compaction.max_turns = 0;
    app.compaction.max_context_tokens = 20;
  });
});

test("a thread holding nothing but the character's own wakes is put away once it would compact, down to the newest wake", async () => {
  await wakesIn("log", true, (app) => {
    app.compaction.keep_recent_turns = 0;
    app.compaction.max_turns = 2;
  }, async ({ thread, script }, { wake, openers }) => {
    await wake(10, "One.");
    expect(await openers()).toEqual(["10"]);
    await wake(20, "Two.");
    expect(await openers()).toEqual(["20"]);
    expect((await thread("log")).map((message) => message.role)).toEqual(["user", "system"]);
    script.wakes.length = 0;
    await wake(30, "Three.");
    expect(await openers()).toEqual(["30"]);
    expect(setOffBy(turnsOf(script.wakes[0]).at(-1)?.[1])).toEqual(['[Your trigger "show" fired at Friday 2026-10-30 · 12:30 PM: at 30]']);
    expect(turnsOf(script.wakes[0]).at(-1)?.[1]).not.toContain("Two.");
  });
});

test("what Shore keeps to undo a wake's file changes is kept with the message it sent, or with its working when it sent nothing, and goes once that is no longer in its thread", async () => {
  await wakesIn("log", true, (app) => {
    app.compaction.keep_recent_turns = 0;
    app.compaction.max_turns = 2;
    app.tools.enabled = [...app.tools.enabled, "bash"];
  }, async ({ runtime, script, thread }, { wake, openers }) => {
    const turns = workspaceTurnsFor(runtime.config.dirs, "ada", characterWorkspace(runtime.config, "ada"));
    const wrote = async (minute: number, closing: string, keptIn: string, sends?: string): Promise<string> => {
      script.beatTool = { name: "bash", input: { command: `printf 'page' > at-${String(minute)}.md` } };
      await wake(minute, closing, sends);
      return replyVersions(await thread(keptIn)).at(-1) ?? "";
    };
    const working = await wrote(10, "Wrote a page.", "wakes");
    expect(await recordedTurns(turns, "wakes", [working])).toEqual([working]);
    expect(await recordedTurns(turns, "log", replyVersions(await thread("log")))).toEqual([]);
    const first = await wrote(20, "Done.", "log", "A page.");
    const second = await wrote(30, "Done.", "log", "Another page.");
    expect(await openers()).toEqual(["30"]);
    expect(await recordedTurns(turns, "log", [first, second])).toEqual([first, second]);
    const third = await wrote(40, "Done.", "log", "One more page.");
    expect(await openers()).toEqual(["40"]);
    expect(await recordedTurns(turns, "log", [first, second, third])).toEqual([second, third]);
  });
});

test("wakes from before the user first wrote in a thread are put away the same way, and what was said from then on is left for a compaction", async () => {
  await wakesIn("log", true, (app) => {
    app.compaction.keep_recent_turns = 0;
    app.compaction.max_turns = 4;
  }, async ({ thread, say }, { wake, openers }) => {
    await wake(10, "One.");
    await wake(12, "Two.");
    at(15);
    await say("how is it going?", "log");
    expect(await openers()).toEqual(["10", "12"]);
    await wake(30, "Three.");
    expect(await openers()).toEqual(["30"]);
    expect((await thread("log")).slice(0, 2).map((message) => message.content)).toEqual(["how is it going?", "reply to: how is it going?"]);
  });

  await wakesIn("log", true, (app) => {
    app.compaction.keep_recent_turns = 0;
    app.compaction.max_turns = 0;
    app.compaction.max_context_tokens = 1_000;
  }, async ({ thread, say }, { wake, openers }) => {
    await wake(10, "One.");
    await wake(12, "Two.");
    at(15);
    await say("how is it going?", "log");
    expect(await openers()).toEqual(["10", "12"]);
    await wake(30, "Done.", "The keeper's log runs on. ".repeat(400).trim());
    expect(await openers()).toEqual(["30"]);
    expect((await thread("log")).slice(0, 2).map((message) => message.content)).toEqual(["how is it going?", "reply to: how is it going?"]);
    expect((await thread("log")).at(-1)?.content).toStartWith("The keeper's log runs on.");
  });
});

test("in a thread whose compaction is off a wake's turns stay while there is room, and when it runs out the oldest turns are put away", async () => {
  await wakesIn("ring", false, (app) => {
    app.compaction.keep_recent_turns = 1;
    app.compaction.max_turns = 2;
  }, async ({ thread, say }, { wake, openers }) => {
    await wake(10, "One.");
    await wake(20, "Two.");
    await wake(30, "Three.");
    expect(await openers()).toEqual(["10", "20", "30"]);

    at(35);
    await say(`${"the lamp ".repeat(80_000)}\nwhich lamp?`, "ring");
    expect((await thread("ring")).map((message) => message.content.slice(-11))).toEqual(["which lamp?", "which lamp?"]);
    await wake(50, "Four.");
    expect(await openers()).toEqual(["50"]);
    expect((await thread("ring")).map((message) => message.role)).toEqual(["user", "system"]);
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

test("a wake in a side thread compacted down to nothing is shown the last of what was said there, with when", async () => {
  await withCharacter(async ({ runtime, script, say, thread }) => {
    await runtime.registry.createThread("ada", "ring", { compaction: true });
    await say("tell me a story in parts", "ring");
    await compactByHand(runtime, "ring");
    expect(await thread("ring")).toEqual([]);

    runtime.autonomy.wakeFor("ada", { name: "show", reason: "r", at: T0 + 300 * MINUTE, thread: "ring" });
    at(300);
    await runtime.autonomy.runDue();
    expect(turnsOf(script.wakes.find((request) => request.context?.thread === "ring"))).toEqual([
      ["user", wakeShown("5:00 PM", [
        `The last of what was said in this thread:\n\n${said("User", "12:00 PM", "tell me a story in parts")}\n\n${said("you", "12:00 PM", "reply to: tell me a story in parts")}`,
        wroteLast("5 hours ago"),
      ], ['[Your trigger "show" fired at Friday 2026-10-30 · 5:00 PM: r]'])],
    ]);
  }, keepNothing);
});
