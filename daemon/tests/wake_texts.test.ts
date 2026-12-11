import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { selfCommand } from "./support/self.ts";
import { SELF } from "../src/cli/self.ts";
import { join } from "node:path";

import { appendWrapUpNudge, setOffLine, spanPhrase, triggerFiredNote, type WireMessageLike } from "../src/autonomy/wake_shape.ts";
import { firedBy } from "../src/autonomy/runner.ts";
import { wakeStoppedNote, wakeWrapUpText, wrapUpMsFor } from "../src/autonomy/wake.ts";
import { dispatchTool, type ToolContext } from "../src/tools/dispatch.ts";
import { handleWakeInThread, wakeInThreadRequest } from "../src/tools/wake_in_thread.ts";
import { renderToolDefs } from "../src/tools/registry.ts";
import { Texts } from "../src/texts/texts.ts";
import { createThread } from "../src/engine/threads.ts";
import { testTmp } from "./support/tmp.ts";

const MINUTE = 60_000;
const T0 = Date.UTC(2026, 9, 30, 12);

function ask(input: Record<string, unknown>): ReturnType<typeof wakeInThreadRequest> {
  return wakeInThreadRequest(new Texts(), input, T0, "UTC");
}

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return String(error);
  }
  return "";
}

test("a wake is warned a sixth of its limit before the end, and never more than a quarter of an hour before", () => {
  expect([30, 60, 89, 90, 91, 120, 1].map((minutes) => wrapUpMsFor(minutes * MINUTE) / 1000)).toEqual([300, 600, 890, 900, 900, 900, 10]);
  expect(wrapUpMsFor(100_001)).toBe(16_666);
});

test("a length of time is spelled in the largest unit that fits it evenly, down to seconds under a minute", () => {
  expect([0, 1, 59, 60, 61, 119, 120, 1500, 3599, 3600, 6300, 7200].map((secs) => spanPhrase(new Texts(), secs * 1000))).toEqual([
    "0 seconds", "1 second", "59 seconds", "1 minute", "1 minute", "1 minute", "2 minutes", "25 minutes", "59 minutes", "1 hour", "105 minutes", "2 hours",
  ]);
  expect(spanPhrase(new Texts(), 59_999)).toBe("59 seconds");
});

test("a wake's limits and the time it has left are worded as exact_length and time_left say, and a minute left is about a minute", () => {
  expect(wakeWrapUpText(new Texts(), MINUTE, 2, "eve")).toStartWith("[System nudge: this wake stops in about a minute or after 2 more rounds, ");
  const theirs = Texts.from({
    exact_length: "{{#if seconds}}{{seconds}} s{{/if}}{{#if minutes}}{{minutes}} min{{/if}}{{#if hours}}{{hours}} h{{/if}}",
    time_left: "{{#if minutes}}~{{minutes}} min{{else}}under a min{{/if}}",
  });
  expect(wakeWrapUpText(theirs, 4 * MINUTE, 3, "eve")).toStartWith("[System nudge: this wake stops in ~4 min or after 3 more rounds, ");
  expect(wakeWrapUpText(theirs, 30_000, 1, "eve")).toStartWith("[System nudge: this wake stops in under a min or after this round, ");
  expect(wakeStoppedNote(theirs, { why: "time" }, 2 * 60 * MINUTE)).toBe("[This wake reached its limit of 2 h, and Shore stopped it here.]");
  expect([30_000, 25 * MINUTE].map((ms) => spanPhrase(theirs, ms))).toEqual(["30 s", "25 min"]);
});

test("a wake's wrap-up nudge says how long is left, how many rounds, and that the next wake starts fresh", () => {
  expect(wakeWrapUpText(new Texts(), 4 * MINUTE, 3, "eve")).toBe(
    "[System nudge: this wake stops in about 4 minutes or after 3 more rounds, counting this one, whichever comes first. " +
    "Wrap up now. Your next wake starts fresh, so whatever it will need has to be in a file before this one stops, " +
    "and nothing reaches eve unless you send it.]",
  );
  expect(wakeWrapUpText(new Texts(), 30_000, 1, "eve")).toStartWith("[System nudge: this wake stops in less than a minute or after this round, whichever comes first. ");
});

