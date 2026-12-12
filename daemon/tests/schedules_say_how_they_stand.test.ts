import { afterAll, afterEach, expect, setSystemTime, test } from "bun:test";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { newUsageBudget, type AppConfig } from "../src/config/app.ts";
import type { SidecarRequest } from "../src/llm/types.ts";
import type { ShoreRuntime } from "../src/runtime.ts";
import { readDocument, writeDocument } from "../src/storage/documents.ts";
import { Texts } from "../src/texts/texts.ts";
import { handleListTriggers } from "../src/tools/list_triggers.ts";
import { restoreTestEnv } from "./support/env.ts";
import { openLedger } from "./support/ledger_fixture.ts";
import { MINUTE, T0, at, hold, setOffBy, turnsOf, withCharacter, withTriggers } from "./support/wakes.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

const named = (app: AppConfig): void => {
  withTriggers(app);
  app.chat.display_name = "User";
};

async function put(folder: string, path: string, settings: readonly string[], text: string): Promise<void> {
  await mkdir(dirname(join(folder, path)), { recursive: true });
  await writeFile(join(folder, path), ["---", "scheduled:", ...settings.map((line) => `  ${line}`), "---", text, ""].join("\n"));
}

async function listed(runtime: ShoreRuntime): Promise<string[]> {
  const all = await handleListTriggers(Texts.of(runtime.registry.effectiveConfig("ada")), runtime.triggers.view("ada"), "User");
  return all.split("\n\n").slice(1);
}

async function stands(runtime: ShoreRuntime, name: string): Promise<string> {
  return (await listed(runtime)).find((each) => each.startsWith(`${name} (`))?.split("\n  ")[1] ?? "";
}

const shown = (request: SidecarRequest | undefined): string[] => (turnsOf(request).at(-1)?.[1] ?? "").split("|");

async function ran(workspace: string, file: string): Promise<number> {
  return (await readFile(join(workspace, file), "utf8").catch(() => "")).split("\n").filter((line) => line !== "").length;
}

async function looks(runtime: ShoreRuntime, minutes: number): Promise<void> {
  at(minutes);
  await runtime.triggers.tick();
  await runtime.autonomy.runDue();
  await runtime.triggers.tick();
}

const LAMP = ["every: 10m", "cooldown: 0s", "check: echo ran >> lamp.log; echo the lamp is low"];
const lampDoes = (name = "lamp"): string => `every 10m, if \`echo ran >> lamp.log; echo the lamp is low\` prints, with no cooldown, posts in its own scheduled conversation, "${name}"`;
const LAMP_DOES = lampDoes();

test("a schedule she adds or changes is told to her once, at the top of your next message, with what Shore made of it and when it is next due, and the list says the same", async () => {
  await withCharacter(async ({ runtime, script, workspace, say, thread }) => {
    await put(workspace, "lamp.md", LAMP, "Trim the lamp.");
    await say("hello");
    const read = `[Shore read your new schedule "lamp" from lamp.md: ${LAMP_DOES}. Next check Friday 2026-10-30 · 12:10 PM.]`;
    expect(shown(script.replies[0])).toEqual([read, "hello"]);
    expect(await listed(runtime)).toEqual([`lamp (lamp.md): ${LAMP_DOES}\n  next check Friday 2026-10-30 · 12:10 PM, hasn't woken you yet`]);
    expect((await thread("main"))[0]?.schedules_told).toEqual([read]);

    at(1);
    await say("again");
    expect(shown(script.replies[1])).toEqual(["again"]);
    expect(turnsOf(script.replies[1]).filter(([, text]) => text.startsWith(read))).toHaveLength(1);

    await put(workspace, "lamp.md", ["every: 20m", "cooldown: 0s", "check: echo ran >> lamp.log; echo the lamp is low", "limit: 1m"], "Trim the lamp.");
    at(2);
    await say("changed?");
    expect(shown(script.replies[2])).toEqual([
      '[Shore read your change to "lamp" in lamp.md: every 20m, if `echo ran >> lamp.log; echo the lamp is low` prints, up to 1m, with no cooldown, posts in its own scheduled conversation, "lamp". Next check Friday 2026-10-30 · 12:20 PM.]',
      "changed?",
    ]);
    at(3);
    await say("and now?");
    expect(shown(script.replies[3])).toEqual(["and now?"]);
  }, named);
});

