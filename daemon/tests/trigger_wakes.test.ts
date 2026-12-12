import { afterAll, afterEach, expect, jest, setSystemTime, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { registrationFor } from "../src/autonomy/registration.ts";
import { type AppConfig } from "../src/config/app.ts";
import { ConfigDuration } from "../src/config/duration.ts";
import { triggerFiredNote, userWroteNote, wakeNewsNote } from "../src/autonomy/wake_shape.ts";
import { changePresence, noteSeen } from "../src/autonomy/presence.ts";
import { checkFacts, startTriggerTimer, type TriggerService } from "../src/autonomy/trigger_service.ts";
import type { SidecarRequest } from "../src/llm/types.ts";
import { shoreLog } from "../src/log.ts";
import * as usage from "../src/ledger/usage.ts";
import { hostZone } from "../src/ledger/zoned.ts";
import { startRuntimeClocks, type ShoreRuntime } from "../src/runtime.ts";
import { restoreTestEnv } from "./support/env.ts";
import { selfLine } from "./support/self.ts";
import { required } from "../src/util/required.ts";
import { until } from "./support/until.ts";
import { testTmp } from "./support/tmp.ts";
import { Texts } from "../src/texts/texts.ts";
import { MINUTE, T0, at, byHand, firedOf, hold, lastToolResult, textOf, times, withCharacter, withTriggers } from "./support/wakes.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

function schedule(settings: readonly string[], text = ""): string {
  return ["---", "scheduled:", ...settings.map((line) => `  ${line}`), "---", text, ""].join("\n");
}

const TOUCH = schedule(["every: 10m", "check: touch ran"]);
const LAMP = schedule(["every: 10m"], "Trim the lamp.");

async function looks(runtime: ShoreRuntime): Promise<void> {
  at(1);
  await runtime.triggers.tick();
  at(11);
  await runtime.triggers.tick();
}

function listSchedules(...words: string[]): { name: string; input: Record<string, unknown> } {
  return { name: "bash", input: { command: selfLine("schedules", ...words) } };
}

test("each schedule wakes the character in its own scheduled conversation with what its file says, two due together wake it once in each, and nothing wakes it in between", async () => {
  await withCharacter(async ({ runtime, script, say, wakeNow }) => {
    const events = (): string[] => runtime.autonomy.log("ada", 100).filter((event) => event.kind === "tick_fired").map((event) => event.detail);
    await say("hello");
    at(10);
    await wakeNow();
    expect(times(textOf(script.wakes[0] as SidecarRequest), "Your schedule")).toBe(0);
    expect(textOf(script.wakes[0] as SidecarRequest)).toContain(`[wake]\n\n[User last wrote to you 10 minutes ago, in your home thread "main".]\n\n${byHand("12:10 PM")}\n\n[Current time: Friday 2026-10-30 · 12:10 PM]\n\n[This is a wake in your scheduled conversation "One-offs", not a message from `);
    expect(events()).toEqual(['Woken in "one-offs" by a start by hand']);

    const tide = { name: "tide-table", reason: "The tide is out.", at: T0 + 19 * MINUTE, file: "tide-table.md", printed: "low water" };
    const lamp = { name: "lamp", reason: "", at: T0 + 20 * MINUTE, file: "lamp.md" };
    script.wakes.length = 0;
    at(20);
    expect(runtime.autonomy.wakeFor("ada", tide)).toBe("queued");
    expect(runtime.autonomy.wakeFor("ada", lamp)).toBe("queued");
    await runtime.autonomy.runDue();
    expect(script.wakes.filter((request) => request.context?.call_type === "wake").map((request) => request.context?.thread)).toEqual(["tide-table", "lamp"]);
    expect(textOf(script.wakes[0] as SidecarRequest)).toContain([
      '[Your schedule "tide-table" came due at Friday 2026-10-30 · 12:19 PM, and its check printed: low water]',
      "[This is its file, `tide-table.md`:]",
      "The tide is out.",
      "[Current time: ",
    ].join("\n\n"));
    expect(textOf(script.wakes[2] as SidecarRequest)).toContain(`${required(triggerFiredNote(new Texts(), lamp, hostZone()))}\n\n[Current time: `);
    expect(events()).toEqual(['Woken in "one-offs" by a start by hand', 'Woken in "tide-table" by schedule "tide-table"', 'Woken in "lamp" by schedule "lamp"']);

    script.wakes.length = 0;
    at(21);
    await runtime.autonomy.runDue();
    at(24 * 60);
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(0);

    expect(runtime.autonomy.wakeFor("ada", { ...tide, at: T0 + 24 * 60 * MINUTE })).toBe("queued");
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(2);
    expect(events().at(-1)).toBe('Woken in "tide-table" by schedule "tide-table"');
    expect(runtime.autonomy.wakeFor("nobody", lamp)).toBeUndefined();
  }, (app) => { app.wakes.max_idle_wakes = 10; });
});

test("every wake counts towards going dormant, in a thread or not: after the user's limit nothing runs, what was waiting is dropped, and a message from the user in any thread starts it again", async () => {
  let root = "";
  const dormant = (runtime: ShoreRuntime): string[] => runtime.autonomy.log("ada", 100).filter((event) => event.kind === "dormant" || event.kind === "wake").map((event) => event.detail);
  const twoWakes = (app: AppConfig): void => { app.wakes.max_idle_wakes = 2; };
  await withCharacter(async ({ runtime, script, data, say }) => {
    root = dirname(data);
    const log = (): string[] => dormant(runtime);
    const wakeIn = async (minute: number, thread?: string): Promise<void> => {
      at(minute);
      runtime.autonomy.wakeFor("ada", { name: "show", reason: "r", at: T0 + minute * MINUTE, file: "show.md", ...(thread === undefined ? {} : { thread }) });
      await runtime.autonomy.runDue();
    };
    await runtime.registry.createThread("ada", "ring");
    await runtime.registry.createThread("ada", "garden");
    await say("hello");
    await say("psst", "garden");
    expect(log()).toEqual([]);
    script.sends = undefined; script.closing = "Done.";
    await wakeIn(10, "ring");
    at(11);
    await say("thanks");
    expect(log()).toEqual(["User returned — idle counter reset"]);
    await say("and here", "garden");
    expect(log()).toHaveLength(1);

    await wakeIn(20, "ring");
    expect(runtime.autonomy.status("ada")).toMatchObject({ state: "Active", wakes_without_user: 1 });
    await say("over here", "garden");
    expect(runtime.autonomy.status("ada")).toMatchObject({ state: "Active", wakes_without_user: 0 });
    expect(log()).toEqual(["User returned — idle counter reset", "User active in another thread — idle counter reset"]);
    await wakeIn(21, "ring");
    await wakeIn(22);
    expect(runtime.autonomy.status("ada")).toMatchObject({ state: "Dormant", wakes_without_user: 2 });
    expect(log()).toHaveLength(2);

    script.wakes.length = 0;
    await wakeIn(23);
    await wakeIn(24, "ring");
    at(200);
    await runtime.autonomy.runDue();
    expect(script.wakes).toEqual([]);
    expect(log()).toEqual(["User returned — idle counter reset", "User active in another thread — idle counter reset", "Went dormant (wakes without the user: 2)"]);
  }, twoWakes);

  at(210);
  await withCharacter(async ({ runtime, script, say }) => {
    await runtime.autonomy.register(registrationFor("ada", runtime.registry.effectiveConfig("ada")));
    await runtime.autonomy.runDue();
    expect(runtime.autonomy.status("ada")?.state).toBe("Dormant");
    expect(dormant(runtime).filter((detail) => detail.startsWith("Went dormant"))).toHaveLength(1);

    at(211);
    await say("I'm back");
    expect(dormant(runtime).at(-1)).toBe("User returned — idle counter reset");
    expect(runtime.autonomy.status("ada")).toMatchObject({ state: "Active", wakes_without_user: 0 });
    script.sends = undefined; script.closing = "Done.";
    at(271);
    await runtime.autonomy.runDue();
    expect(script.wakes, "what came due while it was dormant is not made up").toHaveLength(0);
    runtime.autonomy.wakeFor("ada", { name: "show", reason: "r", at: T0 + 271 * MINUTE, file: "show.md" });
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(2);
  }, twoWakes, root);
});

test("the user's limits on a character's wakes take hold as soon as they change them", async () => {
  await withCharacter(async ({ runtime, say, reload }) => {
    await say("hello");
    runtime.autonomy.wakeFor("ada", { name: "show", reason: "r", at: T0, file: "show.md" });
    await runtime.autonomy.runDue();
    expect(runtime.autonomy.status("ada")).toMatchObject({ state: "Dormant", wakes_without_user: 1, max_idle_wakes: 1, max_silent_ms: 48 * 60 * MINUTE });

    const { wakes } = runtime.registry.effectiveConfig("ada").app;
    wakes.max_idle_wakes = 4;
    await reload();
    expect(runtime.autonomy.status("ada")).toMatchObject({ state: "Active", max_idle_wakes: 4 });

    wakes.idle_timeout = ConfigDuration.fromSecs(90);
    await reload();
    at(1.5);
    expect(runtime.autonomy.status("ada")).toMatchObject({ state: "Dormant", max_silent_ms: 90_000 });
    at(1.4);
    expect(runtime.autonomy.status("ada")?.state).toBe("Active");
  }, (app) => { app.wakes.max_idle_wakes = 1; });
});

test("a schedule that comes due while the character is dormant, or with its wakes switched off, wakes nothing then or later", async () => {
  const lamp = { name: "lamp", reason: "The lamp is low.", at: T0 + 10 * MINUTE, file: "lamp.md" };
  await withCharacter(async ({ runtime, script, say }) => {
    await say("hello");
    expect(runtime.autonomy.forceDormancy("ada", "dormant")).toBe(true);
    at(10);
    expect(runtime.autonomy.wakeFor("ada", lamp)).toBe("queued");
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(0);

    at(20);
    await say("I'm back");
    at(90);
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(0);
  });

  await withCharacter(async ({ runtime, script, say }) => {
    await say("hello");
    at(10);
    expect(runtime.autonomy.wakeFor("ada", lamp)).toBe("queued");
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(0);
  }, (app) => { app.wakes.enabled = false; });
});

test("switching wakes on or off reaches them on the reload that carries it: a schedule wakes the character once they are on, and nothing does once they are off, a wake started by hand included", async () => {
  const lamp = { name: "lamp", reason: "The lamp is low.", at: T0 + 10 * MINUTE, file: "lamp.md" };
  await withCharacter(async ({ runtime, say, reload, thread }) => {
    await say("hello");
    at(10);
    runtime.registry.effectiveConfig("ada").app.wakes.enabled = true;
    await reload();
    runtime.autonomy.wakeFor("ada", lamp);
    await runtime.autonomy.runDue();
    expect((await thread("lamp")).at(-1)).toMatchObject({ role: "assistant", origin: "autonomous", content: "I found the keeper's log." });
  }, (app) => { app.wakes.enabled = false; });

  await withCharacter(async ({ runtime, script, say, reload, wakeNow }) => {
    await say("hello");
    at(10);
    runtime.registry.effectiveConfig("ada").app.wakes.enabled = false;
    await reload();
    runtime.autonomy.wakeFor("ada", lamp);
    await wakeNow();
    expect(script.wakes).toHaveLength(0);
  });
});

test("a schedule that comes due again while its wake runs waits for a wake of its own, as another schedule does, and the running wake is told only that the user wrote", async () => {
  await withCharacter(async ({ runtime, script, say }) => {
    await runtime.registry.createThread("ada", "garden");
    await say("hello");
    const held = hold();
    script.beatHeld = held;
    script.again = 1;
    const tide = { name: "tide-table", reason: "The tide is out.", at: T0 + 10 * MINUTE, file: "tide-table.md" };
    at(10);
    expect(runtime.autonomy.wakeFor("ada", tide)).toBe("queued");
    const ticking = runtime.autonomy.runDue();
    await held.started.promise;
    const again = { ...tide, reason: "The tide is in.", at: T0 + 11 * MINUTE };
    const lamp = { name: "lamp", reason: "The lamp is low.", at: T0 + 13 * MINUTE, file: "lamp.md" };
    at(11);
    expect(runtime.autonomy.wakeFor("ada", again)).toBe("queued");
    at(12);
    await say("are you there?", "garden");
    at(13);
    expect(runtime.autonomy.wakeFor("ada", lamp)).toBe("queued");
    held.release.resolve();
    await ticking;

    expect(script.wakes.every((request) => request.context?.thread === "tide-table")).toBe(true);
    expect(textOf(script.wakes.at(-1) as SidecarRequest)).toEndWith(required(userWroteNote(new Texts(), T0 + 12 * MINUTE, "User", hostZone())));
    expect(script.wakes.map(textOf).join("\n")).not.toContain("The tide is in.");

    script.wakes.length = 0;
    at(14);
    await runtime.autonomy.runDue();
    expect(script.wakes.map((request) => request.context?.thread)).toEqual(["tide-table", "tide-table", "lamp", "lamp"]);
    expect(textOf(script.wakes[0] as SidecarRequest)).toContain(required(triggerFiredNote(new Texts(), again, hostZone())));
    expect(textOf(script.wakes[2] as SidecarRequest)).toContain(required(triggerFiredNote(new Texts(), lamp, hostZone())));
  });
});

test("what set a wake off is told in these words, and nothing new means no note", () => {
  const tide = { name: "tide-table", reason: "The tide is out.", at: T0 + MINUTE, file: "notes/tide-table.md" };
  expect(required(triggerFiredNote(new Texts(), tide, "UTC"))).toBe('[Your schedule "tide-table" came due at Friday 2026-10-30 · 12:01 PM]\n\n[This is its file, `notes/tide-table.md`:]\n\nThe tide is out.');
  expect(required(triggerFiredNote(new Texts(), { ...tide, reason: "", printed: "low water" }, "UTC"))).toBe('[Your schedule "tide-table" came due at Friday 2026-10-30 · 12:01 PM, and its check printed: low water]');
  expect(required(triggerFiredNote(new Texts(), { name: "", byHand: true, reason: "", at: T0 }, "UTC"))).toBe("[This wake was started by hand at Friday 2026-10-30 · 12:00 PM, from Shore's command line or its settings.]");
  expect(required(triggerFiredNote(new Texts(), { name: "", from: "main", reason: "Tell part two.", at: T0, thread: "ring" }, "UTC"))).toBe('[You asked for this wake from "main" at Friday 2026-10-30 · 12:00 PM: Tell part two.]');
  expect(required(triggerFiredNote(new Texts(), { name: "", seal: true, reason: "It is open.", at: T0, thread: "gift" }, "UTC"))).toBe("[The seal on this thread came off at Friday 2026-10-30 · 12:00 PM. It is open.]");
  expect(wakeNewsNote(new Texts(), [], "eve", "UTC")).toBeUndefined();
  expect(required(wakeNewsNote(new Texts(), [{ kind: "user_wrote", at: T0 }], "eve", "UTC"))).toBe(required(userWroteNote(new Texts(), T0, "eve", "UTC")));
});

test("a schedule file in the character's workspace wakes it when its check prints, and the check is handed what Shore knows", async () => {
  await withCharacter(async ({ runtime, script, workspace, data, say }) => {
    await writeFile(join(workspace, "tide.md"), schedule([
      "every: 10m",
      `check: 'printf "%s|%s|%s|%s|" "$SHORE_SCHEDULE" "$SHORE_NOW" "$SHORE_USER_QUIET_SECS" "$SHORE_USER_LAST_MESSAGE_AT"; cat'`,
    ]));
    await say("hello");
    at(1);
    await runtime.triggers.tick();
    changePresence(data, { on: ["home", "asleep"] }, T0 + 2 * MINUTE);
    noteSeen(data, T0 + 3 * MINUTE);
    at(11);
    await runtime.triggers.tick();
    expect(script.wakes).toHaveLength(0);
    await runtime.autonomy.runDue();

    const woken = textOf(script.wakes[0] as SidecarRequest);
    expect(woken).toContain('[Your schedule "tide" came due at Friday 2026-10-30 · 12:11 PM, and its check printed: tide|');
    expect(woken).not.toContain("[This is its file, ");
    const printed = woken.slice(woken.indexOf("its check printed: ") + "its check printed: ".length, woken.indexOf("]\n\n[Current time: "));
    const [name, now, quiet, last, ...stdin] = printed.split("|");
    expect([name, now, quiet, last]).toEqual(["tide", "2026-10-30T12:11:00.000Z", "660", "2026-10-30T12:00:00.000Z"]);
    const facts = JSON.parse(stdin.join("|")) as { now: string; user: unknown; activity: { messages: number; share_of_messages_by_local_hour: number[]; median_secs_between_sessions: number | null } };
    expect(facts.now).toBe("2026-10-30T12:11:00.000Z");
    expect(facts.user).toEqual({ last_message_at: "2026-10-30T12:00:00.000Z", quiet_secs: 660, last_seen_at: "2026-10-30T12:03:00.000Z", statuses: [{ status: "home", set_at: "2026-10-30T12:02:00.000Z" }, { status: "asleep", set_at: "2026-10-30T12:02:00.000Z" }], statuses_added: [], statuses_removed: [] });
    expect(Object.keys(facts.activity)).toEqual(["messages", "share_of_messages_by_local_hour", "median_secs_between_sessions"]);
    expect(facts.activity.messages).toBe(1);
    expect(facts.activity.share_of_messages_by_local_hour).toHaveLength(24);
    expect(facts.activity.share_of_messages_by_local_hour.reduce((sum, share) => sum + share, 0)).toBe(1);
    expect(facts.activity.median_secs_between_sessions).toBeNull();
    expect((await runtime.triggers.view("ada"))).toMatchObject({ enabled: true, problems: [], triggers: [{ fired: 1, lastFiredAt: T0 + 11 * MINUTE, trigger: { name: "tide", file: "tide.md" } }] });
  }, withTriggers);
});

test("stopping Shore cuts off a schedule's check under way, so its schedule wakes no one, and disarms every keepalive", async () => {
  await withCharacter(async ({ runtime, script, workspace, say }) => {
    const started = join(workspace, "check-started");
    await writeFile(join(workspace, "tide.md"), schedule(["every: 10m", `check: 'touch "${started}"; sleep 30; echo high'`]));
    await say("hello");
    const disarmed = spyOn(runtime.keepalive, "disarmAll");
    at(1);
    await runtime.triggers.tick();
    at(11);
    const ticking = runtime.triggers.tick();
    await until(() => existsSync(started), "the check starting");
    runtime.halt.set(true);
    await ticking;
    expect(disarmed).toHaveBeenCalledTimes(1);
    runtime.halt.set(false);
    expect(disarmed).toHaveBeenCalledTimes(1);
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(0);
    expect(await firedOf(runtime, "tide")).toBe(0);
  }, withTriggers);
});

test("while Shore is stopped a wake asked for by hand waits, and runs once Shore is resumed", async () => {
  await withCharacter(async ({ runtime, script, say }) => {
    await say("hello");
    script.sends = undefined;
    at(1);
    runtime.halt.set(true);
    runtime.autonomy.wakeNow("ada");
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(0);
    runtime.halt.set(false);
    await runtime.autonomy.runDue();
    expect(script.wakes).not.toHaveLength(0);
  });
});

test("a schedule that comes due while a wake is writing its last words isn't lost: it waits for that wake, and its check runs and wakes the character once it is over", async () => {
  await withCharacter(async ({ runtime, script, workspace, say }) => {
    await writeFile(join(workspace, "lamp.md"), schedule(["every: 10m", "cooldown: 1m"], "Trim the lamp."));
    await say("hello");
    at(1);
    await runtime.triggers.tick();
    const end = hold();
    script.endHeld = end;
    at(10);
    const ticking = runtime.autonomy.wakeNow("ada") === undefined ? Promise.resolve() : runtime.autonomy.runDue();
    await end.started.promise;
    at(11);
    await runtime.triggers.tick();
    expect(await firedOf(runtime, "lamp")).toBe(0);
    end.release.resolve();
    await ticking;
    expect(script.wakes).toHaveLength(2);
    expect(script.wakes.map(textOf).join("\n")).not.toContain("Trim the lamp.");

    script.wakes.length = 0;
    await runtime.triggers.tick();
    expect(await firedOf(runtime, "lamp")).toBe(1);
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(2);
    expect(textOf(script.wakes[0] as SidecarRequest)).toContain('[Your schedule "lamp" came due at Friday 2026-10-30 · 12:11 PM]\n\n[This is its file, `lamp.md`:]\n\nTrim the lamp.');
    expect(runtime.autonomy.log("ada", 100).map((event) => event.detail)).toContain('Woken in "lamp" by schedule "lamp"');

    script.wakes.length = 0;
    at(13);
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(0);
  }, withTriggers);
});

test("the character's schedules run whenever wakes are switched on, a check only when it has the bash tool, and nothing while it is dormant", async () => {
  const noBash = "`touch.md`: Its `check` can't run, because you don't have the bash tool.";
  await withCharacter(async ({ runtime, workspace, say }) => {
    await writeFile(join(workspace, "touch.md"), TOUCH);
    await writeFile(join(workspace, "lamp.md"), LAMP);
    await say("hello");
    await looks(runtime);
    expect(existsSync(join(workspace, "ran"))).toBe(false);
    const view = await runtime.triggers.view("ada");
    expect([view.enabled, view.triggers.map((each) => [each.trigger.name, each.fired]), view.problems]).toEqual([true, [["lamp", 1]], [noBash]]);
  }, (app) => { app.tools.enabled = ["read"]; });

  await withCharacter(async ({ runtime, workspace, say }) => {
    await writeFile(join(workspace, "touch.md"), TOUCH);
    await say("hello");
    await looks(runtime);
    expect(existsSync(join(workspace, "ran"))).toBe(false);
    expect((await runtime.triggers.view("ada")).enabled).toBe(false);
  }, (app) => {
    withTriggers(app);
    app.wakes.enabled = false;
  });

  await withCharacter(async ({ runtime, workspace, say }) => {
    await writeFile(join(workspace, "touch.md"), TOUCH);
    await say("hello");
    expect(runtime.autonomy.forceDormancy("ada", "dormant")).toBe(true);
    await looks(runtime);
    expect(existsSync(join(workspace, "ran"))).toBe(false);
    expect((await runtime.triggers.view("ada")).problems).toEqual([]);
    expect(runtime.autonomy.forceDormancy("ada", "active")).toBe(true);
    at(12);
    await runtime.triggers.tick();
    at(22);
    await runtime.triggers.tick();
    expect(existsSync(join(workspace, "ran"))).toBe(true);
  }, withTriggers);
});

test("why a schedule isn't running is told in the character's own words for it", async () => {
  const root = await mkdtemp(testTmp("shore-wakes-"));
  await mkdir(join(root, "config"), { recursive: true });
  await writeFile(join(root, "config", "stopped.md"), "`{{file}}` is stopped: {{problem}}\n");
  await writeFile(join(root, "config", "no_bash.md"), "you can't run checks\n");
  at(0);
  await withCharacter(async ({ runtime, workspace, say }) => {
    await writeFile(join(workspace, "touch.md"), TOUCH);
    await say("hello");
    await looks(runtime);
    expect((await runtime.triggers.view("ada")).problems).toEqual(["`touch.md` is stopped: you can't run checks"]);
  }, (app) => {
    app.texts = { schedule_file_not_running: "stopped.md", schedule_file_no_bash: "no_bash.md" };
    app.tools.enabled = ["read"];
  }, root);
});

test("the user's settings reach the character's schedules: a longer cooldown and a shorter check limit", async () => {
  await withCharacter(async ({ runtime, workspace, say }) => {
    await writeFile(join(workspace, "touch.md"), TOUCH);
    await writeFile(join(workspace, "slow.md"), schedule(["every: 10m", "check: sleep 30", "wake: false"]));
    await writeFile(join(workspace, "lamp.md"), LAMP);
    await say("hello");
    const started = performance.now();
    await looks(runtime);
    expect(performance.now() - started).toBeLessThan(15_000);
    expect((await runtime.triggers.view("ada")).triggers.map((each) => [each.trigger.name, each.trigger.cooldownMs, each.nextAt, each.problem])).toEqual([
      ["lamp", 3 * 60 * MINUTE, T0 + 191 * MINUTE, undefined],
      ["slow", 0, T0 + 21 * MINUTE, "it was still running at its time limit and was stopped"],
      ["touch", 3 * 60 * MINUTE, T0 + 21 * MINUTE, undefined],
    ]);
  }, (app) => {
    withTriggers(app);
    app.wakes.wake_cooldown = ConfigDuration.fromSecs(3 * 3600);
    app.wakes.check_time_limit = ConfigDuration.fromMillis(300);
  });
});

test("a character with no schedule files has none, one is picked up at the next look once written, and one taken away is gone", async () => {
  await withCharacter(async ({ runtime, workspace, say }) => {
    await say("hello");
    at(1);
    await runtime.triggers.tick();
    const none = await runtime.triggers.view("ada");
    expect([none.enabled, none.triggers, none.problems, none.asked]).toEqual([true, [], [], []]);

    await writeFile(join(workspace, "touch.md"), TOUCH);
    at(2);
    await runtime.triggers.tick();
    expect((await runtime.triggers.view("ada")).triggers.map((each) => each.trigger.name)).toEqual(["touch"]);
    await rm(join(workspace, "touch.md"));
    await mkdir(join(workspace, "touch.md"));
    at(3);
    await runtime.triggers.tick();
    expect((await runtime.triggers.view("ada")).triggers).toEqual([]);
  }, withTriggers);
});

test("a check still running when Shore shuts down is stopped, and nothing is recorded as run or failed", async () => {
  let looking: Promise<void> = Promise.resolve();
  let state = "";
  const started = performance.now();
  await withCharacter(async ({ runtime, workspace, say }) => {
    await writeFile(join(workspace, "slow.md"), schedule(["every: 10m", "check: sleep 30", "wake: false"]));
    await say("hello");
    at(1);
    await runtime.triggers.tick();
    at(11);
    looking = runtime.triggers.tick();
    await new Promise<void>((resolve) => { setTimeout(resolve, 200); });
    state = JSON.stringify((await runtime.triggers.view("ada")).triggers.map((each) => [each.fired, each.problem ?? null]));
  }, withTriggers);
  await looking;
  expect(performance.now() - started).toBeLessThan(15_000);
  expect(state).toBe("[[0,null]]");
});

test("the runtime's clocks look at the schedules every thirty seconds, and at keepalives and wakes every ten, until they are stopped", async () => {
  await withCharacter(async ({ runtime, say }) => {
    await say("hello");
    let looked = 0;
    let kept = 0;
    let woke = 0;
    runtime.triggers.tick = async () => { looked += 1; };
    runtime.keepalive.tick = async () => { kept += 1; };
    runtime.autonomy.tick = async () => { woke += 1; };
    jest.useFakeTimers();
    let stopping: Promise<void> | undefined;
    try {
      const clocks = startRuntimeClocks(runtime);
      jest.advanceTimersByTime(29_999);
      expect([looked, kept, woke]).toEqual([0, 2, 2]);
      jest.advanceTimersByTime(1);
      expect([looked, kept, woke]).toEqual([1, 3, 3]);
      jest.advanceTimersByTime(30_000);
      expect([looked, kept, woke]).toEqual([2, 6, 6]);
      stopping = clocks.stop();
      jest.advanceTimersByTime(90_000);
      expect([looked, kept, woke]).toEqual([2, 6, 6]);
    } finally {
      jest.useRealTimers();
    }
    await stopping;
  });
});

test("the ledger's cost backfill runs as soon as the clocks start, without waiting out its interval", async () => {
  await withCharacter(async ({ runtime }) => {
    let runs = 0;
    const backfill = spyOn(usage, "backfillLedgerCosts").mockImplementation(async () => {
      runs += 1;
      return { updated: 0, total: 0, failures: [] };
    });
    try {
      const clocks = startRuntimeClocks(runtime, { costBackfillMs: 3_600_000 });
      await until(() => runs === 1, "the backfill at start", 3_000);
      await clocks.stop();
    } finally {
      backfill.mockRestore();
    }
  });
});

test("while the clocks run, every call that lands is shown to the keepalive; once they stop, none are", async () => {
  await withCharacter(async ({ runtime, say }) => {
    const shown: string[] = [];
    const observe = spyOn(runtime.keepalive, "observe").mockImplementation((character) => { shown.push(character); });
    try {
      const clocks = startRuntimeClocks(runtime);
      await say("hello");
      expect(shown).toContain("ada");
      await clocks.stop();
      shown.length = 0;
      await say("hello again");
      expect(shown).toEqual([]);
    } finally {
      observe.mockRestore();
    }
  });
});

test("the ledger's cost backfill runs as the clocks start and again when due, never twice at once, says what it priced, and stopping waits for it", async () => {
  await withCharacter(async ({ runtime }) => {
    const told = spyOn(shoreLog, "info").mockImplementation(() => {});
    const set = spyOn(globalThis, "setInterval");
    const answers: Array<() => void> = [];
    let runs = 0;
    const backfill = spyOn(usage, "backfillLedgerCosts").mockImplementation(async () => {
      runs += 1;
      await new Promise<void>((resolve) => { answers.push(resolve); });
      return { updated: runs === 1 ? 1 : 0, total: 2, failures: [] };
    });
    try {
      const clocks = startRuntimeClocks(runtime, { costBackfillMs: 7 });
      const timer = set.mock.results[set.mock.calls.findIndex((call) => call[1] === 7)]?.value as ReturnType<typeof setInterval>;
      expect(timer.hasRef()).toBe(false);
      await until(() => runs === 1, "the first backfill", 3_000);
      await Bun.sleep(40);
      expect(runs).toBe(1);
      required(answers[0])();
      await until(() => runs === 2, "the next backfill", 3_000);
      expect(told.mock.calls.map((call) => String(call[0])).filter((line) => line.includes("ledger rows"))).toEqual(["shore: priced 1 of 2 ledger rows that had no cost"]);
      let stopped = false;
      const stopping = clocks.stop().then(() => { stopped = true; });
      await Bun.sleep(40);
      expect(stopped).toBe(false);
      required(answers[1])();
      await stopping;
      await Bun.sleep(40);
      expect(runs).toBe(2);
      expect(told.mock.calls.map((call) => String(call[0])).filter((line) => line.includes("ledger rows"))).toEqual(["shore: priced 1 of 2 ledger rows that had no cost"]);
    } finally {
      for (const answer of answers) answer();
      backfill.mockRestore();
      set.mockRestore();
      told.mockRestore();
    }
  });
});

test("the timer looks at the schedules again and again until it is stopped, and one failed look doesn't end it", async () => {
  let looked = 0;
  const service = { tick: async () => { looked += 1; if (looked === 1) throw new Error("the first look failed"); } } as unknown as TriggerService;
  const timer = startTriggerTimer(service, 5);
  await new Promise<void>((resolve) => { setTimeout(resolve, 80); });
  timer.stop();
  const seen = looked;
  expect(seen).toBeGreaterThan(2);
  await new Promise<void>((resolve) => { setTimeout(resolve, 40); });
  expect(looked).toBe(seen);
});

test("a check is told the time, when the user last wrote and was last seen, and the statuses on with when each went on", () => {
  const activity = { messages: 3 };
  const statuses = [{ status: "home", set_at: "2026-10-30T09:00:00.000Z" }, { status: "asleep", set_at: "2026-10-30T11:00:00.000Z" }];
  expect(checkFacts(T0 + 90_500, { lastUserAt: T0, lastSeenAt: T0 + 30_000, statuses }, activity)).toEqual({
    facts: {
      now: "2026-10-30T12:01:30.500Z",
      user: { last_message_at: "2026-10-30T12:00:00.000Z", quiet_secs: 90, last_seen_at: "2026-10-30T12:00:30.000Z", statuses, statuses_added: [], statuses_removed: [] },
      activity,
    },
    env: {
      SHORE_NOW: "2026-10-30T12:01:30.500Z", SHORE_USER_LAST_MESSAGE_AT: "2026-10-30T12:00:00.000Z", SHORE_USER_QUIET_SECS: "90",
      SHORE_USER_LAST_SEEN_AT: "2026-10-30T12:00:30.000Z", SHORE_USER_STATUSES: "home\nasleep", SHORE_USER_STATUSES_ADDED: "", SHORE_USER_STATUSES_REMOVED: "",
    },
  });
  expect(checkFacts(T0, { lastUserAt: undefined, lastSeenAt: undefined, statuses: [] }, undefined)).toEqual({
    facts: { now: "2026-10-30T12:00:00.000Z", user: { last_message_at: null, quiet_secs: null, last_seen_at: null, statuses: [], statuses_added: [], statuses_removed: [] }, activity: null },
    env: { SHORE_NOW: "2026-10-30T12:00:00.000Z", SHORE_USER_LAST_MESSAGE_AT: "", SHORE_USER_QUIET_SECS: "", SHORE_USER_LAST_SEEN_AT: "", SHORE_USER_STATUSES: "", SHORE_USER_STATUSES_ADDED: "", SHORE_USER_STATUSES_REMOVED: "" },
  });
  expect(checkFacts(T0, { lastUserAt: T0, lastSeenAt: undefined, statuses: [] }, undefined).env.SHORE_USER_QUIET_SECS).toBe("0");
});

test("a check is told which statuses went on and which went off since it last ran", () => {
  const statuses = [{ status: "home", set_at: "2026-10-30T09:00:00.000Z" }, { status: "in bed", set_at: "2026-10-30T11:00:00.000Z" }];
  const told = checkFacts(T0, { lastUserAt: undefined, lastSeenAt: undefined, statuses, statusesSeen: ["home", "on the couch", "sick"] }, undefined);
  expect(told.facts["user"]).toMatchObject({ statuses_added: ["in bed"], statuses_removed: ["on the couch", "sick"] });
  expect([told.env["SHORE_USER_STATUSES_ADDED"], told.env["SHORE_USER_STATUSES_REMOVED"]]).toEqual(["in bed", "on the couch\nsick"]);
  const all = checkFacts(T0, { lastUserAt: undefined, lastSeenAt: undefined, statuses: [], statusesSeen: ["home"] }, undefined);
  expect([all.env["SHORE_USER_STATUSES"], all.env["SHORE_USER_STATUSES_ADDED"], all.env["SHORE_USER_STATUSES_REMOVED"]]).toEqual(["", "", "home"]);
});


test("the character can list its schedules from a conversation, and is told when it has none or its wakes are off", async () => {
  const file = schedule(["every: 1h"], "Trim the lamp.");
  await withCharacter(async ({ runtime, script, workspace, say, thread }) => {
    script.replyTool = listSchedules();
    await say("what have you set up?");
    expect(lastToolResult(await thread("main"))).toEqual({ text: "You have no schedules in your workspace, and no wake you asked for is waiting.", failed: false });

    await writeFile(join(workspace, "lamp.md"), file);
    at(1);
    await runtime.triggers.tick();
    script.replyTool = listSchedules();
    await say("and now?");
    expect(lastToolResult(await thread("main"))).toEqual({
      text: 'Your schedules, from your workspace.\n\nlamp (lamp.md): every 1h, posts in its own scheduled conversation, "lamp"\n  next wake Friday 2026-10-30 · 1:01 PM, hasn\'t woken you yet',
      failed: false,
    });

    script.replyTool = listSchedules("lamp");
    await say("just the lamp?");
    expect(lastToolResult(await thread("main"))).toMatchObject({ failed: true });
    expect(String(lastToolResult(await thread("main"))?.text)).not.toContain("Your schedules");
  });

  await withCharacter(async ({ script, workspace, say, thread }) => {
    await writeFile(join(workspace, "lamp.md"), file);
    await say("hello");
    script.replyTool = listSchedules();
    await say("what have you set up?");
    expect(lastToolResult(await thread("main"))).toEqual({
      text: 'Your schedules, from your workspace.\n\nlamp (lamp.md): every 1h, posts in its own scheduled conversation, "lamp"\n  switched off by peggy, with all your wakes',
      failed: false,
    });
  }, (app) => { app.wakes.enabled = false; });
});

test("the user's status lists the character's schedules as their files have them, and names the one due next to wake it", async () => {
  await withCharacter(async ({ runtime, workspace, say, command }) => {
    await writeFile(join(workspace, "lamp.md"), schedule(["every: 1h"], "Trim the lamp."));
    await say("hello");
    at(1);
    await runtime.triggers.tick();
    const shown = await command("status", {}) as unknown as { data: { triggers: unknown; sections: string[] } };
    expect(shown.data.triggers).toEqual({
      enabled: true,
      next_wake: { trigger: "lamp", at: "2026-10-30T13:00:00+00:00" },
      triggers: [{ name: "lamp", does: 'every 1h, wakes ada in the scheduled conversation "lamp", in `lamp.md`, at most every 1h', status: "next Friday 2026-10-30 · 1:00 PM · hasn't run yet" }],
      not_running: [],
      asked: [],
    });
    expect(shown.data.sections).toContain("triggers");
  }, withTriggers);
});