test("a wake that is stopped, or fails, is told why in its thread", () => {
  expect(wakeStoppedNote(new Texts(), { why: "time" }, 90 * MINUTE)).toBe("[This wake reached its limit of 90 minutes, and Shore stopped it here.]");
  expect(wakeStoppedNote(new Texts(), { why: "rounds" }, 90 * MINUTE)).toBe("[This wake used up its rounds of tool use, and Shore stopped it here.]");
  expect(wakeStoppedNote(new Texts(), { why: "failed", error: "usage limit reached" }, 90 * MINUTE)).toBe('[This wake failed here, before it had finished, with this error: "usage limit reached".]');
});

test("a wake says what set it off: its schedules, the turn that handed it over, a seal, or a start by hand", () => {
  const show = { name: "show", reason: "The show.", at: T0, thread: "ring", file: "stories/show.md" };
  const lamp = { name: "lamp", reason: "Trim it.", at: T0, thread: "ring", file: "lamp.md" };
  const handed = { name: "", reason: "Carry on.", at: T0 + MINUTE, thread: "ring", from: "own-time" };
  const byHand = { name: "", reason: "", at: T0, byHand: true };
  const seal = { name: "", reason: "It is open.", at: T0, thread: "gift", seal: true };
  const asked = { name: "", reason: "As asked.", at: T0, thread: "ring", from: "main" };
  expect(firedBy([show])).toBe('trigger "show"');
  expect(firedBy([show, lamp])).toBe('trigger "show", "lamp"');
  expect(firedBy([handed])).toBe('a hand-off from "own-time"');
  expect(firedBy([handed, show, asked])).toBe('trigger "show" and a hand-off from "own-time", "main"');
  expect(firedBy([byHand])).toBe("a start by hand");
  expect(firedBy([seal])).toBe("its seal coming off");
  expect(firedBy([lamp, byHand, seal, asked])).toBe('trigger "lamp" and a start by hand and a hand-off from "main" and its seal coming off');
  expect(triggerFiredNote(new Texts(), show, "UTC")).toBe('[Your schedule "show" came due at Friday 2026-10-30 · 12:00 PM]\n\n[This is its file, `stories/show.md`:]\n\nThe show.');
  expect(triggerFiredNote(new Texts(), { ...show, printed: "high tide" }, "UTC")).toBe('[Your schedule "show" came due at Friday 2026-10-30 · 12:00 PM, and its check printed: high tide]\n\n[This is its file, `stories/show.md`:]\n\nThe show.');
  expect(triggerFiredNote(new Texts(), { ...show, reason: "", printed: "high tide" }, "UTC")).toBe('[Your schedule "show" came due at Friday 2026-10-30 · 12:00 PM, and its check printed: high tide]');
  expect(triggerFiredNote(new Texts(), handed, "UTC")).toBe('[You asked for this wake from "own-time" at Friday 2026-10-30 · 12:01 PM: Carry on.]');
  expect(triggerFiredNote(new Texts(), byHand, "UTC")).toBe("[This wake was started by hand at Friday 2026-10-30 · 12:00 PM, from Shore's command line or its settings.]");
  expect(triggerFiredNote(new Texts(), seal, "UTC")).toBe("[The seal on this thread came off at Friday 2026-10-30 · 12:00 PM. It is open.]");
  expect(setOffLine(new Texts(), { ...show, printed: "high tide" }, "UTC")).toBe('[Your schedule "show" came due at Friday 2026-10-30 · 12:00 PM, and its check printed: high tide]');
  expect(setOffLine(new Texts(), show, "UTC")).toBe('[Your schedule "show" came due at Friday 2026-10-30 · 12:00 PM]');
  expect(setOffLine(new Texts(), handed, "UTC")).toBe('[You asked for this wake from "own-time" at Friday 2026-10-30 · 12:01 PM: Carry on.]');
});