test("a regenerated reply, or one to a message with nothing in it, takes nothing new to tell her, which waits for her next message", async () => {
  await withCharacter(async ({ workspace, script, say, regenerate }) => {
    await put(workspace, "lamp.md", LAMP, "Trim the lamp.");
    await say("hello");
    await put(workspace, "lamp.md", ["every: 20m", "cooldown: 0s"], "Trim the lamp.");
    at(1);
    await regenerate("main");
    await say("");
    at(2);
    await say("again");
    expect(shown(script.replies.at(-1))).toEqual(['[Shore read your change to "lamp" in lamp.md: every 20m, with no cooldown, posts in its own scheduled conversation, "lamp". Next wake Friday 2026-10-30 · 12:20 PM.]', "again"]);
  }, named);
});

test("your pause passes a schedule's times over, she is told once, and resuming it starts nothing at once", async () => {
  await withCharacter(async ({ runtime, script, workspace, say }) => {
    await put(workspace, "lamp.md", LAMP, "Trim the lamp.");
    await say("hello");
    expect(await runtime.triggers.pause("ada", "LAMP")).toEqual({ name: "lamp", file: "lamp.md" });
    expect(await stands(runtime, "lamp")).toBe("paused by User");
    at(1);
    await say("one");
    expect(shown(script.replies.at(-1))).toEqual(['[User paused your schedule "lamp".]', "one"]);
    at(2);
    await say("two");
    expect(shown(script.replies.at(-1))).toEqual(["two"]);

    await looks(runtime, 15);
    expect([await ran(workspace, "lamp.log"), script.wakes.length]).toEqual([0, 0]);
    at(16);
    expect(await runtime.triggers.resume("ada", "lamp")).toBe(true);
    await looks(runtime, 16);
    expect([await ran(workspace, "lamp.log"), script.wakes.length]).toEqual([0, 0]);
    expect(await stands(runtime, "lamp")).toBe("next check Friday 2026-10-30 · 12:25 PM, hasn't woken you yet");
    await say("three");
    expect(shown(script.replies.at(-1))).toEqual(['[User resumed your schedule "lamp".]', "three"]);

    await looks(runtime, 25);
    expect(await ran(workspace, "lamp.log")).toBe(1);
    expect(await stands(runtime, "lamp")).toBe("next check Friday 2026-10-30 · 12:35 PM, last woke you Friday 2026-10-30 · 12:25 PM");
    expect(await runtime.triggers.resume("ada", "lamp")).toBe(false);
    expect(await runtime.triggers.pause("ada", "no-such")).toBeUndefined();
  }, named);
});

test("a pause with an end lifts at its time, starts nothing then, and is not told as a resume", async () => {
  await withCharacter(async ({ runtime, script, workspace, say }) => {
    await put(workspace, "lamp.md", LAMP, "Trim the lamp.");
    await say("hello");
    await runtime.triggers.pause("ada", "lamp", T0 + 25 * MINUTE);
    expect(await stands(runtime, "lamp")).toBe("paused by User until Friday 2026-10-30 · 12:25 PM");
    at(1);
    await say("one");
    expect(shown(script.replies.at(-1))).toEqual(['[User paused your schedule "lamp" until Friday 2026-10-30 · 12:25 PM.]', "one"]);

    await looks(runtime, 11);
    await looks(runtime, 21);
    expect(await ran(workspace, "lamp.log")).toBe(0);
    await looks(runtime, 26);
    expect(await ran(workspace, "lamp.log")).toBe(0);
    expect(await stands(runtime, "lamp")).toBe("next check Friday 2026-10-30 · 12:31 PM, hasn't woken you yet");
    await say("two");
    expect(shown(script.replies.at(-1))).toEqual(["two"]);
    await looks(runtime, 31);
    expect(await ran(workspace, "lamp.log")).toBe(1);
  }, named);
});

