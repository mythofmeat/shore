import { afterAll, afterEach, expect, setSystemTime, test } from "bun:test";
import { shellCall } from "./support/self.ts";
import { dirname } from "node:path";

import { TurnAutonomyBridge } from "../src/autonomy/registration.ts";
import { restoreTestEnv } from "./support/env.ts";
import { rejectionOf } from "./support/outcome.ts";
import { MINUTE, T0, at, handOff, hold, lastToolResult, setOffBy, turnsOf, wakeShown, withCharacter, wroteLast } from "./support/wakes.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

test("a reply asks to be woken in its own thread at a time, and the wake starts there then and not before, though Shore restarts in between", async () => {
  let root = "";
  await withCharacter(async ({ runtime, script, data, say, thread }) => {
    root = dirname(data);
    script.replyTool = shellCall("wake_in_thread", { thread: "main", reason: "See how the bread rose.", when: "in 3 hours" });
    await say("remind yourself to check the bread");
    expect(lastToolResult(await thread("main"))).toEqual({
      text: 'Shore will wake you for "main" for up to 30 minutes at Friday 2026-10-30 · 3:00 PM. If you are dormant then, or peggy has switched your wakes off, it is dropped.',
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
    expect(script.wakes.map((request) => request.context?.thread)).toEqual(["main", "main"]);
    expect(setOffBy(turnsOf(script.wakes[0]).at(-1)?.[1])).toEqual(['[You asked for this wake from "main" at Friday 2026-10-30 · 12:00 PM: See how the bread rose.]']);
    at(240);
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(2);
  }, handOff(), root);
});

test("a wake handed to a thread that the user then puts on hold is skipped when it comes due, and the log says why", async () => {
  await withCharacter(async ({ runtime, script, say, command }) => {
    await runtime.registry.createThread("ada", "garden");
    await say("hello");
    script.replyTool = shellCall("wake_in_thread", { thread: "garden", reason: "Water them." });
    await say("off you go");
    await command("thread_hold", { name: "garden", on_hold: true });
    script.sends = undefined; script.closing = "Done.";
    at(20);
    await runtime.autonomy.runDue();
    expect(script.wakes).toEqual([]);
    expect(runtime.autonomy.log("ada", 100).filter((event) => event.kind === "call_failed").map((event) => event.detail)).toEqual(['Wake skipped: "garden" is on hold']);
  }, handOff());
});

test("from a wake in home the character hands off into another thread, and is woken there next with its reason and the limit it asked for, held to the user's ceiling", async () => {
  await withCharacter(async ({ runtime, script, say, wakeNow, thread }) => {
    await runtime.registry.createThread("ada", "ring");
    await say("hello");
    script.beatTool = shellCall("wake_in_thread", { thread: " ring ", reason: " Tell part two. ", limit: "6h" });
    script.sends = undefined; script.closing = "Done.";
    at(10);
    await wakeNow();
    expect(lastToolResult(await thread("wakes"))).toEqual({
      text: 'Shore will wake you for "ring" for up to 2 hours, once this turn is over.', failed: false,
    });
    expect(script.wakes.map((request) => request.context?.thread)).toEqual(["main", "main"]);

    script.sends = "Part two: the gate opened."; script.closing = "Told part two.";
    at(11);
    await runtime.autonomy.runDue();
    expect(script.wakes.map((request) => request.context?.thread)).toEqual(["main", "main", "ring", "ring"]);
    expect(turnsOf(script.wakes[2])).toEqual([
      ["user", wakeShown("12:11 PM", ["Nothing has been said in this thread yet.", wroteLast("11 minutes ago", 'your home thread "main"')], ['[You asked for this wake from "main" at Friday 2026-10-30 · 12:10 PM: Tell part two.]'], "2 hours", "105 minutes")],
    ]);
    expect((await thread("ring")).at(-1)?.content).toBe("Part two: the gate opened.");
    expect(runtime.autonomy.log("ada", 100).filter((event) => event.kind === "tick_fired").at(-1)?.detail).toBe('Woken in "ring" by a hand-off from "main"');

    script.beatTool = shellCall("wake_in_thread", { thread: "ring", reason: "Tell part three." });
    script.sends = undefined; script.closing = "Done.";
    at(30);
    await wakeNow();
    expect(lastToolResult(await thread("wakes"))?.text).toBe('Shore will wake you for "ring" for up to 30 minutes, once this turn is over.');
    script.beatTool = shellCall("wake_in_thread", { thread: "main", reason: "And tell them." });
    at(31);
    await runtime.autonomy.runDue();
    expect(turnsOf(script.wakes.at(-2)).at(-1)?.[1]).toContain("This wake can run for up to 30 minutes. After 25 minutes,");
    expect(lastToolResult(await thread("wakes"))).toEqual({ text: "io: a wake can't be handed on from here", failed: true });
    expect(script.wakes).toHaveLength(8);
    at(32);
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(8);
  }, handOff());
});

test("a hand-off is refused for a thread the character doesn't have, the one it is in, or without a reason, and nothing is queued", async () => {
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
    expect(await refused({ thread: "nowhere", reason: "r" })).toBe('io: you have no thread "nowhere" to be woken in; the `threads` view in your chat logs lists the ones you have');
    expect(await refused({ thread: "main", reason: "r" })).toBe('io: you are in "main" now, so there is nothing to hand over. To be woken here later, give `--when`.');
    expect(await refused({ thread: "the ring", reason: "r" })).toContain("a thread is named by its id, as the `threads` view in your chat logs lists it");
    expect(await refused({ thread: "  ", reason: "r" })).toContain("a thread is named by its id, as the `threads` view in your chat logs lists it");
    expect(await refused({ thread: "ring", reason: "  " })).toContain("a reason is required: what the wake is for");
    expect(await refused({ thread: "ring", reason: "r", limit: "soon" })).toContain('--limit must be a length of time, like "45m" or "2h"');
    expect(await refused({ thread: "ring", reason: "r", limit: "59s" })).toContain("--limit can't be shorter than a minute");
    expect(await refused({ thread: "r", reason: "r" })).toBe('io: you have no thread "r" to be woken in; the `threads` view in your chat logs lists the ones you have');
    expect(await refused({ thread: "t".repeat(64), reason: "r" })).toBe(`io: you have no thread "${"t".repeat(64)}" to be woken in; the \`threads\` view in your chat logs lists the ones you have`);
    expect(await refused({ thread: "t".repeat(65), reason: "r" })).toBe("invalid args: a thread is named by its id, as the `threads` view in your chat logs lists it");
    script.sends = undefined; script.closing = "Done.";
    at(20);
    await runtime.autonomy.runDue();
    expect(script.wakes).toEqual([]);

    script.replyTool = shellCall("wake_in_thread", { thread: "ring", reason: "Tell the next part.", limit: "1m" });
    await say("off you go");
    expect(lastToolResult(await thread("main"))).toEqual({
      text: 'Shore will wake you for "ring" for up to 1 minute, once this turn is over.', failed: false,
    });
    await runtime.autonomy.runDue();
    expect(turnsOf(script.wakes[0])).toEqual([
      ["user", wakeShown("12:20 PM", ["Nothing has been said in this thread yet.", wroteLast("a minute ago", 'your home thread "main"')], ['[You asked for this wake from "main" at Friday 2026-10-30 · 12:20 PM: Tell the next part.]'], "1 minute", "50 seconds")],
    ]);
  }, handOff());
});