test("a hand-off needs a thread's id and a reason, and takes a limit of a minute or more", () => {
  expect(ask({ thread: " ring ", reason: " Carry on. " })).toEqual({ thread: "ring", reason: "Carry on.", limitMs: undefined, overwrite: false, startsAt: undefined });
  expect(ask({ thread: "ring", reason: "r", limit: null })).toEqual({ thread: "ring", reason: "r", limitMs: undefined, overwrite: false, startsAt: undefined });
  expect(ask({ thread: "ring", reason: "r", limit: "1m" })).toEqual({ thread: "ring", reason: "r", limitMs: MINUTE, overwrite: false, startsAt: undefined });
  expect(ask({ thread: "ring", reason: "r", limit: "2h", overwrite: true })).toEqual({ thread: "ring", reason: "r", limitMs: 120 * MINUTE, overwrite: true, startsAt: undefined });
  expect(ask({ thread: "ring", reason: "r", overwrite: true }).overwrite).toBe(true);
  expect(ask({ thread: "ring", reason: "r", overwrite: "yes" }).overwrite).toBe(false);
  const thread = "invalid args: a thread is named by its id, as the `threads` view in your chat logs lists it";
  expect(refusal(() => ask({ reason: "r" }))).toContain(thread);
  expect(refusal(() => ask({ thread: 5, reason: "r" }))).toContain(thread);
  expect(refusal(() => ask({ thread: "the ring", reason: "r" }))).toContain(thread);
  const reason = "a reason is required: what the wake is for";
  expect(refusal(() => ask({ thread: "ring" }))).toContain(reason);
  expect(refusal(() => ask({ thread: "ring", reason: 5 }))).toContain(reason);
  expect(refusal(() => ask({ thread: "ring", reason: " " }))).toContain(reason);
  expect(refusal(() => ask({ thread: "ring", reason: "r", limit: "soon" }))).toContain('--limit must be a length of time, like "45m" or "2h"');
  expect(refusal(() => ask({ thread: "ring", reason: "r", limit: "59s" }))).toContain("--limit can't be shorter than a minute");
});

test("a hand-off answers with where and for how long, and refuses the thread it is called from before anything is queued", () => {
  const asked: unknown[] = [];
  const queue = (limitMs: number | undefined) => (request: unknown) => {
    asked.push(request);
    return { kind: "queued" as const, limitMs };
  };
  expect(handleWakeInThread(new Texts(), { thread: "ring", reason: "r", limit: "45m" }, "main", { handOff: queue(45 * MINUTE) }, "eve")).toBe(
    'Shore will wake you for "ring" for up to 45 minutes, once this turn is over.',
  );
  expect(handleWakeInThread(new Texts(), { thread: "ring", reason: "r" }, undefined, { handOff: queue(undefined) }, "eve")).toBe(
    'Shore will wake you for "ring" for up to 30 minutes, once this turn is over.',
  );
  expect(asked).toEqual([{ thread: "ring", reason: "r", limitMs: 45 * MINUTE, overwrite: false, startsAt: undefined }, { thread: "ring", reason: "r", limitMs: undefined, overwrite: false, startsAt: undefined }]);
  expect(refusal(() => handleWakeInThread(new Texts(), { thread: "ring", reason: "r" }, "ring", { handOff: queue(undefined) }, "eve"))).toContain('you are in "ring" now, so there is nothing to hand over');
  expect(refusal(() => handleWakeInThread(new Texts(), { thread: "ring" }, "main", {}, "eve"))).toContain("a wake can't be handed on from here");
  expect(refusal(() => handleWakeInThread(new Texts(), { thread: "ring", reason: "r" }, "main", { handOff: () => ({ kind: "off" }) }, "eve"))).toBe("ToolIoError: io: eve has your wakes switched off, so nothing would wake you");
  expect(asked).toHaveLength(2);
});