test("a pause holds when the file moves and when it is renamed, and the schedule keeps its record and its scheduled conversation under its new name", async () => {
  await withCharacter(async ({ runtime, script, workspace, say }) => {
    await put(workspace, "lamp.md", LAMP, "Trim the lamp.");
    await say("hello");
    await looks(runtime, 10);
    expect(await ran(workspace, "lamp.log")).toBe(1);
    await runtime.triggers.pause("ada", "lamp");
    at(11);
    await say("one");

    await mkdir(join(workspace, "tower"), { recursive: true });
    await rename(join(workspace, "lamp.md"), join(workspace, "tower/lamp.md"));
    await looks(runtime, 21);
    expect(await listed(runtime)).toEqual([`lamp (tower/lamp.md): ${LAMP_DOES}\n  paused by User`]);

    await rename(join(workspace, "tower/lamp.md"), join(workspace, "tower/lantern.md"));
    await looks(runtime, 32);
    expect(await listed(runtime)).toEqual([`lantern (tower/lantern.md): ${lampDoes("lantern")}\n  paused by User`]);
    expect([await ran(workspace, "lamp.log"), await ran(workspace, "tower/lamp.log")]).toEqual([1, 0]);
    await say("two");
    expect(shown(script.replies.at(-1))).toEqual([`[Shore read your change to "lantern" in tower/lantern.md: ${lampDoes("lantern")}. It is paused by User.]`, "two"]);

    expect(await runtime.triggers.resume("ada", "lantern")).toBe(true);
    expect(await stands(runtime, "lantern")).toBe("next check Friday 2026-10-30 · 12:42 PM, last woke you Friday 2026-10-30 · 12:10 PM");
    expect((await runtime.triggers.view("ada")).triggers.map((each) => [each.trigger.name, each.fired])).toEqual([["lantern", 1]]);
    expect(runtime.registry.listThreads("ada").filter((record) => record.feed === true).map((record) => [record.id, record.label, record.schedule])).toEqual([["lamp", "lantern", "lantern"]]);
    expect(runtime.registry.feedThread("ada", "lantern")).toBe("lamp");
  }, named);
});

test("a schedule whose scheduled conversation is on hold runs no check and says why, she is told once, and it goes on from its next time when it is back", async () => {
  await withCharacter(async ({ runtime, script, workspace, say, command }) => {
    await put(workspace, "garden/beds.md", ["every: 10m", "cooldown: 0s", "check: echo ran >> ran.log; echo two beds are dry"], "Look at the beds.");
    await say("hello");
    expect(shown(script.replies.at(-1))[0]).toEndWith('posts in its own scheduled conversation, "beds". Next check Friday 2026-10-30 · 12:10 PM.]');

    expect(await runtime.registry.ensureFeedThread("ada", "beds")).toEqual({ thread: "beds", changed: true });
    await command("thread_hold", { name: "beds", on_hold: true });
    expect(await stands(runtime, "beds")).toBe('waiting: its scheduled conversation "beds" is on hold');
    await looks(runtime, 11);
    await looks(runtime, 22);
    expect([await ran(workspace, "garden/ran.log"), script.wakes.length]).toEqual([0, 0]);
    await say("one");
    expect(shown(script.replies.at(-1))).toEqual(['[Your schedule "beds" is waiting: its scheduled conversation "beds" is on hold.]', "one"]);
    at(23);
    await say("two");
    expect(shown(script.replies.at(-1))).toEqual(["two"]);

    await command("thread_hold", { name: "beds", on_hold: false });
    await looks(runtime, 24);
    expect(await ran(workspace, "garden/ran.log")).toBe(0);
    expect(await stands(runtime, "beds")).toBe("next check Friday 2026-10-30 · 12:32 PM, hasn't woken you yet");
    await say("three");
    expect(shown(script.replies.at(-1))).toEqual(["three"]);
    await looks(runtime, 32);
    expect(await ran(workspace, "garden/ran.log")).toBe(1);
  }, named);
});