test("a second wake asked for in a thread is refused while the first is still waiting and says what is waiting, and with overwrite it takes the first one's place", async () => {
  await withCharacter(async ({ runtime, script, say, thread }) => {
    await runtime.registry.createThread("ada", "ring");
    await runtime.registry.createThread("ada", "garden");
    await say("hello");
    const ask = async (input: Record<string, unknown>): Promise<{ text: unknown; failed: boolean } | undefined> => {
      script.replyTool = shellCall("wake_in_thread", input);
      await say("go on");
      return lastToolResult(await thread("main"));
    };
    const granted = (where: string, length = "30 minutes"): string => `Shore will wake you for "${where}" for up to ${length}, once this turn is over.`;
    const waiting = 'asked for from "main" at Friday 2026-10-30 · 12:20 PM: Tell part two.';
    at(19);
    expect(runtime.autonomy.wakeFor("ada", { name: "show", reason: "show is due", at: T0 + 19 * MINUTE, thread: "ring", file: "show.md" })).toBe("queued");
    at(20);
    expect(await ask({ thread: "ring", reason: "Tell part two." })).toEqual({ text: granted("ring"), failed: false });
    expect(await ask({ thread: "garden", reason: "Water the beans.", overwrite: true })).toEqual({ text: granted("garden"), failed: false });

    at(21);
    expect(await ask({ thread: "ring", reason: "Tell part three." })).toEqual({
      text: `io: you already have a wake waiting in "ring", ${waiting}\nNothing was changed. To put this one in its place, run it again with \`--overwrite\`.`, failed: true,
    });
    expect(await ask({ thread: "ring", reason: "Tell part three.", overwrite: "yes" })).toMatchObject({ failed: true });
    at(22);
    expect(await ask({ thread: "ring", reason: "Tell part three.", limit: "1h", overwrite: true })).toEqual({
      text: `${granted("ring", "1 hour")}\nThis takes the place of the wake you had waiting there, ${waiting}`, failed: false,
    });

    script.sends = undefined; script.closing = "Done.";
    at(40);
    await runtime.autonomy.runDue();
    expect(script.wakes.map((request) => request.context?.thread)).toEqual(["ring", "ring", "garden", "garden"]);
    const ring = turnsOf(script.wakes[0]).at(-1)?.[1] ?? "";
    expect(ring).toStartWith("[wake]\n\nNothing has been said in this thread yet.\n\n");
    expect(setOffBy(ring)).toEqual([
      '[Your schedule "show" came due at Friday 2026-10-30 · 12:19 PM]',
      "[This is its file, `show.md`:]",
      '[You asked for this wake from "main" at Friday 2026-10-30 · 12:22 PM: Tell part three.]',
    ]);
    expect(ring).toContain("[This is its file, `show.md`:]\n\nshow is due\n\n");
    expect(ring).not.toContain("Tell part two.");
    expect(setOffBy(turnsOf(script.wakes[2]).at(-1)?.[1])).toEqual(['[You asked for this wake from "main" at Friday 2026-10-30 · 12:20 PM: Water the beans.]']);

    at(41);
    expect(await ask({ thread: "ring", reason: "And once more." })).toEqual({ text: granted("ring"), failed: false });
  }, handOff());
});

