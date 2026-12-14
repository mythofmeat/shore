import { describe, expect, spyOn, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { runAlarmCheck } from "../src/autonomy/alarm_check.ts";
import { AlarmClock, wakeOpener, type AlarmClockDeps } from "../src/autonomy/alarm_clock.ts";
import { ConfigDuration } from "../src/config/duration.ts";
import type { LoadedConfig } from "../src/config/loader.ts";
import { emptyCatalog } from "../src/config/models.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { readAlarms, upcoming, writeAlarms, type AlarmRecord } from "../src/engine/alarms.ts";
import { writeProjects } from "../src/engine/projects.ts";
import type { NewThread } from "../src/engine/threads.ts";
import type { WakeEnd, WakeStanding } from "../src/engine/wake_standing.ts";
import { shoreLog } from "../src/log.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { Texts } from "../src/texts/texts.ts";
import { characterWorkspace } from "../src/tools/character_workspace.ts";
import { promptedAppConfig } from "./support/prompt_list.ts";
import { testTmp } from "./support/tmp.ts";

const NOW = Date.parse("2026-11-18T14:30:00.000Z");
const ISO = "2026-11-18T14:30:00.000Z";

function alarm(id: number, at: string, note: string, extra: Partial<AlarmRecord> = {}): AlarmRecord {
  return { id, at, note, created_at: "2026-11-17T09:00:00.000Z", created_by: "character", ...extra };
}

async function world(options: { enabled?: boolean; checkLimitMs?: number } = {}) {
  const root = testTmp(`alarm-clock-${crypto.randomUUID()}`);
  const dirs = { config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache"), runtime: join(root, "run") };
  for (const dir of Object.values(dirs)) await mkdir(dir, { recursive: true });
  initializeDatabase(dirs.data);
  const app = promptedAppConfig();
  app.chat.display_name = "Sam";
  app.wakes.enabled = options.enabled ?? true;
  app.wakes.time_limit = ConfigDuration.fromSecs(90);
  if (options.checkLimitMs !== undefined) app.wakes.check_time_limit = ConfigDuration.fromMillis(options.checkLimitMs);
  const config: LoadedConfig = { app, models: emptyCatalog(), providers: ProviderRegistry.empty(), dirs, rawTable: undefined };
  const workspace = characterWorkspace(config, "ada").dir;
  await mkdir(join(workspace, "garden"), { recursive: true });
  const taken: string[] = ["main"];
  const seen = { made: [] as [string, NewThread][], woken: [] as [string, string, number][], agains: [] as boolean[], readied: [] as [string, string][], notices: [] as [string, string][], changed: [] as (string | undefined)[], asked: [] as string[] };
  const wrote: Record<string, string> = {};
  const archived = new Set<string>();
  const quiet = new Set<string>();
  const ends: Record<string, (WakeEnd | Error)[]> = {};
  const standings: Record<string, WakeStanding> = {};
  let during: ((thread: string) => void | Promise<void>) | undefined;
  const deps: AlarmClockDeps = {
    config: () => config,
    threads: () => taken.map((id) => ({ id, created_at: ISO, ...(archived.has(id) ? { archived: ISO } : {}), ...(quiet.has(id) ? { quiet: true as const } : {}) })),
    createThread: async (_character, id, made) => { taken.push(id); quiet.add(id); seen.made.push([id, made]); },
    wake: async (_character, thread, text, limit, again) => {
      seen.woken.push([thread, text, limit]);
      seen.agains.push(again);
      await during?.(thread);
      const end = ends[thread]?.shift() ?? { kind: "over" };
      if (end instanceof Error) throw end;
      return end;
    },
    ready: async (_character, thread, opener) => { seen.readied.push([thread, opener]); return standings[thread] ?? "unanswered"; },
    standing: async (_character, thread) => standings[thread] ?? "unanswered",
    wrote: async (_character, thread) => { seen.asked.push(thread); return wrote[thread]; },
    notice: async (_character, thread, text) => { quiet.delete(thread); seen.notices.push([thread, text]); },
    changed: (_character, thread) => { seen.changed.push(thread); },
    env: {},
    zone: () => "UTC",
    now: () => NOW + 30_000,
  };
  return {
    config, dirs, workspace, seen, taken, wrote, deps, archived, quiet, standings,
    clock: new AlarmClock(deps),
    endWith: (thread: string, ...given: (WakeEnd | Error)[]) => { ends[thread] = given; },
    whileWaking: (act: (thread: string) => void | Promise<void>) => { during = act; },
    shown: () => upcoming(readAlarms(dirs.data, "ada")).map((each) => each.id),
    alarms: (alarms: AlarmRecord[]) => { writeAlarms(dirs.data, "ada", { version: 1, next_id: 50, alarms }); },
    left: () => readAlarms(dirs.data, "ada").alarms,
  };
}

const opening = (lines: { id: number; every?: string; from?: string; set?: string; note: string; output?: string; project?: string; check?: string; failed?: string; late?: string }) => [
  `[Alarm #${String(lines.id)} went off at Wednesday 2026-11-18 · 2:30 PM. You set it ${lines.set ?? "Tuesday 2026-11-17 · 9:00 AM"}${lines.from === undefined ? "" : ` in "${lines.from}"`}${lines.every === undefined ? "" : `, to go off every ${lines.every}`}.${lines.late === undefined ? "" : ` ${lines.late}`}${lines.failed === undefined ? " Its note:]" : "]"}`,
  ...(lines.failed === undefined ? [] : ["", `[Its check, \`${lines.check ?? ""}\`, failed: ${lines.failed}`, "The note was written before the check ran, so what it says may not have happened. The note:]"]),
  "",
  lines.note,
  ...(lines.output === undefined ? [] : ["", "[Its check printed:]", lines.output]),
  "",
  `[This is a new thread of your own${lines.project === undefined ? "" : `, in the project ${lines.project}`}, not a message from Sam. Write here and it's marked new for them. Write nothing and they won't see it unless they go looking.]`,
].join("\n");

describe("an alarm going off", () => {
  test("opens a thread named from its note, made by the character and labelled from what it writes, and wakes the character there with the alarm's note, for the wake's time limit", async () => {
    const w = await world();
    w.alarms([alarm(1, "2026-11-18T14:00:00.000Z", "Water the plants on the balcony please"), alarm(2, "2026-11-18T14:30:00.001Z", "Not yet.")]);
    w.wrote["water-the-plants-on-the"] = "Watered.";
    await w.clock.ring("ada", NOW);
    expect(w.seen.made).toEqual([["water-the-plants-on-the", {
      auto_label: true, created_by: "character", wake: { alarm: 1, note: "Water the plants on the balcony please", at: ISO, set: "2026-11-17T09:00:00.000Z" },
    }]]);
    expect(w.seen.woken).toEqual([["water-the-plants-on-the", opening({ id: 1, note: "Water the plants on the balcony please" }), 90_000]]);
    expect([w.seen.asked, w.seen.notices, w.seen.changed]).toEqual([["water-the-plants-on-the"], [["water-the-plants-on-the", "Watered."]], [undefined, "water-the-plants-on-the", "water-the-plants-on-the"]]);
    expect(w.left().map((each) => each.id)).toEqual([2]);
  });

  test("in a live project opens its thread in the project and says so, and in an archived one leaves the project out", async () => {
    const w = await world();
    writeProjects(w.dirs.data, "ada", { version: 1, projects: [
      { id: "garden", name: "Garden", created_at: ISO, created_by: "user", history: [] },
      { id: "old", name: "Old", created_at: ISO, created_by: "user", archived: ISO, history: [] },
    ] });
    w.alarms([
      alarm(1, "2026-11-18T09:00:00.000Z", "Water", { project: "garden", every: "1d", created_in: "main" }),
      alarm(2, "2026-11-18T10:00:00.000Z", "Sweep", { project: "old", created_at: "last week" }),
      alarm(3, "2026-11-18T11:00:00.000Z", "Dust", { project: "ghost" }),
    ]);
    await w.clock.ring("ada", NOW);
    expect(w.seen.made.map(([id, options]) => [id, options.project, options.wake])).toEqual([
      ["water", "garden", { alarm: 1, note: "Water", at: ISO, set: "2026-11-17T09:00:00.000Z", every: "1d", from: "main" }],
      ["sweep", undefined, { alarm: 2, note: "Sweep", at: ISO, set: "last week" }],
      ["dust", undefined, { alarm: 3, note: "Dust", at: ISO, set: "2026-11-17T09:00:00.000Z" }],
    ]);
    expect(w.seen.woken.map(([, text]) => text)).toEqual([
      opening({ id: 1, from: "main", every: "1d", note: "Water", project: "Garden" }),
      opening({ id: 2, set: "last week", note: "Sweep" }),
      opening({ id: 3, note: "Dust" }),
    ]);
    expect(w.left()).toEqual([alarm(1, "2026-11-19T09:00:00.000Z", "Water", { project: "garden", every: "1d", created_in: "main" })]);
  });

  test("names its thread apart from the threads there are, and one that wrote nothing is not marked new", async () => {
    const w = await world();
    w.taken.push("water");
    w.alarms([alarm(1, ISO, "Water")]);
    await w.clock.ring("ada", NOW);
    expect([w.seen.made.map(([id]) => id), w.seen.asked, w.seen.notices, w.seen.changed]).toEqual([["water-2"], ["water-2"], [], [undefined, "water-2"]]);
  });

  test("again and again, whose wake fails, still looks for what was written, logs why, goes off next at its usual time, and doesn't stop the next alarm", async () => {
    const w = await world();
    const logged = spyOn(shoreLog, "error").mockImplementation(() => {});
    try {
      w.alarms([alarm(1, "2026-11-18T09:00:00.000Z", "First", { every: "1d" }), alarm(2, "2026-11-18T10:00:00.000Z", "Second")]);
      w.endWith("first", new Error("the model fell over"));
      w.wrote["first"] = "Half a thought.";
      await w.clock.ring("ada", NOW);
      expect([w.seen.woken.map(([thread]) => thread), w.seen.notices, w.left()]).toEqual([["first", "second"], [["first", "Half a thought."]], [alarm(1, "2026-11-19T09:00:00.000Z", "First", { every: "1d" })]]);
      expect(logged.mock.calls.map(([line]) => String(line))).toEqual(["shore: alarm 1 for ada failed: Error: the model fell over"]);
    } finally {
      logged.mockRestore();
    }
  });

  test("does nothing while wakes are off", async () => {
    const w = await world({ enabled: false });
    w.alarms([alarm(1, ISO, "Water")]);
    await w.clock.ring("ada", NOW);
    expect([w.seen.made, w.seen.changed, w.left().length]).toEqual([[], [], 1]);
  });
});

describe("an alarm that goes off once", () => {
  const quietly = async (run: (logged: () => string[]) => Promise<void>): Promise<void> => {
    const logged = spyOn(shoreLog, "error").mockImplementation(() => {});
    try {
      await run(() => logged.mock.calls.map(([line]) => String(line)));
    } finally {
      logged.mockRestore();
    }
  };
  const FAILED: WakeEnd = { kind: "failed", problem: "no internet" };
  const later = (minutes: number) => NOW + minutes * 60_000;
  const iso = (ms: number) => new Date(ms).toISOString();

  test("is off the list while its wake runs, and back on it with why when that fails, to be tried again a minute after that", async () => {
    await quietly(async (logged) => {
      const w = await world();
      w.alarms([alarm(1, ISO, "Water"), alarm(2, iso(later(90)), "Later")]);
      w.endWith("water", FAILED);
      const during: number[][] = [];
      w.whileWaking(() => { during.push(w.shown(), w.left().map((each) => each.id)); });
      await w.clock.ring("ada", NOW);
      expect(during, "kept on disk the whole time, so a crash doesn't lose it").toEqual([[2], [1, 2]]);
      expect(w.shown()).toEqual([1, 2]);
      expect(w.left()[0]).toEqual(alarm(1, iso(NOW + 90_000), "Water", { waking: { thread: "water", rang: ISO, tries: 1, failed: { at: iso(NOW + 30_000), text: "no internet" } } }));
      expect([w.seen.changed, w.seen.agains, logged()]).toEqual([[undefined, "water", undefined], [false], [`shore: alarm 1 for ada failed: no internet; trying again at ${iso(NOW + 90_000)}`]]);
    });
  });

  test("is tried again in its thread without its check running again, its opening reworded to say it is late and why, and is gone once a wake goes through", async () => {
    await quietly(async () => {
      const w = await world();
      w.alarms([alarm(1, ISO, "Water", { check: "echo ran >> runs; cat runs" })]);
      w.endWith("water", FAILED, new Error("still none"));
      await w.clock.ring("ada", NOW);
      await w.clock.ring("ada", NOW + 60_000);
      expect(w.seen.woken.length, "nothing happens before it is due").toBe(1);
      await w.clock.ring("ada", later(2));
      await w.clock.ring("ada", later(10));
      const opened = { id: 1, note: "Water", output: "ran" };
      expect(w.seen.made.map(([id]) => id)).toEqual(["water"]);
      expect(w.seen.woken.map(([thread, text]) => [thread, text])).toEqual([["water", opening(opened)], ["water", ""], ["water", ""]]);
      expect(w.seen.readied).toEqual([
        ["water", opening({ ...opened, late: "It's Wednesday 2026-11-18 · 2:32 PM now: Shore couldn't wake you sooner (no internet)." })],
        ["water", opening({ ...opened, late: "It's Wednesday 2026-11-18 · 2:40 PM now: Shore couldn't wake you sooner (still none)." })],
      ]);
      expect([w.seen.agains, w.left()]).toEqual([[false, true, true], []]);
    });
  });

  test("whose wake was cut off partway is woken to carry on, and only what it adds is passed on", async () => {
    await quietly(async () => {
      const w = await world();
      w.alarms([alarm(1, ISO, "Water")]);
      w.endWith("water", FAILED, FAILED);
      w.standings["water"] = "cut_off";
      w.wrote["water"] = "Looking.";
      await w.clock.ring("ada", NOW);
      await w.clock.ring("ada", later(2));
      w.whileWaking(() => { w.wrote["water"] = "Looking.\n\nWatered."; });
      await w.clock.ring("ada", later(10));
      expect(w.seen.woken.slice(1).map(([, text]) => text)).toEqual([
        "[You were cut off here before you had finished with alarm #1 (no internet). It's Wednesday 2026-11-18 · 2:32 PM, and you've been woken again. Carry on from where you stopped.]",
        "[You were cut off here before you had finished with alarm #1 (no internet). It's Wednesday 2026-11-18 · 2:40 PM, and you've been woken again. Carry on from where you stopped.]",
      ]);
      expect([w.seen.notices, w.left()]).toEqual([[["water", "Looking."], ["water", "Watered."]], []]);
    });
  });

  test("already answered in its thread isn't woken for again, and what was written there is passed on if it hadn't been", async () => {
    for (const untold of [true, false]) {
      const w = await world();
      w.taken.push("water");
      if (untold) w.quiet.add("water");
      w.standings["water"] = "answered";
      w.wrote["water"] = "Watered.";
      w.alarms([alarm(1, ISO, "Water", { waking: { thread: "water", rang: ISO, tries: 1, running: "a daemon that crashed" } })]);
      expect(w.shown(), "a wake that another run of Shore left unfinished is on the list").toEqual([1]);
      await w.clock.ring("ada", NOW);
      expect([w.seen.woken, w.seen.notices, w.left()]).toEqual([[], untold ? [["water", "Watered."]] : [], []]);
    }
  });

  test("whose thread was archived or deleted is opened again in a new one", async () => {
    await quietly(async () => {
      for (const lose of ["archive", "delete"] as const) {
        const w = await world();
        w.alarms([alarm(1, ISO, "Water")]);
        w.endWith("water", FAILED);
        await w.clock.ring("ada", NOW);
        if (lose === "archive") w.archived.add("water");
        else w.taken.splice(w.taken.indexOf("water"), 1);
        await w.clock.ring("ada", later(2));
        const thread = lose === "archive" ? "water-2" : "water";
        expect([w.seen.made.at(-1)?.[0], w.seen.woken.at(-1)?.slice(0, 2), w.seen.readied, w.left()]).toEqual([
          thread, [thread, opening({ id: 1, note: "Water", late: "It's Wednesday 2026-11-18 · 2:32 PM now: Shore couldn't wake you sooner (no internet)." })], [], [],
        ]);
      }
    });
  });

  test("waits longer after each failure, up to an hour, and never gives up", async () => {
    await quietly(async () => {
      const w = await world();
      w.alarms([alarm(1, ISO, "Water")]);
      w.endWith("water", ...Array.from({ length: 10 }, () => FAILED));
      const waits: number[] = [];
      for (let n = 0; n < 10; n += 1) {
        await w.clock.ring("ada", later(n * 100));
        waits.push((Date.parse(w.left()[0]?.at ?? "") - NOW - 30_000) / 60_000);
      }
      expect(waits).toEqual([1, 2, 4, 8, 16, 32, 60, 60, 60, 60]);
    });
  });

  test("stopped at the wake's time limit is done with once the character had got anywhere, and kept when it hadn't", async () => {
    await quietly(async () => {
      for (const [standing, left] of [["unopened", 1], ["unanswered", 1], ["cut_off", 0], ["answered", 0]] as const) {
        const w = await world();
        w.alarms([alarm(1, ISO, "Water")]);
        w.endWith("water", { kind: "out_of_time" });
        w.standings["water"] = standing;
        await w.clock.ring("ada", NOW);
        expect([standing, w.left().length, w.left()[0]?.waking?.failed?.text]).toEqual([standing, left, left === 0 ? undefined : "it ran out of time before the character had done anything"]);
      }
    });
  });

  test("cancelled while its wake runs stays cancelled when that fails, and one cancelled while an earlier alarm rang isn't woken for", async () => {
    await quietly(async () => {
      const w = await world();
      w.alarms([alarm(1, ISO, "Water"), alarm(2, ISO, "Sweep")]);
      w.endWith("water", FAILED);
      w.whileWaking(() => { w.alarms([]); });
      await w.clock.ring("ada", NOW);
      expect([w.seen.woken.map(([thread]) => thread), w.left()]).toEqual([["water"], []]);
    });
  });

  test("keeps only the start of a long reason for failing", async () => {
    await quietly(async () => {
      const w = await world();
      w.alarms([alarm(1, ISO, "Water")]);
      w.endWith("water", { kind: "failed", problem: `\n${"x".repeat(501)}` });
      await w.clock.ring("ada", NOW);
      expect(w.left()[0]?.waking?.failed?.text).toBe(`${"x".repeat(500)}… [cut]`);
    });
  });
});

describe("an alarm with a check", () => {
  test("wakes the character only when the check prints something, which the opening shows, and a quiet check moves the alarm on without a thread", async () => {
    const w = await world();
    await writeFile(join(w.workspace, "garden", "dry"), "yes\n");
    w.alarms([
      alarm(1, "2026-11-18T09:00:00.000Z", "Water if dry", { check: "cat dry", cwd: "garden", every: "1h" }),
      alarm(2, "2026-11-18T10:00:00.000Z", "Quiet", { check: "true", every: "1d", failed: { at: ISO, text: "old" } }),
      alarm(3, "2026-11-18T11:00:00.000Z", "Says alarm", { check: "echo \"$SHORE_ALARM in $(basename \"$PWD\")\"" }),
    ]);
    await w.clock.ring("ada", NOW);
    expect(w.seen.woken.map(([thread, text]) => [thread, text])).toEqual([
      ["water-if-dry", opening({ id: 1, every: "1h", note: "Water if dry", output: "yes" })],
      ["says-alarm", opening({ id: 3, note: "Says alarm", output: `3 in ${w.workspace.split("/").at(-1) ?? ""}` })],
    ]);
    expect(w.left()).toEqual([
      alarm(1, "2026-11-18T15:00:00.000Z", "Water if dry", { check: "cat dry", cwd: "garden", every: "1h" }),
      alarm(2, "2026-11-19T10:00:00.000Z", "Quiet", { check: "true", every: "1d" }),
    ]);
    expect(w.seen.changed).toEqual([undefined, "water-if-dry", undefined, undefined, "says-alarm"]);
  });

  test("that fails on an alarm that goes off once wakes the character, with the failure before the note, on every try", async () => {
    const logged = spyOn(shoreLog, "error").mockImplementation(() => {});
    try {
      const w = await world();
      const check = "echo no route >&2; exit 7";
      w.alarms([alarm(1, ISO, "The download is done, go tell Sam", { check })]);
      w.endWith("the-download-is-done-go", { kind: "failed", problem: "no internet" });
      await w.clock.ring("ada", NOW);
      const opened = { id: 1, note: "The download is done, go tell Sam", check, failed: "it exited with status 7: no route" };
      expect(w.seen.woken.map(([, text]) => text)).toEqual([opening(opened)]);
      await w.clock.ring("ada", NOW + 120_000);
      expect(w.seen.readied.map(([, text]) => text)).toEqual([opening({ ...opened, late: "It's Wednesday 2026-11-18 · 2:32 PM now: Shore couldn't wake you sooner (no internet)." })]);
      expect(w.left()).toEqual([]);
    } finally {
      logged.mockRestore();
    }
  });

  test("that is quiet on an alarm that goes off once is the end of it", async () => {
    const w = await world();
    w.alarms([alarm(1, ISO, "Water", { check: "true" })]);
    await w.clock.ring("ada", NOW);
    expect([w.seen.made, w.seen.woken, w.seen.changed, w.left()]).toEqual([[], [], [undefined], []]);
  });

  test("that fails on one that goes off again keeps why on the alarm and wakes no one", async () => {
    const w = await world();
    w.alarms([alarm(1, "2026-11-18T09:00:00.000Z", "Water", { check: "echo dry soil >&2; exit 3", every: "1d" })]);
    await w.clock.ring("ada", NOW);
    expect([w.seen.made, w.seen.changed, w.left()]).toEqual([[], [undefined], [
      alarm(1, "2026-11-19T09:00:00.000Z", "Water", { check: "echo dry soil >&2; exit 3", every: "1d", failed: { at: ISO, text: "it exited with status 3: dry soil" } }),
    ]]);
  });
});

describe("a check's run", () => {
  async function checking(command: string, options: { checkLimitMs?: number; cwd?: string; signal?: AbortSignal } = {}) {
    const w = await world(options.checkLimitMs === undefined ? {} : { checkLimitMs: options.checkLimitMs });
    return await runAlarmCheck({ workspace: characterWorkspace(w.config, "ada"), character: "ada", alarm: 7, cwd: options.cwd, command, signal: options.signal });
  }

  test("is quiet when it prints nothing but space, and what it prints is trimmed and cut past two thousand characters", async () => {
    expect([await checking("printf '  \\n'"), await checking("printf '  ok  \\n'")]).toEqual([{ kind: "quiet" }, { kind: "printed", output: "ok" }]);
    expect(await checking("printf 'é%.0s' $(seq 2000)")).toEqual({ kind: "printed", output: "é".repeat(2000) });
    expect(await checking("printf 'é%.0s' $(seq 2001)")).toEqual({ kind: "printed", output: `${"é".repeat(2000)}… [cut]` });
  });

  test("that fails says its status and what it said, cut past five hundred characters, and one that ran too long says so", async () => {
    expect(await checking("exit 4")).toEqual({ kind: "failed", problem: "it exited with status 4" });
    expect(await checking("printf 'x%.0s' $(seq 501) >&2; exit 1")).toEqual({ kind: "failed", problem: `it exited with status 1: ${"x".repeat(500)}… [cut]` });
    expect(await checking("printf 'x%.0s' $(seq 500) >&2; exit 1")).toEqual({ kind: "failed", problem: `it exited with status 1: ${"x".repeat(500)}` });
    expect(await checking("sleep 5", { checkLimitMs: 100 })).toEqual({ kind: "failed", problem: "it was still running at its time limit and was stopped" });
    const missing = await checking("pwd", { cwd: "nowhere" });
    expect([missing.kind, missing.kind === "failed" && /^it could not be run: ENOENT\b/.test(missing.problem)]).toEqual(["failed", true]);
  });

  test("stopped from outside is stopped, not reported as a failure", async () => {
    const stop = new AbortController();
    stop.abort(new Error("shutting down"));
    let thrown: unknown;
    try {
      await checking("sleep 5", { signal: stop.signal });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeDefined();
  });
});

describe("the opening of an alarm's thread", () => {
  test("is worded by the character's texts", () => {
    const texts = Texts.from({ alarm_wake: "#{{id}} {{set}} {{note}}{{#if from}} from {{from}}{{/if}}{{#if output}} [{{output}}]{{/if}} for {{user}}" });
    expect(wakeOpener(texts, alarm(4, ISO, "Hi", { created_in: "lamp" }), { now: NOW, zone: "UTC", user: "Sam", output: "out" })).toBe("#4 Tuesday 2026-11-17 · 9:00 AM Hi from lamp [out] for Sam");
  });
});