test("a hand-off's `when` is a local date with a 24-hour or 12-hour time, or a length of time from now, in minutes, hours or days", () => {
  const HOUR = 60 * MINUTE;
  const startsAt = (when: unknown, timeZone = "UTC"): number | undefined => wakeInThreadRequest(new Texts(), { thread: "ring", reason: "r", when }, T0, timeZone).startsAt;
  expect([
    "2026-10-30 13:00", "2026-10-30T13:00", " 2026-10-30 13:00 ", "2026-10-31 7:00", "2026-10-30 1:00PM", "2026-10-30 1:00 pm", "2026-10-30 1:05 p.m.",
    "2026-10-30 12:30PM", "2026-10-31 12:00AM", "2026-10-31 12:15 am", "2026-10-31 9:00AM", "2026-10-31 11:59PM",
  ].map((when) => ((startsAt(when) ?? 0) - T0) / MINUTE)).toEqual([60, 60, 60, 19 * 60, 60, 60, 65, 30, 12 * 60, 12 * 60 + 15, 21 * 60, 36 * 60 - 1]);
  expect(["in 5 hours", "5h", "in 1 hour", "In 3 Hrs", "2 hr", "90m", "in 90 minutes", "45 mins", "1 min", "in 1.5 hours", "in 2 days", "1d", "in 1 day"].map((when) => ((startsAt(when) ?? 0) - T0) / MINUTE)).toEqual([
    300, 300, 60, 180, 120, 90, 90, 45, 1, 90, 2880, 1440, 1440,
  ]);
  expect(startsAt("2026-10-31 09:00", "Australia/Sydney")).toBe(T0 + 10 * HOUR);
  expect(startsAt("in 2 hours", "Australia/Sydney")).toBe(T0 + 2 * HOUR);
  expect(startsAt(undefined)).toBeUndefined();
  expect(startsAt(null)).toBeUndefined();

  const unreadable = 'invalid args: --when must be a local date and time, like "2026-11-19 13:00" or "2026-11-19 1:00PM", or a length of time from now, like "in 5 hours" or "90m"';
  for (const when of ["soon", "tomorrow", "", 5, true, "in 5 weeks", "30s", "in 999999999 days", "in 99999999999999999999 days", "in five hours", "2026-10-30 0:30AM", "2026-10-30 13:00PM", "2026-10-30 24:00", "2026-02-30 10:00", "2026-10-30 9:5", "2026-10-30", "13:00"]) {
    expect(refusal(() => startsAt(when))).toBe(`InvalidArgs: ${unreadable}`);
  }
  expect(refusal(() => startsAt("2026-10-30 12:00"))).toBe("InvalidArgs: invalid args: --when must be a time still to come, and Friday 2026-10-30 · 12:00 PM is not: it is Friday 2026-10-30 · 12:00 PM now");
  expect(refusal(() => startsAt("2026-10-30 11:59AM"))).toBe("InvalidArgs: invalid args: --when must be a time still to come, and Friday 2026-10-30 · 11:59 AM is not: it is Friday 2026-10-30 · 12:00 PM now");
  expect(refusal(() => startsAt("in 0 minutes"))).toBe("InvalidArgs: invalid args: --when must be a time still to come, and Friday 2026-10-30 · 12:00 PM is not: it is Friday 2026-10-30 · 12:00 PM now");
  expect(refusal(() => startsAt("2026-10-31 09:00", "Australia/Sydney"))).toBe("");
});

