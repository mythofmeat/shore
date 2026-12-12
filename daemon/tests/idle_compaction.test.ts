import { afterAll, afterEach, expect, setSystemTime, test } from "bun:test";
import { dirname } from "node:path";

import { registrationFor } from "../src/autonomy/registration.ts";
import { rebuildRequestFromDisk } from "../src/cache/rebuild.ts";
import { type AppConfig } from "../src/config/app.ts";
import { ConfigDuration } from "../src/config/duration.ts";
import { markThreadRead, threadActivityNow } from "../src/engine/threads.ts";
import type { Message } from "../src/engine/types.ts";
import type { SidecarRequest } from "../src/llm/types.ts";
import { stopBackgroundCompactions } from "../src/memory/compaction/background.ts";
import { characterWorkspace } from "../src/tools/character_workspace.ts";
import { recordedTurns, replyVersions, workspaceTurnsFor } from "../src/tools/workspace_turns.ts";
import { restoreTestEnv } from "./support/env.ts";
import { NO_MCP } from "./support/rebuild.ts";
import { MINUTE, T0, archivedIn, at, byHand, compactByHand, hold, keepNothing, repliedAt, stored, textOf, turnsOf, wakeShown, withCharacter, wroteLast, type Harness } from "./support/wakes.ts";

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
}

async function wakesIn(name: string, compaction: boolean, configure: (app: AppConfig) => void, run: (h: Harness, wakes: WakesIn) => Promise<void>): Promise<void> {
  await withCharacter(async (h) => {
    await h.runtime.registry.createThread("ada", name, { compaction });
    await h.say("hello");
    await run(h, {
      wake: async (minute, closing, sends) => {
        h.script.closing = closing;
        h.script.sends = sends;
        h.script.sendsTo = name;
        h.runtime.autonomy.wakeFor("ada", { name: "show", reason: `at ${String(minute)}`, at: T0 + minute * MINUTE, file: "show.md", thread: name });
        at(minute);
        await h.runtime.autonomy.runDue();
        await stopBackgroundCompactions(h.data);
      },
    });
  }, (app) => {
    app.compaction.enabled = true;
    app.compaction.min_turns = 1;
    app.wakes.max_idle_wakes = 10;
    configure(app);
  });
}