test("the character calls off a wake it asked for that hasn't started, from a reply, from a wake that was itself handed over, or with her wakes switched off, and nothing wakes it there then", async () => {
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
    expect(await reply({ thread: "main", reason: "See how the bread rose.", when: "in 3 hours" })).toMatchObject({ failed: false });
    at(1);
    expect(await reply({ thread: "main", call_off: true })).toEqual({
      text: 'Called off the wake you had waiting in "main", asked for from "main" at Friday 2026-10-30 · 12:00 PM to start at Friday 2026-10-30 · 3:00 PM: See how the bread rose.', failed: false,
    });
    expect(await reply({ thread: "main", call_off: true })).toEqual({ text: 'io: you have no wake waiting in "main" to call off: only a wake you asked for that hasn\'t started can be', failed: true });
    expect(calledOff()).toEqual(['Wake asked for in "main" called off from "main": See how the bread rose.']);

    at(2);
    expect(await reply({ thread: "garden", reason: "Water the beans.", when: "in 3 hours" })).toMatchObject({ failed: false });
    expect(await reply({ thread: "ring", reason: "Tell part two." })).toMatchObject({ failed: false });
    script.beatTool = shellCall("wake_in_thread", { thread: "garden", call_off: true });
    script.sends = undefined; script.closing = "Done.";
    at(20);
    await runtime.autonomy.runDue();
    expect(script.wakes.map((request) => request.context?.thread)).toEqual(["ring", "ring"]);
    expect(lastToolResult(await thread("wakes"))).toEqual({
      text: 'Called off the wake you had waiting in "garden", asked for from "main" at Friday 2026-10-30 · 12:02 PM to start at Friday 2026-10-30 · 3:02 PM: Water the beans.', failed: false,
    });
    expect(calledOff().at(-1)).toBe('Wake asked for in "garden" called off from "ring": Water the beans.');

    at(21);
    expect(await reply({ thread: "ring", reason: "Tell part three.", when: "in 3 hours" })).toMatchObject({ failed: false });
    runtime.registry.effectiveConfig("ada").app.wakes.enabled = false;
    await reload();
    expect(await reply({ thread: "ring", reason: "Tell part four." })).toEqual({ text: "io: peggy has your wakes switched off, so nothing would wake you", failed: true });
    expect(await reply({ thread: "ring", call_off: true })).toMatchObject({ text: 'Called off the wake you had waiting in "ring", asked for from "main" at Friday 2026-10-30 · 12:21 PM to start at Friday 2026-10-30 · 3:21 PM: Tell part three.', failed: false });
    runtime.registry.effectiveConfig("ada").app.wakes.enabled = true;
    await reload();
    expect(runtime.autonomy.askedWakes("ada")).toEqual([]);
    at(240);
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(2);
  }, handOff());
});

