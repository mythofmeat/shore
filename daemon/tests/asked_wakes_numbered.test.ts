import { afterAll, afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { AskedWakes } from "../src/autonomy/asked_wakes.ts";
import type { Words } from "../src/autonomy/asked_list.ts";
import { newUsageBudget, type AppConfig } from "../src/config/app.ts";
import type { SidecarRequest } from "../src/llm/types.ts";
import type { ShoreRuntime } from "../src/runtime.ts";
import { readDocument, writeDocument } from "../src/storage/documents.ts";
import { Texts } from "../src/texts/texts.ts";
import { handleListTriggers } from "../src/tools/list_triggers.ts";
import { required } from "../src/util/required.ts";
import { restoreTestEnv } from "./support/env.ts";
import { openLedger } from "./support/ledger_fixture.ts";
import { printed, selfLine, shellCall } from "./support/self.ts";
import { testTmp } from "./support/tmp.ts";
import { MINUTE, T0, at, hold, lastToolResult, stored, textOf, turnsOf, withCharacter, withTriggers, type Script } from "./support/wakes.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

const named = (app: AppConfig): void => {
  withTriggers(app);
  app.chat.display_name = "User";
};

const wake = (...words: string[]): { name: "bash"; input: { command: string } } => ({ name: "bash", input: { command: selfLine("wake", ...words) } });

async function put(folder: string, path: string, settings: readonly string[], text: string): Promise<void> {
  await mkdir(dirname(join(folder, path)), { recursive: true });
  await writeFile(join(folder, path), ["---", "scheduled:", ...settings.map((line) => `  ${line}`), "---", text, ""].join("\n"));
}

async function listed(runtime: ShoreRuntime): Promise<string[]> {
  return (await handleListTriggers(Texts.of(runtime.registry.effectiveConfig("ada")), runtime.triggers.view("ada"), "User")).split("\n\n");
}

async function stands(runtime: ShoreRuntime, name: string): Promise<string> {
  return (await listed(runtime)).find((each) => each.startsWith(`${name} (`))?.split("\n  ")[1] ?? "";
}

const shown = (request: SidecarRequest | undefined): string[] => (turnsOf(request).at(-1)?.[1] ?? "").split("|");

async function ran(workspace: string, file: string): Promise<number> {
  return (await readFile(join(workspace, file), "utf8").catch(() => "")).split("\n").filter((line) => line !== "").length;
}

const resultsIn = (request: SidecarRequest): boolean => request.messages.at(-1)?.content.some((block) => block.type === "tool_result") === true;

const setOffBy = (script: Script): string[] => script.wakes.filter((request) => !resultsIn(request)).map((request) => textOf(request).split("\n").find((line) => line.startsWith("[You asked for this wake")) ?? "");

function answered(script: Script): string {
  const block = script.wakes.findLast(resultsIn)?.messages.at(-1)?.content.findLast((each) => each.type === "tool_result");
  return block?.type === "tool_result" && typeof block.content === "string" ? printed(block.content) : JSON.stringify(block);
}

const waiting = (runtime: ShoreRuntime): [number, string, string, boolean][] => runtime.autonomy.askedWakes("ada").map((each) => [each.number, each.text, each.thread, each.fromWake]);

interface Asks {
  (...words: string[]): Promise<{ text: unknown; failed: boolean } | undefined>;
}

const dropLines = (runtime: ShoreRuntime): string[] => runtime.autonomy.log("ada", 100).filter((event) => event.kind === "wake" && event.detail.includes(" dropped: ")).map((event) => event.detail);

function asking(h: { script: Script; say: (text: string, thread?: string) => Promise<void>; thread: (id: string) => Promise<readonly import("../src/engine/types.ts").Message[]> }, from = "main"): Asks {
  let said = 0;
  return async (...words) => {
    h.script.replyTool = wake(...words);
    said += 1;
    await h.say(`message ${String(said)}`, from);
    return lastToolResult(await h.thread(from));
  };
}

test("a wake asked for in a reply starts once that reply is over, as a one-off that links to the thread she is in, and is shown the exchange that asked", async () => {
  await withCharacter(async ({ runtime, script, say, thread }) => {
    await say("hello");
    const after = hold();
    script.replyHeldAfterTool = after;
    script.replyTool = wake("Finish the bed plan and send it");
    const replying = say("can you finish the bed plan while we talk?");
    await after.started.promise;
    expect(runtime.autonomy.askedWakes("ada").map((each) => [each.number, each.thread, each.from, each.fromWake, each.at])).toEqual([[1, "one-offs", "main", false, undefined]]);
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(0);
    expect(waiting(runtime)).toHaveLength(1);
    after.release.resolve();
    await replying;
    expect(lastToolResult(await thread("main"))).toEqual({ text: 'Wake 1 starts once this turn is over and may run for 30 minutes. It runs in "one-offs", and what it sends is posted there.', failed: false });

    await runtime.autonomy.runDue();
    expect(waiting(runtime)).toEqual([]);
    const opening = textOf(script.wakes[0] as SidecarRequest);
    expect(setOffBy(script)).toEqual(['[You asked for this wake from "main" at Friday 2026-10-30 · 12:00 PM: Finish the bed plan and send it]']);
    expect(opening).toContain('[You asked for this wake from "main" at Friday 2026-10-30 · 12:00 PM: Finish the bed plan and send it]\n\n[This is where you asked for it, in "main":]\n\nUser · Friday 2026-10-30 · 12:00 PM\ncan you finish the bed plan while we talk?\n\nyou · Friday 2026-10-30 · 12:00 PM\nreply to: can you finish the bed plan while we talk?\n\n[Current time: ');
    expect(opening).not.toContain("hello");
    expect(stored(await thread("main")).at(-1)).toEqual(["assistant", "", "reply to: can you finish the bed plan while we talk?"]);
    expect(stored(await thread("one-offs")).at(-1)).toEqual(["assistant", "autonomous", "I found the keeper's log."]);
  }, named);
});

test("three can wait at once, each with its number, calling off the second leaves the other two, and the list shows them", async () => {
  await withCharacter(async (h) => {
    const { runtime } = h;
    await runtime.registry.createThread("ada", "garden");
    const asks = asking(h);
    expect(await asks("Ask how the interview went", "--when", "2026-10-30 18:00")).toEqual({ text: 'Wake 1 starts Friday 2026-10-30 · 6:00 PM and may run for 30 minutes. It runs in "one-offs", and what it sends is posted there.', failed: false });
    expect(await asks("See whether the seed order shipped", "--when", "2h", "--to", "garden", "--limit", "10m")).toEqual({ text: 'io: Nothing wakes in a chat thread, so a wake can\'t be asked for in "garden". Leave out `--to`: the wake runs in your scheduled conversation for one-offs, and from there `shore self send --to garden` posts in "garden".', failed: true });
    expect(await asks("See whether the seed order shipped", "--when", "2h", "--limit", "10m")).toEqual({ text: 'Wake 2 starts Friday 2026-10-30 · 2:00 PM and may run for 10 minutes. It runs in "one-offs", and what it sends is posted there.', failed: false });
    expect(await asks("Send the week's notes", "--when", "2026-10-31 09:00")).toEqual({ text: 'Wake 3 starts Saturday 2026-10-31 · 9:00 AM and may run for 30 minutes. It runs in "one-offs", and what it sends is posted there.', failed: false });
    expect(await listed(runtime)).toEqual([
      "Your schedules, from your workspace.",
      [
        "Wakes you asked for that haven't started:",
        '1. Friday 2026-10-30 · 6:00 PM, runs in "one-offs": Ask how the interview went',
        '2. Friday 2026-10-30 · 2:00 PM, runs in "one-offs": See whether the seed order shipped',
        '3. Saturday 2026-10-31 · 9:00 AM, runs in "one-offs": Send the week\'s notes',
      ].join("\n"),
    ]);

    expect(await asks("--call-off", "2")).toEqual({ text: "Called off wake 2, which was to start Friday 2026-10-30 · 2:00 PM: See whether the seed order shipped", failed: false });
    expect(await asks("--call-off", "2")).toEqual({ text: "io: you have no wake 2 waiting; `shore self schedules` lists the ones that are", failed: true });
    expect(await asks("--call-off", "two")).toEqual({ text: "invalid args: `--call-off` takes the number of a wake that is waiting, like 3; `shore self schedules` lists them", failed: true });
    expect(waiting(runtime).map(([number]) => number)).toEqual([1, 3]);
    expect((await asks("Water the beds", "--when", "1h", "--limit", "100h"))?.text).toBe('Wake 4 starts Friday 2026-10-30 · 1:00 PM and may run for 2 hours. It runs in "one-offs", and what it sends is posted there.');

    await runtime.autonomy.runDue();
    expect(h.script.wakes).toHaveLength(0);
  }, named);
});

test("what she can't ask for is refused with the reason, and nothing waits", async () => {
  await withCharacter(async (h) => {
    const { runtime } = h;
    const asks = asking(h);
    expect(await asks()).toEqual({ text: "invalid args: a reason is required: what the wake is for", failed: true });
    expect(await asks("Look in", "--to", "nowhere")).toEqual({ text: 'io: you have no thread "nowhere" to be woken in; the `threads` view in your chat logs lists the ones you have', failed: true });
    expect((await asks("Look in", "--when", "2026-10-30 11:00"))?.failed).toBe(true);
    expect((await asks("Look in", "--when", "soon"))?.failed).toBe(true);
    expect(await asks("--run", "nothing")).toEqual({ text: 'io: you have no schedule "nothing"; `shore self schedules` lists the ones you have', failed: true });
    expect(await asks("Look in", "--call-off", "1")).toEqual({ text: "invalid args: `--call-off` takes no text of its own", failed: true });
    expect(waiting(runtime)).toEqual([]);

    const words: Words = { texts: new Texts(), user: "User", clock: () => "", length: () => "" };
    for (let index = 0; index < 20; index += 1) runtime.autonomy.requestWake("ada", { text: `wake ${String(index + 1)}`, thread: "one-offs", from: "main", fromWake: false, limitMs: 30 * MINUTE, at: T0 + (index + 1) * 60 * MINUTE }, words);
    expect(waiting(runtime)).toHaveLength(20);
    expect(await asks("One more")).toEqual({ text: "io: you have 20 wakes waiting, which is the most. Call one off first with `shore self wake --call-off N`; `shore self schedules` lists them", failed: true });
    expect(waiting(runtime)).toHaveLength(20);
  }, named);
});

test("two asked for the same time are two wakes, one after the other, the lower number first", async () => {
  await withCharacter(async (h) => {
    const { runtime, script, thread } = h;
    const asks = asking(h);
    await asks("Write the second half", "--when", "2026-10-30 12:30");
    await asks("Write the first half", "--when", "2026-10-30 12:30");
    await asks("Do this one before both", "--when", "2026-10-30 12:20", "--limit", "12m");
    at(31);
    await runtime.autonomy.runDue();
    expect(textOf(script.wakes[0] as SidecarRequest)).toContain("This wake can run for up to 12 minutes.");
    expect(setOffBy(script)).toEqual([
      '[You asked for this wake from "main" at Friday 2026-10-30 · 12:00 PM: Do this one before both]',
      '[You asked for this wake from "main" at Friday 2026-10-30 · 12:00 PM: Write the second half]',
      '[You asked for this wake from "main" at Friday 2026-10-30 · 12:00 PM: Write the first half]',
    ]);
    expect(stored(await thread("one-offs")).filter(([role, origin]) => role === "assistant" && origin === "autonomous")).toHaveLength(3);
    expect(waiting(runtime)).toEqual([]);
  }, named);
});

test("a wake asked for in a conversation runs though she has gone dormant since, and one asked for from a wake is dropped and told once", async () => {
  await withCharacter(async (h) => {
    const { runtime, script, workspace, say } = h;
    await put(workspace, "lamp.md", ["every: 10m", "cooldown: 0s"], "Trim the lamp.");
    const asks = asking(h);
    await asks("Ask how the interview went", "--when", "2026-10-30 18:00");
    script.beatTool = wake("Look at the lamp again", "--when", "2026-10-30 17:00");
    at(10);
    await runtime.triggers.tick();
    await runtime.autonomy.runDue();
    expect(answered(script)).toBe('Wake 2 starts Friday 2026-10-30 · 5:00 PM and may run for 30 minutes. It runs in "one-offs", and what it sends is posted there.\nIf you are dormant then, it is dropped, and you are told.');
    expect(waiting(runtime)).toEqual([[1, "Ask how the interview went", "one-offs", false], [2, "Look at the lamp again", "one-offs", true]]);

    runtime.autonomy.forceDormancy("ada", "dormant");
    const before = script.wakes.length;
    at(5 * 60 + 1);
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(before);
    expect(waiting(runtime)).toEqual([[1, "Ask how the interview went", "one-offs", false]]);
    expect(dropLines(runtime)).toEqual(["Wake 2 dropped: asked for from a wake, and dormant at its time"]);
    at(6 * 60 + 1);
    await runtime.autonomy.runDue();
    expect(setOffBy(script).at(-1)).toBe('[You asked for this wake from "main" at Friday 2026-10-30 · 12:00 PM: Ask how the interview went]');
    expect(waiting(runtime)).toEqual([]);

    at(6 * 60 + 30);
    await say("back");
    expect(shown(script.replies.at(-1))[0]).toContain("[Wake 2 was dropped: you asked for it from a wake, and you were dormant at its time, Friday 2026-10-30 · 5:00 PM. It was: Look at the lamp again]");
    await say("and again");
    expect(shown(script.replies.at(-1)).join("\n")).not.toContain("Wake 2");
  }, named);
});

test("a wake she asked for can't ask for another, so wakes don't chain", async () => {
  await withCharacter(async (h) => {
    const { runtime, script } = h;
    await asking(h)("Finish the bed plan and send it");
    script.beatTool = wake("And then once more", "--when", "1h");
    await runtime.autonomy.runDue();
    expect(setOffBy(script)).toHaveLength(1);
    expect(answered(script)).toBe("io: a wake can't be asked for from here: one you asked for can't ask for another");
    expect(waiting(runtime)).toEqual([]);
  }, named);
});

test("while your switch is off she can't ask and nothing she asked for starts, and what waited starts once it is back on", async () => {
  let settings: AppConfig | undefined;
  await withCharacter(async (h) => {
    const { runtime, script, reload } = h;
    const app = settings as AppConfig;
    const asks = asking(h);
    await asks("Ask how the interview went", "--when", "10m");
    app.wakes.enabled = false;
    await reload();
    at(11);
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(0);
    expect(waiting(runtime).map(([number]) => number)).toEqual([1]);
    expect(await asks("One more")).toEqual({ text: "io: User has your wakes switched off, so nothing would wake you", failed: true });

    app.wakes.enabled = true;
    await reload();
    at(12);
    await runtime.autonomy.runDue();
    expect(setOffBy(script)).toEqual(['[You asked for this wake from "main" at Friday 2026-10-30 · 12:00 PM: Ask how the interview went]']);
    expect(waiting(runtime)).toEqual([]);
  }, (app) => {
    named(app);
    settings = app;
  });
});

test("a wake she asked for whose model call fails is not tried again, and she is told once what it was for", async () => {
  await withCharacter(async (h) => {
    const { runtime, script, say } = h;
    await asking(h)("Ask how the interview went", "--when", "10m");
    script.fails = new Error("the provider hung up");
    at(11);
    await runtime.autonomy.runDue();
    expect(waiting(runtime)).toEqual([]);
    at(12);
    await runtime.autonomy.runDue();
    expect(setOffBy(script)).toHaveLength(1);
    await say("back");
    expect(shown(script.replies.at(-1))).toEqual(["[Wake 1, which you asked for, failed at Friday 2026-10-30 · 12:11 PM: the provider hung up. It isn't tried again. It was: Ask how the interview went]", "back"]);
    await say("and again");
    expect(shown(script.replies.at(-1))).toEqual(["and again"]);
  }, named);
});

test("a wake she asked for whose scheduled conversation is on hold at its time is dropped, and she is told once", async () => {
  await withCharacter(async (h) => {
    const { runtime, script, say, command } = h;
    await runtime.registry.ensureFeedThread("ada", undefined);
    const asks = asking(h);
    await asks("See whether the seed order shipped", "--when", "10m");
    await command("thread_hold", { name: "one-offs", on_hold: true });
    expect(waiting(runtime).map(([number]) => number)).toEqual([1]);
    at(11);
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(0);
    expect(waiting(runtime)).toEqual([]);
    expect(dropLines(runtime)).toEqual(['Wake 1 dropped: "one-offs" is on hold']);
    await say("back");
    expect(shown(script.replies.at(-1))).toEqual(['[Wake 1 was dropped: "one-offs", where it was to run, was on hold at its time, Friday 2026-10-30 · 12:10 PM. It was: See whether the seed order shipped]', "back"]);
    await say("and again");
    expect(shown(script.replies.at(-1))).toEqual(["and again"]);
  }, named);
});

test("--run wakes her once for a schedule whether or not its check prints, with the schedule's own text, and leaves its times alone", async () => {
  await withCharacter(async (h) => {
    const { runtime, script, workspace, say } = h;
    await put(workspace, "mail.md", ["at: 08:00", "check: echo ran >> mail.log", "limit: 20m"], "Read the mail and answer what is urgent.");
    await put(workspace, "sweep.md", ["every: 1h", "check: echo ran >> sweep.log", "wake: false"], "");
    await say("hello");
    expect(await asking(h)("--run", "sweep")).toEqual({ text: 'io: your schedule "sweep" never wakes you, so there is no wake of it to run', failed: true });
    expect(await stands(runtime, "mail")).toBe("next check Saturday 2026-10-31 · 8:00 AM, hasn't woken you yet");
    expect(await asking(h)("--run", "mail")).toEqual({ text: 'Wake 1 starts once this turn is over, for your schedule "mail", whether or not its check prints, and may run for 20 minutes. It runs in "mail", and what it sends is posted there.', failed: false });
    expect((await listed(runtime)).at(-1)).toBe('Wakes you asked for that haven\'t started:\n1. once this turn is over, runs in "mail": your schedule "mail", once');
    expect(await ran(workspace, "mail.log")).toBe(0);

    script.beatTool = wake("--run", "mail");
    await runtime.autonomy.runDue();
    expect(answered(script)).toBe("io: a wake can't be asked for from here: one you asked for can't ask for another");
    expect(await ran(workspace, "mail.log")).toBe(1);
    const opening = textOf(script.wakes[0] as SidecarRequest);
    expect(opening).toContain('[You asked for this wake of your schedule "mail" from "main" at Friday 2026-10-30 · 12:00 PM]\n\n[This is its file, `mail.md`:]\n\nRead the mail and answer what is urgent.');
    expect(opening).toContain("This wake can run for up to 20 minutes.");
    expect(await stands(runtime, "mail")).toBe("next check Saturday 2026-10-31 · 8:00 AM, last woke you Friday 2026-10-30 · 12:00 PM");
    expect(waiting(runtime)).toEqual([]);
  }, named);
});

test("a schedule that comes due waits behind a wake she asked for whose time has come", async () => {
  await withCharacter(async (h) => {
    const { runtime, script, workspace } = h;
    await put(workspace, "lamp.md", ["every: 10m", "cooldown: 0s", "check: echo ran >> lamp.log; echo the lamp is low"], "Trim the lamp.");
    await asking(h)("Ask how the interview went", "--when", "10m");
    at(10);
    await runtime.triggers.tick();
    expect(await ran(workspace, "lamp.log")).toBe(0);
    expect(await stands(runtime, "lamp")).toStartWith("waiting: another wake is running");
    await runtime.autonomy.runDue();
    expect(setOffBy(script)).toHaveLength(1);
    await runtime.triggers.tick();
    expect(await ran(workspace, "lamp.log")).toBe(1);
  }, named);
});

test("a schedule that comes due waits behind a wake queued to start, not only behind one that is running", async () => {
  await withCharacter(async (h) => {
    const { runtime, workspace, command } = h;
    await put(workspace, "lamp.md", ["every: 10m", "cooldown: 0s", "check: echo ran >> lamp.log; echo the lamp is low"], "Trim the lamp.");
    await put(workspace, "mail.md", ["every: 1h"], "Read the mail.");
    await h.say("hello");
    expect(await command("schedule_run", { name: "mail" })).toMatchObject({ type: "command_output", data: { started: "queued" } });
    at(10);
    await runtime.triggers.tick();
    expect(await ran(workspace, "lamp.log")).toBe(0);
    expect(await stands(runtime, "lamp")).toStartWith("waiting: another wake is running");
  }, named);
});

test("a schedule that comes due waits behind a wake asked for from a wake, once its time has come", async () => {
  await withCharacter(async (h) => {
    const { runtime, script, workspace } = h;
    await put(workspace, "lamp.md", ["every: 10m", "cooldown: 0s", "check: echo ran >> lamp.log; echo the lamp is low"], "Trim the lamp.");
    await h.say("hello");
    script.beatTool = shellCall("wake_in_thread", { reason: "Look again.", when: "10m" });
    await h.wakeNow();
    expect(runtime.autonomy.askedWakes("ada").map((each) => each.fromWake)).toEqual([true]);
    at(10);
    await runtime.triggers.tick();
    expect(await ran(workspace, "lamp.log")).toBe(0);
    expect(await stands(runtime, "lamp")).toStartWith("waiting: another wake is running");
  }, named);
});

test("a wake of a schedule she asked for whose model call fails is told once, as that schedule's wake failing, and not again by its number", async () => {
  await withCharacter(async (h) => {
    const { runtime, script, workspace, say } = h;
    await put(workspace, "lamp.md", ["every: 10h"], "Trim the lamp.");
    await say("hello");
    expect(await asking(h)("--run", "lamp")).toMatchObject({ failed: false });
    script.fails = new Error("the provider hung up");
    at(1);
    await runtime.autonomy.runDue();
    script.fails = undefined;
    at(2);
    await say("back");
    expect(shown(script.replies.at(-1))).toEqual(['[The wake of "lamp" at Friday 2026-10-30 · 12:01 PM failed: the provider hung up. It comes due again Friday 2026-10-30 · 10:00 PM.]', "back"]);
  }, named);
});

test("with no wake she asked for due, the list of them is left as it is", async () => {
  await withCharacter(async (h) => {
    const { runtime, say } = h;
    await say("hello");
    await asking(h)("Ask how the interview went", "--when", "10m");
    const set = spyOn(AskedWakes.prototype, "set");
    try {
      at(5);
      await runtime.autonomy.runDue();
      await say("still here");
      expect(set).not.toHaveBeenCalled();
    } finally {
      set.mockRestore();
    }
    expect(waiting(runtime)).toEqual([[1, "Ask how the interview went", "one-offs", false]]);
  }, named);
});

test("a wake of a schedule she asked for, whose file is gone by its time, fails and she is told why", async () => {
  await withCharacter(async (h) => {
    const { runtime, script, workspace, say } = h;
    await put(workspace, "lamp.md", ["every: 10m"], "Trim the lamp.");
    expect(await asking(h)("--run", "lamp")).toMatchObject({ failed: false });
    await rm(join(workspace, "lamp.md"));
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(0);
    await say("back");
    expect(shown(script.replies.at(-1))[0]).toContain('you have no schedule "lamp" any more');
  }, named);
});

test("wakes that waited one per thread get numbers in the order they were asked, and what waits outlives a restart with what she has yet to be told", async () => {
  const root = await mkdtemp(testTmp("shore-asked-"));
  at(0);
  writeDocument(join(root, "data", "ada", "asked_wakes.json"), JSON.stringify([
    { thread: "garden", from: "main", reason: "The later ask", at: T0 - 10 * MINUTE, startsAt: T0 + 30 * MINUTE, limitMs: 10 * MINUTE },
    { thread: "main", from: "garden", reason: "The earlier ask", at: T0 - 60 * MINUTE, startsAt: T0 + 20 * MINUTE },
  ]));
  await withCharacter(async (h) => {
    const { runtime, script, say } = h;
    await runtime.registry.createThread("ada", "garden");
    await say("hello");
    expect(runtime.autonomy.askedWakes("ada")).toEqual([
      { number: 1, text: "The earlier ask", thread: "main", from: "garden", at: T0 + 20 * MINUTE, askedAt: T0 - 60 * MINUTE, fromWake: false, limitMs: 30 * MINUTE },
      { number: 2, text: "The later ask", thread: "garden", from: "main", at: T0 + 30 * MINUTE, askedAt: T0 - 10 * MINUTE, fromWake: false, limitMs: 10 * MINUTE },
    ]);
    await asking(h)("A third", "--when", "2026-10-30 13:00");
    script.fails = new Error("the provider hung up");
    at(21);
    await runtime.autonomy.runDue();
    expect(waiting(runtime).map(([number]) => number)).toEqual([2, 3]);
  }, named, root);
  expect(JSON.parse(readDocument(join(root, "data", "ada", "asked_wakes.json")) ?? "{}")).toMatchObject({ waiting: [{ number: 2 }, { number: 3 }], news: [{ about: "failed", wake: { number: 1 } }] });

  await withCharacter(async (h) => {
    const { runtime, script, say } = h;
    at(22);
    await say("back");
    expect(waiting(runtime)).toEqual([[2, "The later ask", "garden", false], [3, "A third", "one-offs", false]]);
    await say("and again");
    expect(script.replies.flatMap(shown).filter((line) => line.startsWith("[Wake "))).toEqual(["[Wake 1, which you asked for, failed at Friday 2026-10-30 · 12:21 PM: the provider hung up. It isn't tried again. It was: The earlier ask]"]);
    at(31);
    await runtime.autonomy.runDue();
    expect(setOffBy(script)).toEqual(['[You asked for this wake from "main" at Friday 2026-10-30 · 11:50 AM: The later ask]']);
  }, named, root);
});

test("a wake asked for with --to a sealed thread runs inside it, and what it sends stays there", async () => {
  await withCharacter(async (h) => {
    const { runtime, script, say, wakeNow, thread } = h;
    await say("hello");
    script.beatTool = shellCall("threads", { action: "start", name: "gift", label: "Something for you", sealed_until: "2026-10-31 08:00" });
    script.sends = undefined;
    at(10);
    await wakeNow();
    expect(await asking(h)("Start on it.", "--to", "gift")).toEqual({ text: 'Wake 1 starts once this turn is over and may run for 30 minutes. It runs in "gift", and what it sends is posted there.', failed: false });
    script.sends = "Happy birthday!";
    at(20);
    await runtime.autonomy.runDue();
    expect(setOffBy(script).at(-1)).toBe('[You asked for this wake from "main" at Friday 2026-10-30 · 12:10 PM: Start on it.]');
    const gift = (await runtime.registry.sealedEngine("ada", "gift"))?.messages() ?? [];
    expect(gift.at(-1)).toMatchObject({ role: "assistant", origin: "autonomous", content: "Happy birthday!" });
    expect((await thread("main")).map((message) => message.content)).not.toContain("Happy birthday!");
  }, named);
});

test("a wake that a schedule's wake asks for without a time starts when that wake is over, as a one-off", async () => {
  await withCharacter(async (h) => {
    const { runtime, script, workspace, say, thread } = h;
    await put(workspace, "beds.md", ["every: 10m", "cooldown: 0s"], "Look at the beds.");
    await say("hello");
    script.beatTool = wake("Look at the cold frame too");
    at(10);
    await runtime.triggers.tick();
    await runtime.autonomy.runDue();
    const started = script.wakes.filter((request) => !resultsIn(request)).map((request) => textOf(request).split("\n").find((line) => line.startsWith("[You") || line.startsWith("[Your schedule")) ?? "");
    expect(started).toEqual([
      '[Your schedule "beds" came due at Friday 2026-10-30 · 12:10 PM]',
      '[You asked for this wake from "beds" at Friday 2026-10-30 · 12:10 PM: Look at the cold frame too]',
    ]);
    expect(stored(await thread("beds")).filter(([role, origin]) => role === "assistant" && origin === "autonomous")).toHaveLength(1);
    expect(stored(await thread("one-offs")).filter(([role, origin]) => role === "assistant" && origin === "autonomous")).toHaveLength(1);
    expect(textOf(required(script.wakes.filter((request) => !resultsIn(request))[1]))).not.toContain("This is where you asked for it");
    expect(waiting(runtime)).toEqual([]);
  }, named);
});

test("a wake she asked for that a usage budget refuses is told to her as failed, in the budget's words", async () => {
  await withCharacter(async (h) => {
    const { runtime, script, data, say } = h;
    await asking(h)("Ask how the interview went", "--when", "10m");
    const ledger = openLedger(join(data, "shore.db"));
    ledger.query(`INSERT INTO calls (ts, character, provider, api_key_name, model, call_type, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
        total_ms, ttft_ms, finish_reason, thinking_enabled, cost_source, total_cost)
      VALUES (?1, 'ada', 'anthropic', 'default', 'claude-fixture', 'wake', 10, 5, 0, 0, 100, 10, 'end_turn', 0, 'pricing_catalog', 5.0)`).run(new Date().toISOString());
    ledger.close();
    at(11);
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(0);
    expect(waiting(runtime)).toEqual([]);
    await say("back");
    expect(shown(script.replies.at(-1))).toEqual(['[Wake 1, which you asked for, failed at Friday 2026-10-30 · 12:11 PM: budget "evenings" is over its month limit ($5.00/$1.00); resets 2026-11-01 12:00 AM. It isn\'t tried again. It was: Ask how the interview went]', "back"]);
    await say("and again");
    expect(shown(script.replies.at(-1))).toEqual(["and again"]);
  }, (app) => {
    named(app);
    app.usage.timezone = "utc";
    app.budgets = [{ ...newUsageBudget(), name: "evenings", period: "month", cost_usd: 1, limit_action: "pause_wakes" }];
  });
});

test("a wake asked for from a chat thread archived before its time still runs, without the exchange that asked", async () => {
  await withCharacter(async (h) => {
    const { runtime, script, command } = h;
    await runtime.registry.createThread("ada", "garden");
    await asking(h, "garden")("See whether the seed order shipped", "--when", "10m");
    expect(await command("archive_thread", { name: "garden" })).toMatchObject({ type: "command_output" });
    at(11);
    await runtime.autonomy.runDue();
    const opening = textOf(required(script.wakes[0]));
    expect(setOffBy(script)).toEqual(['[You asked for this wake from "garden" at Friday 2026-10-30 · 12:00 PM: See whether the seed order shipped]']);
    expect(opening).not.toContain("This is where you asked for it");
    expect(waiting(runtime)).toEqual([]);
  }, named);
});