test("dormant she passes a time over, and behind its cooldown or a stop of Shore a time stays due and comes once", async () => {
  await withCharacter(async ({ runtime, workspace, say }) => {
    await put(workspace, "lamp.md", ["every: 10m", "cooldown: 25m", "check: echo ran >> lamp.log; echo the lamp is low"], "Trim the lamp.");
    await say("hello");
    await looks(runtime, 11);
    expect(await stands(runtime, "lamp")).toBe("next check Friday 2026-10-30 · 12:36 PM, when its cooldown is over, last woke you Friday 2026-10-30 · 12:11 PM");
    await looks(runtime, 21);
    await looks(runtime, 31);
    expect(await ran(workspace, "lamp.log")).toBe(1);
    await looks(runtime, 36);
    expect(await ran(workspace, "lamp.log")).toBe(2);

    runtime.autonomy.forceDormancy("ada", "dormant");
    await looks(runtime, 75);
    expect(await ran(workspace, "lamp.log")).toBe(2);
    expect(await stands(runtime, "lamp")).toBe("passing over its times while you are dormant");
    runtime.autonomy.forceDormancy("ada", "active");
    await looks(runtime, 76);
    expect(await ran(workspace, "lamp.log")).toBe(2);
    expect(await stands(runtime, "lamp")).toBe("next check Friday 2026-10-30 · 1:25 PM, last woke you Friday 2026-10-30 · 12:36 PM");

    at(110);
    runtime.halt.set(true);
    await looks(runtime, 110);
    expect(await ran(workspace, "lamp.log")).toBe(2);
    expect(await stands(runtime, "lamp")).toBe("waiting: Shore is stopped");
    at(130);
    runtime.halt.set(false);
    await looks(runtime, 130);
    expect(await ran(workspace, "lamp.log")).toBe(3);
    await looks(runtime, 131);
    expect(await ran(workspace, "lamp.log")).toBe(3);
  }, named);
});

test("with your switch off nothing runs, what came due meanwhile is passed over when it is back on, and she is told both", async () => {
  let settings: AppConfig | undefined;
  await withCharacter(async ({ runtime, script, workspace, say, reload }) => {
    const app = settings as AppConfig;
    await put(workspace, "lamp.md", LAMP, "Trim the lamp.");
    await say("hello");
    app.wakes.enabled = false;
    await reload();
    await looks(runtime, 15);
    expect(await ran(workspace, "lamp.log")).toBe(0);
    expect(await stands(runtime, "lamp")).toBe("switched off by User, with all your wakes");
    await say("one");
    expect(shown(script.replies.at(-1))).toEqual(["[User switched your wakes off. No schedule runs and no wake you asked for starts until they switch them on.]", "one"]);

    app.wakes.enabled = true;
    await reload();
    await looks(runtime, 20);
    expect(await ran(workspace, "lamp.log")).toBe(0);
    expect(await stands(runtime, "lamp")).toBe("next check Friday 2026-10-30 · 12:30 PM, hasn't woken you yet");
    await say("two");
    expect(shown(script.replies.at(-1))).toEqual(["[User switched your wakes on.]", "two"]);
    await looks(runtime, 30);
    expect(await ran(workspace, "lamp.log")).toBe(1);
  }, (app) => {
    named(app);
    settings = app;
  });
});

test("a character whose wakes were never on is told nothing about them and has no file looked at, until you switch them on", async () => {
  let settings: AppConfig | undefined;
  await withCharacter(async ({ script, workspace, data, say, reload }) => {
    const app = settings as AppConfig;
    await put(workspace, "lamp.md", LAMP, "Trim the lamp.");
    await say("hello");
    expect(shown(script.replies.at(-1))).toEqual(["hello"]);
    const kept = JSON.parse(readDocument(join(data, "ada", "triggers.json")) ?? "{}") as { told?: Record<string, string>; holders?: Record<string, string> };
    expect([kept.told, kept.holders]).toEqual([{ "*": "off" }, {}]);
    at(1);
    await say("again");
    expect(shown(script.replies.at(-1))).toEqual(["again"]);

    app.wakes.enabled = true;
    await reload();
    at(2);
    await say("on?");
    expect(shown(script.replies.at(-1))).toEqual([
      `[User switched your wakes on.]\n[Shore read your new schedule "lamp" from lamp.md: ${LAMP_DOES}. Next check Friday 2026-10-30 · 12:12 PM.]`,
      "on?",
    ]);
  }, (app) => {
    named(app);
    app.wakes.enabled = false;
    settings = app;
  });
});