test("a wake the character asked for is no longer waiting once it starts: while it runs it can't be called off, and a new request for its thread is taken and wakes her there after it", async () => {
  await withCharacter(async ({ runtime, script, say, thread }) => {
    await runtime.registry.createThread("ada", "ring");
    await say("hello");
    const ask = async (input: Record<string, unknown>): Promise<{ text: unknown; failed: boolean } | undefined> => {
      script.replyTool = shellCall("wake_in_thread", input);
      await say("go on");
      return lastToolResult(await thread("main"));
    };
    const granted = 'Shore will wake you for "ring" for up to 30 minutes, once this turn is over.';
    at(1);
    expect(await ask({ thread: "ring", reason: "Tell part two." })).toEqual({ text: granted, failed: false });

    script.sends = undefined; script.closing = "Done.";
    const held = hold();
    script.beatHeld = held;
    at(11);
    const waking = runtime.autonomy.runDue();
    await held.started.promise;
    expect(runtime.autonomy.askedWakes("ada")).toEqual([]);

    at(12);
    expect(await ask({ thread: "ring", call_off: true })).toEqual({ text: 'io: you have no wake waiting in "ring" to call off: only a wake you asked for that hasn\'t started can be', failed: true });
    expect(await ask({ thread: "ring", reason: "Tell part three." })).toEqual({ text: granted, failed: false });
    held.release.resolve();
    await waking;
    expect(script.wakes.map((request) => request.context?.thread)).toEqual(["ring", "ring"]);
    expect(setOffBy(turnsOf(script.wakes[0]).at(-1)?.[1])).toEqual(['[You asked for this wake from "main" at Friday 2026-10-30 · 12:01 PM: Tell part two.]']);

    script.wakes.length = 0;
    at(13);
    await runtime.autonomy.runDue();
    expect(script.wakes.map((request) => request.context?.thread)).toEqual(["ring", "ring"]);
    expect(setOffBy(turnsOf(script.wakes[0]).at(-1)?.[1])).toEqual(['[You asked for this wake from "main" at Friday 2026-10-30 · 12:12 PM: Tell part three.]']);
  }, handOff());
});

test("a hand-off is refused when the character's wakes are switched off", async () => {
  await withCharacter(async ({ script, say, thread, runtime }) => {
    await runtime.registry.createThread("ada", "ring");
    await say("hello");
    script.replyTool = shellCall("wake_in_thread", { thread: "ring", reason: "r" });
    await say("go on");
    expect(lastToolResult(await thread("main"))).toEqual({ text: "io: peggy has your wakes switched off, so nothing would wake you", failed: true });
  }, (app) => {
    handOff()(app);
    app.wakes.enabled = false;
  });
});

test("the message a wake posted at the end of its thread can't be regenerated away, and the thread is left as it was", async () => {
  await withCharacter(async ({ runtime, script, say, regenerate, thread }) => {
    await say("hello");
    script.sends = "The lamp is lit."; script.closing = "Looked in.";
    runtime.autonomy.wakeFor("ada", { name: "lamp", reason: "Look in.", at: T0 + 60 * MINUTE, thread: "main", file: "lamp.md" });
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

test("a wake for the home thread isn't taken for the user writing there, and a reply after it elsewhere can be regenerated", async () => {
  await withCharacter(async ({ runtime, script, say, regenerate, thread }) => {
    await runtime.registry.createThread("ada", "garden");
    await say("hello");
    at(2);
    await say("the beans are up", "garden");
    script.sends = "The lamp is lit."; script.closing = "Looked in.";
    runtime.autonomy.wakeFor("ada", { name: "lamp", reason: "Look in.", at: T0 + 60 * MINUTE, thread: "main", file: "lamp.md" });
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