test("a hand-off with `when` may be for the thread it is called from, and says when it starts and that it is dropped if the character is dormant or its wakes are off then", () => {
  const asked: unknown[] = [];
  const queue = (request: unknown) => {
    asked.push(request);
    return { kind: "queued" as const, limitMs: 45 * MINUTE };
  };
  expect(handleWakeInThread(new Texts(), { thread: "ring", reason: "Look again.", when: "in 5 hours", limit: "45m" }, "ring", { handOff: queue }, "eve", "UTC", T0)).toBe(
    'Shore will wake you for "ring" for up to 45 minutes at Friday 2026-10-30 · 5:00 PM. If you are dormant then, or eve has switched your wakes off, it is dropped.',
  );
  expect(handleWakeInThread(new Texts(), { thread: "ring", reason: "Look again.", when: "2026-10-31 9:00AM" }, "main", { handOff: queue }, "eve", "UTC", T0)).toStartWith(
    'Shore will wake you for "ring" for up to 45 minutes at Saturday 2026-10-31 · 9:00 AM. If you are dormant then, or eve',
  );
  expect(asked).toEqual([
    { thread: "ring", reason: "Look again.", limitMs: 45 * MINUTE, overwrite: false, startsAt: T0 + 300 * MINUTE },
    { thread: "ring", reason: "Look again.", limitMs: undefined, overwrite: false, startsAt: T0 + 21 * 60 * MINUTE },
  ]);
  expect(refusal(() => handleWakeInThread(new Texts(), { thread: "ring", reason: "r" }, "ring", { handOff: queue }, "eve", "UTC", T0))).toBe(
    'ToolIoError: io: you are in "ring" now, so there is nothing to hand over. To be woken here later, give `--when`.',
  );
  expect(refusal(() => handleWakeInThread(new Texts(), { thread: "ring", reason: "r", when: "in 0 hours" }, "ring", { handOff: queue }, "eve", "UTC", T0))).toContain("--when must be a time still to come");
  expect(asked).toHaveLength(2);

  const waiting = { from: "main", reason: "Tell part two.", at: T0 + 20 * MINUTE, startsAt: T0 + 6 * 60 * MINUTE };
  expect(refusal(() => handleWakeInThread(new Texts(), { thread: "ring", reason: "Tell part three." }, "main", { handOff: () => ({ kind: "waiting", waiting }) }, "eve", "UTC", T0))).toBe(
    'ToolIoError: io: you already have a wake waiting in "ring", asked for from "main" at Friday 2026-10-30 · 12:20 PM to start at Friday 2026-10-30 · 6:00 PM: Tell part two.\n' +
    "Nothing was changed. To put this one in its place, run it again with `--overwrite`.",
  );
  expect(handleWakeInThread(new Texts(), { thread: "ring", reason: "Tell part three.", overwrite: true }, "main", { handOff: () => ({ kind: "queued", limitMs: undefined, replaced: waiting }) }, "eve", "UTC", T0)).toBe(
    'Shore will wake you for "ring" for up to 30 minutes, once this turn is over.\n' +
    'This takes the place of the wake you had waiting there, asked for from "main" at Friday 2026-10-30 · 12:20 PM to start at Friday 2026-10-30 · 6:00 PM: Tell part two.',
  );
});