test("a check that fails is told once with when it began, and one mended before you write is never mentioned", async () => {
  await withCharacter(async ({ runtime, script, workspace, say }) => {
    await put(workspace, "tide.md", ["every: 10m", "cooldown: 0s", "check: test -e table || { echo no table >&2; exit 2; }; echo the tide is out"], "Read the tide table.");
    await say("hello");
    await looks(runtime, 11);
    await looks(runtime, 21);
    expect(script.wakes).toHaveLength(0);
    expect(await stands(runtime, "tide")).toBe("not running since Friday 2026-10-30 · 12:11 PM: its check exited with status 2: no table");
    at(22);
    await say("one");
    expect(shown(script.replies.at(-1))).toEqual(['[Your schedule "tide" stopped running at Friday 2026-10-30 · 12:11 PM: its check exited with status 2: no table.]', "one"]);
    await looks(runtime, 31);
    await say("two");
    expect(shown(script.replies.at(-1))).toEqual(["two"]);

    await writeFile(join(workspace, "table"), "");
    await looks(runtime, 41);
    expect(await stands(runtime, "tide")).toBe("next check Friday 2026-10-30 · 12:51 PM, last woke you Friday 2026-10-30 · 12:41 PM");
    await say("three");
    expect(shown(script.replies.at(-1))).toEqual(["three"]);

    await rename(join(workspace, "table"), join(workspace, "table.away"));
    await looks(runtime, 51);
    expect(await stands(runtime, "tide")).toBe("not running since Friday 2026-10-30 · 12:51 PM: its check exited with status 2: no table");
    await rename(join(workspace, "table.away"), join(workspace, "table"));
    await looks(runtime, 61);
    await say("four");
    expect(shown(script.replies.at(-1))).toEqual(["four"]);
  }, named);
});

test("two schedules that come due together each get a wake of their own, one after the other, and while one runs what comes due waits behind it, its check running once the wakes are over", async () => {
  await withCharacter(async ({ runtime, script, workspace, say }) => {
    await put(workspace, "lamp.md", LAMP, "Trim the lamp.");
    await put(workspace, "tide.md", ["every: 10m", "cooldown: 0s", "check: echo ran >> tide.log; echo the tide is out"], "Read the tide table.");
    await put(workspace, "sweep.md", ["every: 10m", "check: echo ran >> sweep.log", "wake: false"], "");
    await say("hello");

    const beat = hold();
    script.beatHeld = beat;
    at(10);
    await runtime.triggers.tick();
    expect([await ran(workspace, "lamp.log"), await ran(workspace, "tide.log"), await ran(workspace, "sweep.log")]).toEqual([1, 1, 1]);
    const due = runtime.autonomy.runDue();
    await beat.started.promise;
    expect(setOffBy(turnsOf(script.wakes[0]).at(-1)?.[1])).toEqual([
      '[Your schedule "lamp" came due at Friday 2026-10-30 · 12:10 PM, and its check printed: the lamp is low]', "[This is its file, `lamp.md`:]",
    ]);
    at(20);
    await runtime.triggers.tick();
    expect([await ran(workspace, "lamp.log"), await ran(workspace, "tide.log"), await ran(workspace, "sweep.log")]).toEqual([1, 1, 2]);
    expect([await stands(runtime, "lamp"), await stands(runtime, "tide")]).toEqual(["running since Friday 2026-10-30 · 12:10 PM", "waiting: another wake is running"]);
    beat.release.resolve();
    await due;
    const started = script.wakes.filter((request) => request.context?.call_type === "wake");
    expect(started.map((request) => [request.context?.thread, setOffBy(turnsOf(request).at(-1)?.[1])[0]])).toEqual([
      ["lamp", '[Your schedule "lamp" came due at Friday 2026-10-30 · 12:10 PM, and its check printed: the lamp is low]'],
      ["tide", '[Your schedule "tide" came due at Friday 2026-10-30 · 12:10 PM, and its check printed: the tide is out]'],
    ]);

    at(21);
    await runtime.triggers.tick();
    expect([await ran(workspace, "lamp.log"), await ran(workspace, "tide.log")]).toEqual([2, 2]);
    await runtime.autonomy.runDue();
    await runtime.triggers.tick();
    expect([await stands(runtime, "lamp"), await stands(runtime, "tide")]).toEqual([
      "next check Friday 2026-10-30 · 12:31 PM, last woke you Friday 2026-10-30 · 12:21 PM",
      "next check Friday 2026-10-30 · 12:31 PM, last woke you Friday 2026-10-30 · 12:21 PM",
    ]);
    await looks(runtime, 31);
    expect([await ran(workspace, "lamp.log"), await ran(workspace, "tide.log")]).toEqual([3, 3]);
  }, (app) => {
    named(app);
    app.wakes.max_idle_wakes = 10;
  });
});



