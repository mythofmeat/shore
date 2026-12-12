import { afterAll, afterEach, expect, setSystemTime, test } from "bun:test";
import { shellCall } from "./support/self.ts";
import { dirname } from "node:path";

import { TurnAutonomyBridge } from "../src/autonomy/registration.ts";
import { restoreTestEnv } from "./support/env.ts";
import { rejectionOf } from "./support/outcome.ts";
import { MINUTE, T0, at, handOff, hold, lastToolResult, said, setOffBy, turnsOf, wakeShown, withCharacter, wroteLast } from "./support/wakes.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

test("a reply asks to be woken at a time, and the wake starts in the scheduled conversation for one-offs then and not before, though Shore restarts in between", async () => {
  let root = "";
  await withCharacter(async ({ runtime, script, data, say, thread }) => {
    root = dirname(data);
    script.replyTool = shellCall("wake_in_thread", { reason: "See how the bread rose.", when: "in 3 hours" });
    await say("remind yourself to check the bread");
    expect(lastToolResult(await thread("main"))).toEqual({
      text: 'Wake 1 starts Friday 2026-10-30 · 3:00 PM and may run for 30 minutes. It runs in "one-offs", and what it sends is posted there.',
      failed: false,
    });
    at(179);
    await runtime.autonomy.runDue();
    expect(script.wakes).toEqual([]);
  }, handOff());

  await withCharacter(async ({ runtime, script }) => {
    const started = new TurnAutonomyBridge(runtime.autonomy);
    started.ensureState("ada", runtime.registry.effectiveConfig("ada"));
    await started.settled("ada");
    script.sends = undefined; script.closing = "Done.";
    at(179);
    await runtime.autonomy.runDue();
    expect(script.wakes).toEqual([]);
    at(180);
    await runtime.autonomy.runDue();
    expect(script.wakes.map((request) => request.context?.thread)).toEqual(["one-offs", "one-offs"]);
    expect(setOffBy(turnsOf(script.wakes[0]).at(-1)?.[1])).toEqual(['[You asked for this wake from "main" at Friday 2026-10-30 · 12:00 PM: See how the bread rose.]']);
    at(240);
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(2);
  }, handOff(), root);
});