test("the character is told that --call-off takes back a wake it asked for that hasn't started, and that it needs no reason", () => {
  const wake = SELF.commands?.find((command) => command.name === "wake");
  expect(wake?.args?.find((arg) => arg.name === "REASON")?.optional).toBe(true);
  expect(wake?.options?.find((option) => option.long === "call-off")).toMatchObject({ help: "Call off the wake waiting in that thread instead", conflicts: ["when", "limit", "overwrite"] });
  const bash = renderToolDefs(new Texts(), { enabled: ["bash"] }, "Ada", "eve")[0]?.description ?? "";
  expect(bash).toContain("`--overwrite` replaces one already waiting there, and `--call-off` takes back one waiting there.");
});
test("a call-off says what it took back, needs nothing but the thread, and is refused where nothing is waiting, with `when` or `overwrite`, or where no wake can be called off", () => {
  const waiting = { from: "main", reason: "Tell part two.", at: T0 + 20 * MINUTE, startsAt: T0 + 6 * 60 * MINUTE };
  const taken: string[] = [];
  const callOff = (thread: string) => {
    taken.push(thread);
    return thread === "ring" ? waiting : undefined;
  };
  const handOff = () => ({ kind: "queued" as const, limitMs: undefined });
  expect(handleWakeInThread(new Texts(), { thread: " ring ", call_off: true }, "ring", { callOff }, "eve", "UTC", T0)).toBe(
    'Called off the wake you had waiting in "ring", asked for from "main" at Friday 2026-10-30 · 12:20 PM to start at Friday 2026-10-30 · 6:00 PM: Tell part two.',
  );
  expect(handleWakeInThread(new Texts(), { thread: "ring", call_off: true, reason: "Plans changed.", limit: "1h", when: null, overwrite: false }, "main", { callOff }, "eve", "UTC", T0)).toStartWith(
    'Called off the wake you had waiting in "ring", ',
  );
  expect(handleWakeInThread(new Texts(), { thread: "ring", reason: "r", call_off: false }, "main", { handOff, callOff }, "eve", "UTC", T0)).toStartWith('Shore will wake you for "ring"');
  expect(refusal(() => handleWakeInThread(new Texts(), { thread: "garden", call_off: true }, "main", { callOff }, "eve", "UTC", T0))).toBe(
    "ToolIoError: io: you have no wake waiting in \"garden\" to call off: only a wake you asked for that hasn't started can be",
  );
  const alone = "InvalidArgs: invalid args: `--call-off` takes back the wake waiting in that thread and asks for none, so it can't be given with `--when` or `--overwrite`. To be woken there at another time instead, leave out `--call-off` and give `--overwrite`.";
  expect(refusal(() => handleWakeInThread(new Texts(), { thread: "ring", call_off: true, when: "in 1 hour" }, "main", { callOff }, "eve", "UTC", T0))).toBe(alone);
  expect(refusal(() => handleWakeInThread(new Texts(), { thread: "ring", call_off: true, overwrite: true }, "main", { callOff }, "eve", "UTC", T0))).toBe(alone);
  expect(refusal(() => handleWakeInThread(new Texts(), { thread: "the ring", call_off: true }, "main", { callOff }, "eve", "UTC", T0))).toBe("InvalidArgs: invalid args: a thread is named by its id, as the `threads` view in your chat logs lists it");
  expect(refusal(() => handleWakeInThread(new Texts(), { thread: "ring", call_off: true }, "main", { handOff }, "eve", "UTC", T0))).toBe("ToolIoError: io: a wake can't be called off from here");
  expect(taken).toEqual(["ring", "ring", "garden"]);
});

test("a hand-off into a thread where one is already waiting is refused with what is waiting, and one that takes its place says what it replaced", () => {
  const waiting = { from: "main", reason: "Tell part two.", at: T0 + 20 * MINUTE };
  expect(refusal(() => handleWakeInThread(new Texts(), { thread: "ring", reason: "Tell part three." }, "main", { handOff: () => ({ kind: "waiting", waiting }) }, "eve", "UTC"))).toBe(
    'ToolIoError: io: you already have a wake waiting in "ring", asked for from "main" at Friday 2026-10-30 · 12:20 PM: Tell part two.\n' +
    "Nothing was changed. To put this one in its place, run it again with `--overwrite`.",
  );
  expect(handleWakeInThread(new Texts(), { thread: "ring", reason: "Tell part three.", overwrite: true }, "main", { handOff: () => ({ kind: "queued", limitMs: undefined, replaced: waiting }) }, "eve", "UTC")).toBe(
    'Shore will wake you for "ring" for up to 30 minutes, once this turn is over.\n' +
    'This takes the place of the wake you had waiting there, asked for from "main" at Friday 2026-10-30 · 12:20 PM: Tell part two.',
  );
  expect(handleWakeInThread(new Texts(), { thread: "ring", reason: "r", overwrite: true }, "main", { handOff: () => ({ kind: "queued", limitMs: undefined, replaced: undefined }) }, "eve", "UTC")).toBe(
    'Shore will wake you for "ring" for up to 30 minutes, once this turn is over.',
  );
});

