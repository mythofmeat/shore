import { afterAll, afterEach, expect, setSystemTime, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { TurnAutonomyBridge } from "../src/autonomy/registration.ts";
import { triggerFiredNote } from "../src/autonomy/wake_shape.ts";
import type { SidecarRequest } from "../src/llm/types.ts";
import { hostZone, naiveInZone } from "../src/ledger/zoned.ts";
import { restoreTestEnv } from "./support/env.ts";
import { rejectionOf } from "./support/outcome.ts";
import { required } from "../src/util/required.ts";
import { Texts } from "../src/texts/texts.ts";
import { MINUTE, T0, at, handOff, hold, lastToolResult, setOffBy, textOf, turnsOf, wakeShown, withCharacter, wroteLast } from "./support/wakes.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

test("a reply asks to be woken in its own thread at a time, and the wake starts there then and not before, though Shore restarts in between", async () => {
  let root = "";
  await withCharacter(async ({ runtime, script, data, say, thread }) => {
    root = dirname(data);
    script.replyTool = { name: "wake_in_thread", input: { thread: "main", reason: "See how the bread rose.", when: "in 3 hours" } };
    await say("remind yourself to check the bread");
    expect(lastToolResult(await thread("main"))).toEqual({
      text: 'Shore will wake you in "main" for up to 30 minutes at Friday 2026-10-30 · 3:00 PM. If peggy has written there in the 10 minutes before, it waits until they have been quiet there that long. If you are dormant then, or peggy has switched your triggers off, it is dropped.',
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
    script.replyTool = { name: "wake_in_thread", input: { thread: "garden", reason: "Water them." } };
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
    script.beatTool = { name: "wake_in_thread", input: { thread: " ring ", reason: " Tell part two. ", limit: "6h" } };
    script.sends = undefined; script.closing = "Done.";
    at(10);
    await wakeNow();
    expect(lastToolResult(await thread("wakes"))).toEqual({
      text: 'Shore will wake you in "ring" for up to 2 hours, once this turn is over and peggy has been quiet there for 10 minutes.', failed: false,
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

    script.beatTool = { name: "wake_in_thread", input: { thread: "ring", reason: "Tell part three." } };
    script.sends = undefined; script.closing = "Done.";
    at(30);
    await wakeNow();
    expect(lastToolResult(await thread("wakes"))?.text).toBe('Shore will wake you in "ring" for up to 30 minutes, once this turn is over and peggy has been quiet there for 10 minutes.');
    script.beatTool = { name: "wake_in_thread", input: { thread: "main", reason: "And tell them." } };
    at(31);
    await runtime.autonomy.runDue();
    expect(turnsOf(script.wakes.at(-2)).at(-1)?.[1]).toContain("A wake here can run for up to 30 minutes. After 25 minutes,");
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
      script.replyTool = { name: "wake_in_thread", input };
      await say("go on");
      const result = lastToolResult(await thread("main"));
      expect(result?.failed).toBe(true);
      return result?.text;
    };
    expect(await refused({ thread: "nowhere", reason: "r" })).toBe('io: you have no thread "nowhere" to be woken in; `threads` lists the ones you have');
    expect(await refused({ thread: "main", reason: "r" })).toBe('io: you are in "main" now, so there is nothing to hand over. To be woken here later, give `when`.');
    expect(await refused({ thread: "the ring", reason: "r" })).toContain("thread must be a thread's id, as `threads` lists it");
    expect(await refused({ thread: "  ", reason: "r" })).toContain("thread must be a thread's id, as `threads` lists it");
    expect(await refused({ thread: "ring", reason: "  " })).toContain("reason must be a non-empty string");
    expect(await refused({ thread: "ring", reason: "r", limit: "soon" })).toContain('limit must be a length of time, like "45m" or "2h"');
    expect(await refused({ thread: "ring", reason: "r", limit: "59s" })).toContain("limit can't be shorter than a minute");
    expect(await refused({ thread: "r", reason: "r" })).toBe('io: you have no thread "r" to be woken in; `threads` lists the ones you have');
    expect(await refused({ thread: "t".repeat(64), reason: "r" })).toBe(`io: you have no thread "${"t".repeat(64)}" to be woken in; \`threads\` lists the ones you have`);
    expect(await refused({ thread: "t".repeat(65), reason: "r" })).toStartWith("The call to wake_in_thread was not run because argument `thread` must NOT have more than 64 characters.");
    expect(await refused({ thread: "ring", reason: "r", urgent: true })).toStartWith("The call to wake_in_thread was not run because argument `urgent` is not allowed.");
    script.sends = undefined; script.closing = "Done.";
    at(20);
    await runtime.autonomy.runDue();
    expect(script.wakes).toEqual([]);

    script.replyTool = { name: "wake_in_thread", input: { thread: "ring", reason: "Tell the next part.", limit: "1m" } };
    await say("off you go");
    expect(lastToolResult(await thread("main"))).toEqual({
      text: 'Shore will wake you in "ring" for up to 1 minute, once this turn is over and peggy has been quiet there for 10 minutes.', failed: false,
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
      script.replyTool = { name: "wake_in_thread", input };
      await say("go on");
      return lastToolResult(await thread("main"));
    };
    const granted = (where: string, length = "30 minutes"): string => `Shore will wake you in "${where}" for up to ${length}, once this turn is over and peggy has been quiet there for 10 minutes.`;
    const waiting = 'asked for from "main" at Friday 2026-10-30 · 12:20 PM: Tell part two.';
    at(19);
    expect(runtime.autonomy.wakeFor("ada", { name: "show", reason: "show is due", at: T0 + 19 * MINUTE, thread: "ring" })).toBe("queued");
    at(20);
    expect(await ask({ thread: "ring", reason: "Tell part two." })).toEqual({ text: granted("ring"), failed: false });
    expect(await ask({ thread: "garden", reason: "Water the beans.", overwrite: true })).toEqual({ text: granted("garden"), failed: false });

    at(21);
    expect(await ask({ thread: "ring", reason: "Tell part three." })).toEqual({
      text: `io: you already have a wake waiting in "ring", ${waiting}\nNothing was changed. To put this one in its place, call again with \`overwrite\` set to true.`, failed: true,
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
      '[Your trigger "show" fired at Friday 2026-10-30 · 12:19 PM: show is due]',
      '[You asked for this wake from "main" at Friday 2026-10-30 · 12:22 PM: Tell part three.]',
    ]);
    expect(ring).not.toContain("Tell part two.");
    expect(setOffBy(turnsOf(script.wakes[2]).at(-1)?.[1])).toEqual(['[You asked for this wake from "main" at Friday 2026-10-30 · 12:20 PM: Water the beans.]']);

    at(41);
    expect(await ask({ thread: "ring", reason: "And once more." })).toEqual({ text: granted("ring"), failed: false });
  }, handOff());
});

test("the character calls off a wake it asked for that hasn't started, from a reply, from a wake that was itself handed over, or with its triggers switched off, and nothing wakes it there then", async () => {
  await withCharacter(async ({ runtime, script, say, thread, reload }) => {
    await runtime.registry.createThread("ada", "ring");
    await runtime.registry.createThread("ada", "garden");
    await say("hello");
    const reply = async (input: Record<string, unknown>): Promise<{ text: unknown; failed: boolean } | undefined> => {
      script.replyTool = { name: "wake_in_thread", input };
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
    script.beatTool = { name: "wake_in_thread", input: { thread: "garden", call_off: true } };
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
    runtime.registry.effectiveConfig("ada").app.triggers.enabled = false;
    await reload();
    expect(await reply({ thread: "ring", reason: "Tell part four." })).toEqual({ text: "io: peggy has your triggers switched off, so nothing would wake you", failed: true });
    expect(await reply({ thread: "ring", call_off: true })).toMatchObject({ text: 'Called off the wake you had waiting in "ring", asked for from "main" at Friday 2026-10-30 · 12:21 PM to start at Friday 2026-10-30 · 3:21 PM: Tell part three.', failed: false });
    runtime.registry.effectiveConfig("ada").app.triggers.enabled = true;
    await reload();
    expect(runtime.autonomy.askedWakes("ada")).toEqual([]);
    at(240);
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(2);
  }, handOff());
});

test("a wake the character asked for and the user interrupted is not a request still waiting: it can't be called off, a new request for its thread is taken, overwriting leaves the interrupted wake be, and it picks up with both", async () => {
  await withCharacter(async ({ runtime, script, say, thread }) => {
    await runtime.registry.createThread("ada", "ring");
    await say("hello");
    const ask = async (input: Record<string, unknown>): Promise<{ text: unknown; failed: boolean } | undefined> => {
      script.replyTool = { name: "wake_in_thread", input };
      await say("go on");
      return lastToolResult(await thread("main"));
    };
    const granted = 'Shore will wake you in "ring" for up to 30 minutes, once this turn is over and peggy has been quiet there for 10 minutes.';
    at(1);
    expect(await ask({ thread: "ring", reason: "Tell part two." })).toEqual({ text: granted, failed: false });

    script.again = 3;
    const held = hold();
    script.beatHeld = held;
    at(11);
    const waking = runtime.autonomy.runDue();
    await held.started.promise;
    at(12);
    const asking = say("wait, what is the fox called?", "ring");
    held.release.resolve();
    await waking;
    await asking;
    script.again = 0;
    expect((await thread("ring")).some((message) => message.content.includes("Shore stopped it here for you to answer them"))).toBe(true);

    at(13);
    expect(await ask({ thread: "ring", call_off: true })).toEqual({ text: 'io: you have no wake waiting in "ring" to call off: only a wake you asked for that hasn\'t started can be', failed: true });
    expect(await ask({ thread: "ring", reason: "And the fox's name." })).toEqual({ text: granted, failed: false });
    at(14);
    const later = 'asked for from "main" at Friday 2026-10-30 · 12:13 PM: And the fox\'s name.';
    expect(await ask({ thread: "ring", reason: "Tell part three." })).toEqual({
      text: `io: you already have a wake waiting in "ring", ${later}\nNothing was changed. To put this one in its place, call again with \`overwrite\` set to true.`, failed: true,
    });
    expect(await ask({ thread: "ring", reason: "Tell part three.", overwrite: true })).toEqual({
      text: `${granted}\nThis takes the place of the wake you had waiting there, ${later}`, failed: false,
    });

    script.wakes.length = 0;
    script.sends = undefined; script.closing = "Done.";
    at(30);
    await runtime.autonomy.runDue();
    expect(script.wakes.map((request) => request.context?.thread)).toEqual(["ring", "ring"]);
    const pickUp = turnsOf(script.wakes[0]).at(-1)?.[1] ?? "";
    expect(pickUp).toContain("\n\n[Your last wake here was stopped for User's message at Friday 2026-10-30 · 12:12 PM, after 1 round, before it had finished. Nothing from it was sent to User. Whatever it had already changed with its tools is still in place.]\n\n");
    expect(setOffBy(pickUp)).toEqual([
      '[You asked for this wake from "main" at Friday 2026-10-30 · 12:01 PM: Tell part two.]',
      '[You asked for this wake from "main" at Friday 2026-10-30 · 12:14 PM: Tell part three.]',
    ]);
  }, handOff());
});

test("a one-off whose wake the user stopped in its thread isn't picked up once the reply to them gives it a new time, and wakes the character there at that time instead", async () => {
  await withCharacter(async ({ runtime, script, workspace, say }) => {
    const local = (minutes: number): string => new Date(naiveInZone(T0 + minutes * MINUTE, hostZone())).toISOString().slice(0, 16).replace("T", " ");
    const parcel = (minutes: number): string => `[parcel]\non = "${local(minutes)}"\nthread = "ring"\nreason = "See whether the parcel came."\n`;
    await runtime.registry.createThread("ada", "ring");
    await writeFile(join(workspace, "TRIGGERS.toml"), parcel(5));
    await say("hello");
    script.sends = undefined; script.closing = "Done.";
    at(1);
    await runtime.triggers.tick();
    at(5);
    await runtime.triggers.tick();

    script.again = 3;
    const held = hold();
    script.beatHeld = held;
    const waking = runtime.autonomy.runDue();
    await held.started.promise;
    at(6);
    script.replyTool = { name: "edit", input: { file_path: "TRIGGERS.toml", old_string: local(5), new_string: local(8 * 60) } };
    const asking = say("do that tonight instead, it saves usage", "ring");
    held.release.resolve();
    await waking;
    await asking;
    script.again = 0;
    expect(await readFile(join(workspace, "TRIGGERS.toml"), "utf8")).toBe(parcel(8 * 60));
    expect(textOf(script.replies.at(-1) as SidecarRequest)).toContain("Shore wakes you here again to pick it up, unless by then every trigger that set it off has been taken out of `TRIGGERS.toml` or given a new time.]");
    const stopped = script.wakes.length;
    expect(script.wakes.map((request) => request.context?.thread)).toEqual(Array.from({ length: stopped }, () => "ring"));

    for (const minutes of [16, 60, 8 * 60 - 1]) {
      at(minutes);
      await runtime.triggers.tick();
      await runtime.autonomy.runDue();
    }
    expect(script.wakes).toHaveLength(stopped);
    expect(runtime.autonomy.log("ada", 20).map((event) => event.detail)).toContain(
      'Wake in "ring" not picked up again for trigger "parcel": it was taken out of TRIGGERS.toml or given a new time after the user stopped it',
    );

    at(8 * 60);
    await runtime.triggers.tick();
    await runtime.autonomy.runDue();
    expect(script.wakes.slice(stopped).map((request) => request.context?.thread)).toEqual(["ring", "ring"]);
    const opened = turnsOf(script.wakes[stopped]).at(-1)?.[1] ?? "";
    expect(setOffBy(opened)).toEqual([required(triggerFiredNote(new Texts(), { name: "parcel", reason: "See whether the parcel came.", at: T0 + 8 * 60 * MINUTE }, hostZone()))]);
    expect(opened).toContain("[Your last wake here was stopped for User's message at Friday 2026-10-30 · 12:06 PM");
  }, (app) => { app.tools.enabled.push("edit"); });
});

test("a hand-off is refused when the character's triggers are switched off", async () => {
  await withCharacter(async ({ script, say, thread, runtime }) => {
    await runtime.registry.createThread("ada", "ring");
    await say("hello");
    script.replyTool = { name: "wake_in_thread", input: { thread: "ring", reason: "r" } };
    await say("go on");
    expect(lastToolResult(await thread("main"))).toEqual({ text: "io: peggy has your triggers switched off, so nothing would wake you", failed: true });
  }, (app) => {
    handOff()(app);
    app.triggers.enabled = false;
  });
});

test("a wake's turn can't be regenerated, and a wake in the home thread isn't taken for the user writing there", async () => {
  await withCharacter(async ({ runtime, script, say, regenerate, thread }) => {
    await runtime.registry.createThread("ada", "garden");
    await say("hello");
    at(2);
    await say("the beans are up", "garden");
    script.sends = "The lamp is lit."; script.closing = "Looked in.";
    runtime.autonomy.wakeFor("ada", { name: "lamp", reason: "Look in.", at: T0 + 60 * MINUTE, thread: "main" });
    at(60);
    await runtime.autonomy.runDue();
    const home = await thread("main");
    expect(home.at(-1)?.content).toBe("The lamp is lit.");
    const refusal = await rejectionOf(regenerate("main"));
    expect([(refusal as Error).name, (refusal as Error).message, (refusal as { code?: string }).code]).toEqual([
      "WakeTurnError", "The last turn here is a wake of ada's own, not a reply to you, so there is nothing to regenerate. Write to ada instead.", "invalid_request",
    ]);
    expect(await thread("main")).toEqual(home);

    at(200);
    await say("and the peas", "garden");
    expect((await thread("garden")).at(-2)?.last_elsewhere).toEqual({ thread: "main", at: new Date(T0).toISOString() });
    await regenerate("garden");
    expect((await thread("garden")).at(-1)?.content).toBe("reply to: and the peas");
  });
});