test("a wake is refused for a thread named in a way no thread is, for a chat thread, without its text, or for a limit that isn't a length of a minute or more, and nothing waits", async () => {
  await withCharacter(async ({ runtime, script, say, thread }) => {
    await runtime.registry.createThread("ada", "ring");
    await say("hello");
    const refused = async (input: Record<string, unknown>): Promise<unknown> => {
      script.replyTool = shellCall("wake_in_thread", input);
      await say("go on");
      const result = lastToolResult(await thread("main"));
      expect(result?.failed).toBe(true);
      return result?.text;
    };
    expect(await refused({ thread: "the ring", reason: "r" })).toContain("a thread is named by its id, as the `threads` view in your chat logs lists it");
    expect(await refused({ thread: "  ", reason: "r" })).toContain("a thread is named by its id, as the `threads` view in your chat logs lists it");
    expect(await refused({ thread: "ring", reason: "  " })).toContain("a reason is required: what the wake is for");
    expect(await refused({ thread: "ring", reason: "r", limit: "soon" })).toContain('--limit must be a length of time, like "45m" or "2h"');
    expect(await refused({ thread: "ring", reason: "r", limit: "59s" })).toContain("--limit can't be shorter than a minute");
    expect(await refused({ thread: "t".repeat(64), reason: "r" })).toBe(`io: you have no thread "${"t".repeat(64)}" to be woken in; the \`threads\` view in your chat logs lists the ones you have`);
    expect(await refused({ thread: "t".repeat(65), reason: "r" })).toBe("invalid args: a thread is named by its id, as the `threads` view in your chat logs lists it");
    expect(await refused({ thread: "ring", reason: "r" })).toBe('io: Nothing wakes in a chat thread, so a wake can\'t be asked for in "ring". Leave out `--to`: the wake runs in your scheduled conversation for one-offs, and from there `shore self send --to ring` posts in "ring".');
    expect(runtime.autonomy.askedWakes("ada")).toEqual([]);
    script.sends = undefined; script.closing = "Done.";
    at(20);
    await runtime.autonomy.runDue();
    expect(script.wakes).toEqual([]);

    script.replyTool = shellCall("wake_in_thread", { reason: "Tell the next part.", limit: "1m" });
    await say("off you go");
    expect(lastToolResult(await thread("main"))).toEqual({
      text: 'Wake 1 starts once this turn is over and may run for 1 minute. It runs in "one-offs", and what it sends is posted there.', failed: false,
    });
    await runtime.autonomy.runDue();
    expect(turnsOf(script.wakes[0])).toEqual([
      ["user", wakeShown("12:20 PM", [wroteLast("a minute ago", 'your home thread "main"')], ['[You asked for this wake from "main" at Friday 2026-10-30 · 12:20 PM: Tell the next part.]', '[This is where you asked for it, in "main":]', said("User", "12:20 PM", "off you go"), said("you", "12:20 PM", "reply to: off you go")], "1 minute", "50 seconds", "One-offs")],
    ]);
    expect((await thread("one-offs")).map((message) => message.wake)).toEqual([
      { at: "2026-10-30T12:20:00.000Z", thread: "one-offs", asked: { thread: "main", at: "2026-10-30T12:20:00.000Z" } },
      ...Array.from({ length: (await thread("one-offs")).length - 1 }, () => ({ at: "2026-10-30T12:20:00.000Z", thread: "one-offs" })),
    ]);

  }, handOff());
});
test("the character calls off a wake it asked for that hasn't started by its number, from a reply, from a wake, or with her wakes switched off, and nothing wakes it then", async () => {
  await withCharacter(async ({ runtime, script, say, thread, reload }) => {
    await runtime.registry.createThread("ada", "ring");
    await runtime.registry.createThread("ada", "garden");
    await say("hello");
    const reply = async (input: Record<string, unknown>): Promise<{ text: unknown; failed: boolean } | undefined> => {
      script.replyTool = shellCall("wake_in_thread", input);
      await say("go on");
      return lastToolResult(await thread("main"));
    };
    const calledOff = (): string[] => runtime.autonomy.log("ada", 100).filter((event) => event.kind === "wake").map((event) => event.detail);
    expect(await reply({ reason: "See how the bread rose.", when: "in 3 hours" })).toMatchObject({ failed: false });
    at(1);
    expect(await reply({ call_off: 1 })).toEqual({ text: "Called off wake 1, which was to start Friday 2026-10-30 · 3:00 PM: See how the bread rose.", failed: false });
    expect(await reply({ call_off: 1 })).toEqual({ text: "io: you have no wake 1 waiting; `shore self schedules` lists the ones that are", failed: true });
    expect(calledOff()).toEqual(['Wake 1 called off from "main": See how the bread rose.']);

    at(2);
    expect(await reply({ reason: "Water the beans.", when: "in 3 hours" })).toMatchObject({ failed: false });
    script.replyTool = undefined;
    script.beatTool = shellCall("wake_in_thread", { call_off: 1 });
    script.sends = undefined; script.closing = "Done.";
    runtime.autonomy.wakeFor("ada", { name: "show", reason: "show is due", at: T0 + 20 * MINUTE, thread: "ring", file: "show.md" });
    at(20);
    await runtime.autonomy.runDue();
    expect(script.wakes.map((request) => request.context?.thread)).toEqual(["show", "show"]);
    expect(lastToolResult(await thread("show"))).toEqual({ text: "Called off wake 1, which was to start Friday 2026-10-30 · 3:02 PM: Water the beans.", failed: false });
    expect(calledOff().at(-1)).toBe('Wake 1 called off from "show": Water the beans.');

    at(21);
    expect(await reply({ reason: "Tell part three.", when: "in 3 hours" })).toMatchObject({ failed: false });
    runtime.registry.effectiveConfig("ada").app.wakes.enabled = false;
    await reload();
    expect(await reply({ reason: "Tell part four." })).toEqual({ text: "io: peggy has your wakes switched off, so nothing would wake you", failed: true });
    expect(await reply({ call_off: 1 })).toEqual({ text: "Called off wake 1, which was to start Friday 2026-10-30 · 3:21 PM: Tell part three.", failed: false });
    runtime.registry.effectiveConfig("ada").app.wakes.enabled = true;
    await reload();
    expect(runtime.autonomy.askedWakes("ada")).toEqual([]);
    at(240);
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(2);
  }, handOff());
});
test("a wake the character asked for is no longer waiting once it starts: while it runs it can't be called off, its number is free again, and a new one asked for then starts after it", async () => {
  await withCharacter(async ({ runtime, script, say, thread }) => {
    await runtime.registry.createThread("ada", "ring");
    await say("hello");
    const ask = async (input: Record<string, unknown>): Promise<{ text: unknown; failed: boolean } | undefined> => {
      script.replyTool = shellCall("wake_in_thread", input);
      await say("go on");
      return lastToolResult(await thread("main"));
    };
    at(1);
    expect(await ask({ reason: "Tell part two.", when: "10m" })).toMatchObject({ failed: false });

    script.sends = undefined; script.closing = "Done.";
    const held = hold();
    script.beatHeld = held;
    at(11);
    const waking = runtime.autonomy.runDue();
    await held.started.promise;
    expect(runtime.autonomy.askedWakes("ada")).toEqual([]);

    at(12);
    expect(await ask({ call_off: 1 })).toEqual({ text: "io: you have no wake 1 waiting; `shore self schedules` lists the ones that are", failed: true });
    expect(await ask({ reason: "Tell part three." })).toEqual({ text: 'Wake 1 starts once this turn is over and may run for 30 minutes. It runs in "one-offs", and what it sends is posted there.', failed: false });
    held.release.resolve();
    await waking;
    expect(script.wakes.map((request) => request.context?.thread).slice(0, 2)).toEqual(["one-offs", "one-offs"]);
    expect(setOffBy(turnsOf(script.wakes[0]).at(-1)?.[1])).toEqual(['[You asked for this wake from "main" at Friday 2026-10-30 · 12:01 PM: Tell part two.]']);

    at(13);
    await runtime.autonomy.runDue();
    expect(script.wakes.map((request) => request.context?.thread)).toEqual(["one-offs", "one-offs", "one-offs", "one-offs"]);
    expect(setOffBy(turnsOf(script.wakes[2]).at(-1)?.[1])).toEqual(['[You asked for this wake from "main" at Friday 2026-10-30 · 12:12 PM: Tell part three.]']);
  }, handOff());
});
test("the message a wake posted at the end of a chat thread can't be regenerated away, and the thread is left as it was", async () => {
  await withCharacter(async ({ runtime, script, say, regenerate, thread }) => {
    await say("hello");
    script.sends = "The lamp is lit."; script.sendsTo = "main"; script.closing = "Looked in.";
    runtime.autonomy.wakeFor("ada", { name: "lamp", reason: "Look in.", at: T0 + 60 * MINUTE, file: "lamp.md" });
    at(60);
    await runtime.autonomy.runDue();
    const home = await thread("main");
    expect(home.at(-1)?.content).toBe("The lamp is lit.");
    const refusal = await rejectionOf(regenerate("main"));
    expect([(refusal as Error).name, (refusal as Error).message, (refusal as { code?: string }).code]).toEqual([
      "WakeTurnError", "The last turn here is a wake of ada's own, not a reply to you, so there is nothing to regenerate. Write to ada instead.", "invalid_request",
    ]);
    expect(await thread("main")).toEqual(home);
  });
});

test("a wake's message posted in the home thread isn't taken for the user writing there, and a reply after it elsewhere can be regenerated", async () => {
  await withCharacter(async ({ runtime, script, say, regenerate, thread }) => {
    await runtime.registry.createThread("ada", "garden");
    await say("hello");
    at(2);
    await say("the beans are up", "garden");
    script.sends = "The lamp is lit."; script.sendsTo = "main"; script.closing = "Looked in.";
    runtime.autonomy.wakeFor("ada", { name: "lamp", reason: "Look in.", at: T0 + 60 * MINUTE, file: "lamp.md" });
    at(60);
    await runtime.autonomy.runDue();
    expect((await thread("main")).at(-1)?.content).toBe("The lamp is lit.");

    at(200);
    await say("and the peas", "garden");
    expect((await thread("garden")).at(-2)?.last_elsewhere).toEqual({ thread: "main", at: new Date(T0).toISOString() });
    await regenerate("garden");
    expect((await thread("garden")).at(-1)?.content).toBe("reply to: and the peas");
  });
});