test("a dry run doesn't hand a wake over, start a thread or call an outside tool, and still lets the character read", async () => {
  const asked: unknown[] = [];
  const data = await mkdtemp(testTmp("shore-wake-texts-"));
  await createThread(data, "ada", "ring", "2026-11-01T00:00:00Z");
  const ctx: ToolContext = {
    texts: new Texts(), userName: "eve",
    workspaceDir: "/nowhere", characterName: "ada", characterDataDir: "/nowhere", conversationDir: "/nowhere",
    historyDbPath: join(data, "shore.db"), configDir: "/nowhere", dryRun: true, thread: "main",
    wakeInThread: (request) => {
      asked.push(request);
      return { kind: "queued", limitMs: undefined };
    },
    mcpCall: async (name) => {
      asked.push(name);
      return "called";
    },
    triggers: async () => ({ enabled: false, problems: [], triggers: [], asked: [] }),
  };
  const blocked = async (work: () => Promise<unknown>): Promise<string> => {
    try {
      await work();
    } catch (error) {
      return String(error);
    }
    return "";
  };
  expect(await blocked(() => selfCommand("wake", { thread: "ring", reason: "r" }, ctx))).toContain("shore self wake blocked: dry-run tools cannot change files or external state");
  expect(await blocked(() => selfCommand("thread", { action: "start", name: "ring", label: "Ring" }, ctx))).toContain("shore self thread start blocked: dry-run tools cannot change files or external state");
  expect(await blocked(() => selfCommand("thread", { action: "edit", name: "ring", label: "Ring" }, ctx))).toContain("shore self thread edit blocked: dry-run tools cannot change files or external state");
  expect(await blocked(() => dispatchTool("mcp__weather__look", {}, ctx))).toContain("mcp__weather__look blocked: dry-run tools cannot change files or external state");
  expect(await blocked(() => dispatchTool("bash", { command: "true" }, ctx))).toContain("bash blocked: dry-run tools cannot change files or external state");
  expect(asked).toEqual([]);
  expect(await selfCommand("schedules", {}, ctx)).toBe("Your schedules: the markdown files with a `scheduled` section in their frontmatter. eve has your wakes switched off, so none of them runs.\n\nYou have none yet, so no schedule wakes you.");
  expect(await selfCommand("wake", { thread: "ring", reason: "r" }, { ...ctx, dryRun: false })).toBe(
    'Shore will wake you for "ring" for up to 30 minutes, once this turn is over.',
  );
  expect(asked).toEqual([{ thread: "ring", reason: "r", limitMs: undefined, overwrite: false }]);
});

test("a note for a wake joins the user's last message, or comes as a user message of its own when the model spoke last or nothing has been said", () => {
  const text = (said: string) => ({ type: "text", text: said });
  const asked: WireMessageLike[] = [{ role: "user", content: [text("is the lamp lit?")] }];
  appendWrapUpNudge(asked, "Wrap up.");
  expect(asked).toEqual([{ role: "user", content: [text("is the lamp lit?"), text("Wrap up.")] }]);

  const answered: WireMessageLike[] = [{ role: "assistant", content: [text("It is.")] }];
  appendWrapUpNudge(answered, "Wrap up.");
  expect(answered).toEqual([{ role: "assistant", content: [text("It is.")] }, { role: "user", content: [text("Wrap up.")] }]);

  const none: WireMessageLike[] = [];
  appendWrapUpNudge(none, "Wrap up.");
  expect(none).toEqual([{ role: "user", content: [text("Wrap up.")] }]);
});