test("a wake that fails is told once for a run of failures, and the status shows it until a wake works", async () => {
  await withCharacter(async ({ runtime, script, workspace, say }) => {
    await put(workspace, "lamp.md", LAMP, "Trim the lamp.");
    await say("hello");
    script.fails = new Error("the provider hung up");
    await looks(runtime, 10);
    expect(await stands(runtime, "lamp")).toBe("next check Friday 2026-10-30 · 12:20 PM; its last wake failed Friday 2026-10-30 · 12:10 PM: the provider hung up");
    at(11);
    await say("one");
    expect(shown(script.replies.at(-1))).toEqual(['[The wake of "lamp" at Friday 2026-10-30 · 12:10 PM failed: the provider hung up. It comes due again Friday 2026-10-30 · 12:20 PM.]', "one"]);

    script.fails = new Error("the provider hung up");
    await looks(runtime, 20);
    expect(await stands(runtime, "lamp")).toBe("next check Friday 2026-10-30 · 12:30 PM; its last wake failed Friday 2026-10-30 · 12:20 PM: the provider hung up");
    await say("two");
    expect(shown(script.replies.at(-1))).toEqual(["two"]);

    await looks(runtime, 30);
    expect(await stands(runtime, "lamp")).toBe("next check Friday 2026-10-30 · 12:40 PM, last woke you Friday 2026-10-30 · 12:30 PM");
    await say("three");
    expect(shown(script.replies.at(-1))).toEqual(["three"]);
  }, named);
});