test("a wake's message that lands in home just before idle compaction stays there unread, and the next reply has it in context", async () => {
  await withCharacter(async ({ data, script, say, wakeNow, thread }) => {
    await say("the keeper's name is Mara");
    markThreadRead(data, "ada", "main", T0);

    script.sendsTo = "main";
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

test("with wakes off an idle conversation is still compacted and later archived, which is announced, and nothing wakes the character", async () => {
  await withCharacter(async ({ runtime, data, script, say, thread }) => {
    const announced: unknown[][] = [];
    runtime.notifier.notify = (...told) => { announced.push(told); };
    await say("is the lamp lit?");
    await say("and the door?");
    markThreadRead(data, "ada", "main", T0 + MINUTE);
    expect(runtime.autonomy.wakeFor("ada", { name: "lamp", reason: "the lamp is low", at: T0, file: "lamp.md" })).toBe("queued");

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
    app.wakes.enabled = false;
  });
});

test("home is compacted for the turns the user wrote, however many wakes sent there, and a reply after a wake is sent what set the wake off above what it sent, without the wake's prompt or working", async () => {
  await withCharacter(async ({ script, data, say, wakeNow }) => {
    const compactions = (): number => archivedIn(data);
    script.sends = "I looked in."; script.sendsTo = "main"; script.closing = "Done.";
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
    expect(asked).toContain(`reply to: two\n[wake · Friday 2026-10-30 · 12:05 PM]\n\n${byHand("12:05 PM")}\nI looked in.\n[wake · Friday 2026-10-30 · 12:06 PM]\n\n${byHand("12:06 PM")}\nI looked in.\nthree\nreply to: three\n[wake · Friday 2026-10-30 · 12:08 PM]\n\n${byHand("12:08 PM")}\nI looked in.\nfour`);
    expect(asked).not.toContain("This is a wake in your");
    expect(asked).not.toContain("Done.");
    await stopBackgroundCompactions(data);
    expect(compactions()).toBe(1);
  }, (app) => {
    app.compaction.enabled = true;
    app.compaction.keep_recent_turns = 0;
    app.compaction.min_turns = 1;
    app.compaction.max_turns = 4;
    app.wakes.max_idle_wakes = 10;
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

test("an idle conversation is compacted once the user has written min_turns turns in it, and what wakes sent there doesn't count, before or after a restart", async () => {
  const fewTurns = (app: AppConfig): void => {
    compactsWhenIdle(app);
    app.compaction.min_turns = 3;
    app.wakes.max_idle_wakes = 10;
  };
  const compactions = (data: string): number => archivedIn(data);
  let root = "";
  await withCharacter(async ({ runtime, script, data, say, wakeNow }) => {
    root = dirname(data);
    script.sends = "I looked in."; script.closing = "Done.";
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

test("what a wake sends doesn't bring a thread nearer its compaction, which counts the turns the user wrote, nor does the user writing there while it runs hold that back, and a wake's ending never compacts its thread, however long it is", async () => {
  const long = (app: AppConfig): void => {
    app.compaction.enabled = true;
    app.compaction.keep_recent_turns = 0;
    app.compaction.min_turns = 1;
    app.compaction.max_turns = 2;
  };
  const compactions = (data: string): number => archivedIn(data, "ring");
  const wakeIn = (runtime: Harness["runtime"], minute: number, thread: string): void => {
    runtime.autonomy.wakeFor("ada", { name: "show", reason: "r", at: T0 + minute * MINUTE, file: "show.md", thread });
  };
  await withCharacter(async ({ runtime, script, data, say, thread }) => {
    await runtime.registry.createThread("ada", "ring", { compaction: true });
    await say("hello");
    at(1);
    await say("tell me a story in parts", "ring");
    script.sends = "Part one."; script.sendsTo = "ring"; script.closing = "Told part one.";
    for (const minute of [20, 21]) {
      wakeIn(runtime, minute, "ring");
      at(minute);
      await runtime.autonomy.runDue();
      await stopBackgroundCompactions(data);
    }
    expect(compactions(data)).toBe(0);
    expect(stored(await thread("ring"))).toEqual([
      ["user", "", "tell me a story in parts"],
      ["assistant", "", "reply to: tell me a story in parts"],
      ["assistant", "autonomous", "Part one."],
      ["assistant", "autonomous", "Part one."],
    ]);

    const held = hold();
    script.beatHeld = held;
    script.sends = "Part two.";
    wakeIn(runtime, 40, "ring");
    at(40);
    const waking = runtime.autonomy.runDue();
    await held.started.promise;
    at(41);
    await say("wait", "ring");
    await stopBackgroundCompactions(data);
    expect(compactions(data), "the user's second turn there").toBe(1);
    expect(await thread("ring")).toEqual([]);
    held.release.resolve();
    await waking;
    await stopBackgroundCompactions(data);
    expect(compactions(data)).toBe(1);
    expect(stored(await thread("ring"))).toEqual([["assistant", "autonomous", "Part two."]]);
  }, long);

  await withCharacter(async ({ runtime, script, data, say, thread }) => {
    await say("hello");
    script.sends = "Looked in."; script.sendsTo = "main"; script.closing = "Done.";
    wakeIn(runtime, 20, "main");
    at(20);
    await runtime.autonomy.runDue();
    await stopBackgroundCompactions(data);
    expect(archivedIn(data)).toBe(0);
    expect(stored(await thread("main"))).toEqual([["user", "", "hello"], ["assistant", "", "reply to: hello"], ["assistant", "autonomous", "Looked in."]]);
  }, long);

  await withCharacter(async ({ runtime, script, data, say, thread }) => {
    await runtime.registry.createThread("ada", "ring", { compaction: true });
    const asked = "tell me a long story in parts, a part each hour until it is done";
    await say(asked, "ring");
    await stopBackgroundCompactions(data);
    expect(compactions(data)).toBe(0);
    const sent = "The keeper's log runs on. ".repeat(400).trim();
    script.sends = sent; script.sendsTo = "ring"; script.closing = "Told part one.";
    wakeIn(runtime, 20, "ring");
    at(20);
    await runtime.autonomy.runDue();
    await stopBackgroundCompactions(data);
    expect(compactions(data), "not even by the size of the thread, which is over its limit").toBe(0);
    expect(stored(await thread("ring"))).toEqual([["user", "", asked], ["assistant", "", `reply to: ${asked}`], ["assistant", "autonomous", sent]]);
    expect(runtime.autonomy.log("ada", 100).filter((event) => event.kind !== "tool_use").map((event) => [event.kind, event.detail]).slice(-2)).toEqual([
      ["tick_fired", 'Woken in "show" by schedule "show"'],
      ["message_sent", `Autonomous message sent: ${sent.slice(0, 80)}…`],
    ]);
  }, (app) => {
    long(app);
    app.compaction.max_turns = 0;
    app.compaction.max_context_tokens = 20;
  });
});

test("what Shore keeps to undo a wake's file changes is kept with its working in its scheduled conversation, whether or not it sent a message, and goes once that working is put away", async () => {
  await wakesIn("log", true, (app) => {
    app.compaction.keep_recent_turns = 0;
    app.compaction.max_turns = 2;
  }, async ({ runtime, script, thread }, { wake }) => {
    const turns = workspaceTurnsFor(runtime.config.dirs, "ada", characterWorkspace(runtime.config, "ada"));
    const wrote = async (minute: number, closing: string, sends?: string): Promise<string> => {
      script.beatTool = { name: "bash", input: { command: `printf 'page' > at-${String(minute)}.md` } };
      await wake(minute, closing, sends);
      return replyVersions((await thread("show")).filter((message) => message.origin !== "autonomous")).at(-1) ?? "";
    };
    const quiet = await wrote(10, "Wrote a page.");
    const sending = await wrote(20, "Done.", "A page.");
    expect(stored(await thread("log"))).toEqual([["assistant", "autonomous", "A page."]]);
    expect(await recordedTurns(turns, "log", replyVersions(await thread("log")))).toEqual([]);
    expect(await recordedTurns(turns, "show", [quiet, sending])).toEqual([quiet, sending]);

    const long = await wrote(30, "the lamp ".repeat(80_000));
    expect(await recordedTurns(turns, "show", [quiet, sending, long])).toEqual([quiet, sending, long]);
    const last = await wrote(40, "Done.");
    expect(await recordedTurns(turns, "show", [quiet, sending, long, last])).toEqual([long, last]);
  });
});

test("in a thread whose compaction is off what wakes sent stays while there is room, and when it runs out the oldest turns are put away", async () => {
  await wakesIn("ring", false, (app) => {
    app.compaction.keep_recent_turns = 1;
    app.compaction.max_turns = 2;
  }, async ({ thread, say }, { wake }) => {
    await wake(10, "Done.", "One.");
    await wake(20, "Done.", "Two.");
    await wake(30, "Done.", "Three.");
    expect(stored(await thread("ring"))).toEqual([["assistant", "autonomous", "One."], ["assistant", "autonomous", "Two."], ["assistant", "autonomous", "Three."]]);

    at(35);
    await say(`${"the lamp ".repeat(80_000)}\nwhich lamp?`, "ring");
    expect((await thread("ring")).map((message) => message.content.slice(-11))).toEqual(["which lamp?", "which lamp?"]);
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

test("a wake in a scheduled conversation is shown none of what earlier wakes sent there, after it is compacted too, which keeps what the user hasn't read", async () => {
  await withCharacter(async ({ runtime, script, data, say, thread }) => {
    await say("hello");
    script.sends = "Part one.";
    runtime.autonomy.wakeFor("ada", { name: "show", reason: "r", at: T0 + MINUTE, file: "show.md" });
    at(1);
    await runtime.autonomy.runDue();
    await compactByHand(runtime, "show");
    expect((await thread("show")).map((message) => message.content)).toEqual(["Part one."]);
    markThreadRead(data, "ada", "show", T0 + 2 * MINUTE);
    await compactByHand(runtime, "show");
    expect(await thread("show")).toEqual([]);

    runtime.autonomy.wakeFor("ada", { name: "show", reason: "r", at: T0 + 300 * MINUTE, file: "show.md" });
    at(300);
    await runtime.autonomy.runDue();
    expect(turnsOf(script.wakes.findLast((request) => request.context?.call_type === "wake"))).toEqual([
      ["user", wakeShown("5:00 PM", [
        wroteLast("5 hours ago", 'your home thread "main"'),
      ], ['[Your schedule "show" came due at Friday 2026-10-30 · 5:00 PM]', "[This is its file, `show.md`:]", "r"])],
    ]);
  }, keepNothing);
});