test("a usage budget that holds wakes back keeps a waking schedule's check from running, lets a chore run, is told once, and starts nothing at once when it frees", async () => {
  await withCharacter(async ({ runtime, script, workspace, data, say }) => {
    await put(workspace, "lamp.md", LAMP, "Trim the lamp.");
    await put(workspace, "sweep.md", ["every: 10m", "check: echo ran >> sweep.log", "wake: false"], "");
    await say("hello");
    await looks(runtime, 10);
    expect([await ran(workspace, "lamp.log"), await ran(workspace, "sweep.log")]).toEqual([1, 1]);
    const wakeCalls = script.wakes.length;

    const ledger = openLedger(join(data, "shore.db"));
    ledger.query(`INSERT INTO calls (ts, character, provider, api_key_name, model, call_type, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
        total_ms, ttft_ms, finish_reason, thinking_enabled, cost_source, total_cost)
      VALUES (?1, 'ada', 'anthropic', 'default', 'claude-fixture', 'wake', 10, 5, 0, 0, 100, 10, 'end_turn', 0, 'pricing_catalog', 5.0)`).run(new Date().toISOString());
    ledger.close();

    expect(await stands(runtime, "lamp")).toBe('waiting: the budget "evenings" is used up until Sunday 2026-11-01 · 12:00 AM');
    await looks(runtime, 21);
    expect([await ran(workspace, "lamp.log"), await ran(workspace, "sweep.log"), script.wakes.length]).toEqual([1, 2, wakeCalls]);
    await say("one");
    expect(shown(script.replies.at(-1))).toEqual([
      '[A usage budget is holding your wakes back: "evenings" is used up until Sunday 2026-11-01 · 12:00 AM. The schedules that wake you wait until then, and their checks don\'t run.]',
      "one",
    ]);
    at(22);
    await say("two");
    expect(shown(script.replies.at(-1))).toEqual(["two"]);

    const freed = openLedger(join(data, "shore.db"));
    freed.query("DELETE FROM calls WHERE total_cost = 5.0").run();
    freed.close();
    await looks(runtime, 23);
    expect(await ran(workspace, "lamp.log")).toBe(1);
    expect(await stands(runtime, "lamp")).toBe("next check Friday 2026-10-30 · 12:31 PM, last woke you Friday 2026-10-30 · 12:10 PM");
    await looks(runtime, 31);
    expect(await ran(workspace, "lamp.log")).toBe(2);
  }, (app) => {
    named(app);
    app.usage.timezone = "utc";
    app.budgets = [{ ...newUsageBudget(), name: "evenings", period: "month", cost_usd: 1, limit_action: "pause_wakes", api_key: "default" }];
  });
});

test("a pause made while the schedule's wake runs lets the wake finish and is told at once, under the note that the wake is running", async () => {
  await withCharacter(async ({ runtime, script, workspace, say }) => {
    await put(workspace, "lamp.md", LAMP, "Trim the lamp.");
    await say("hello");
    const beat = hold();
    script.beatHeld = beat;
    at(10);
    await runtime.triggers.tick();
    const due = runtime.autonomy.runDue();
    await beat.started.promise;
    await runtime.triggers.pause("ada", "lamp");
    expect(await stands(runtime, "lamp")).toBe("running since Friday 2026-10-30 · 12:10 PM");
    at(11);
    await say("one");
    expect(shown(script.replies.at(-1))).toEqual([
      '[A wake of yours for "lamp" in "lamp" has been running since Friday 2026-10-30 · 12:10 PM. It can\'t see this conversation. It is only told that a message arrived.]',
      '[User paused your schedule "lamp".]',
      "one",
    ]);
    beat.release.resolve();
    await due;
    await runtime.triggers.tick();
    expect(await stands(runtime, "lamp")).toBe("paused by User");
    at(12);
    await say("two");
    expect(shown(script.replies.at(-1)).filter((line) => line.includes("paused") || line.includes("resumed"))).toEqual([]);
  }, named);
});

test("what Shore kept about the old triggers carries over to the schedules of the same names, whatever their capitals", async () => {
  await withCharacter(async ({ runtime, workspace, data, say }) => {
    const state = join(data, "ada", "triggers.json");
    expect(readDocument(state)).toBeUndefined();
    writeDocument(state, JSON.stringify({ records: { Lamp: { since: T0 - 8 * MINUTE, fired: 3, lastFiredAt: T0 - 8 * MINUTE }, gone: { since: T0, fired: 9 } } }));
    await put(workspace, "lamp.md", LAMP, "Trim the lamp.");
    await say("hello");
    expect(await stands(runtime, "lamp")).toBe("next check Friday 2026-10-30 · 12:02 PM, last woke you Friday 2026-10-30 · 11:52 AM");
    await looks(runtime, 2);
    expect(await ran(workspace, "lamp.log")).toBe(1);
    expect((await runtime.triggers.view("ada")).triggers.map((each) => [each.trigger.name, each.fired])).toEqual([["lamp", 4]]);
    expect(Object.keys((JSON.parse(readDocument(state) ?? "{}") as { records: Record<string, unknown> }).records)).toEqual(["lamp"]);
  }, named);
});
