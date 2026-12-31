import { describe, expect, mock, spyOn, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { runReminderCheck } from "../src/autonomy/reminder_check.ts";
import { ReminderClock, wakeOpener, type ReminderClockDeps } from "../src/autonomy/reminder_clock.ts";
import { ConfigDuration } from "../src/config/duration.ts";
import type { LoadedConfig } from "../src/config/loader.ts";
import { emptyCatalog } from "../src/config/models.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { readReminders, upcoming, writeReminders, type ReminderRecord } from "../src/engine/reminders.ts";
import { writeProjects } from "../src/engine/projects.ts";
import type { ModelledThread, NewThread } from "../src/engine/threads.ts";
import type { WakeEnd, WakeStanding } from "../src/engine/wake_standing.ts";
import { shoreLog } from "../src/log.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { Texts } from "../src/texts/texts.ts";
import { characterWorkspace } from "../src/tools/character_workspace.ts";
import { selfLauncherDir } from "../src/tools/self_desk.ts";
import { required } from "../src/util/required.ts";
import { promptedAppConfig } from "./support/prompt_list.ts";
import { CAN_SWITCH_USERS, daemonCapabilities, ownUserAs, standInSetpriv } from "./support/stand_in_user.ts";
import { testTmp } from "./support/tmp.ts";

const NOW = Date.parse("2026-11-18T14:30:00.000Z");
const ISO = "2026-11-18T14:30:00.000Z";

function reminder(id: number, at: string, note: string, extra: Partial<ReminderRecord> = {}): ReminderRecord {
  return { id, at, note, created_at: "2026-11-17T09:00:00.000Z", created_by: "character", ...extra };
}

async function world(options: { enabled?: boolean; checkLimitMs?: number; user?: string } = {}) {
  const root = testTmp(`reminder-clock-${crypto.randomUUID()}`);
  const dirs = { config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache"), runtime: join(root, "run") };
  for (const dir of Object.values(dirs)) await mkdir(dir, { recursive: true });
  initializeDatabase(dirs.data);
  const app = promptedAppConfig();
  app.chat.display_name = "Sam";
  app.wakes.enabled = options.enabled ?? true;
  app.wakes.time_limit = ConfigDuration.fromSecs(90);
  app.tools.user = options.user;
  if (options.checkLimitMs !== undefined) app.wakes.check_time_limit = ConfigDuration.fromMillis(options.checkLimitMs);
  const config: LoadedConfig = { app, models: emptyCatalog(), providers: ProviderRegistry.empty(), dirs, rawTable: undefined };
  const workspace = characterWorkspace(config, "ada").dir;
  await mkdir(join(workspace, "garden"), { recursive: true });
  const taken: string[] = ["main"];
  const pause: { why: string | undefined } = { why: undefined };
  const seen = { gated: [] as ModelledThread[], made: [] as [string, NewThread][], woken: [] as [string, string, number][], agains: [] as boolean[], failed: [] as [string, string][], readied: [] as [string, string][], notices: [] as [string, string][], changed: [] as string[], asked: [] as string[] };
  const wrote: Record<string, string> = {};
  const archived = new Set<string>();
  const quiet = new Set<string>();
  const ends: Record<string, (WakeEnd | Error)[]> = {};
  const standings: Record<string, WakeStanding> = {};
  let during: ((thread: string) => void | Promise<void>) | undefined;
  const deps: ReminderClockDeps = {
    config: () => config,
    threads: () => taken.map((id) => ({ id, created_at: ISO, ...(archived.has(id) ? { archived: ISO } : {}), ...(quiet.has(id) ? { quiet: true as const } : {}) })),
    createThread: async (_character, id, made) => { taken.push(id); quiet.add(id); seen.made.push([id, made]); },
    paused: async (_character, thread) => { seen.gated.push(thread); return pause.why; },
    wake: async (_character, thread, text, limit, again) => {
      seen.woken.push([thread, text, limit]);
      seen.agains.push(again);
      await during?.(thread);
      const end = ends[thread]?.shift() ?? { kind: "over" };
      if (end instanceof Error) throw end;
      return end;
    },
    failed: (_character, thread, why) => { seen.failed.push([thread, why]); },
    ready: async (_character, thread, opener) => { seen.readied.push([thread, opener]); return standings[thread] ?? "unanswered"; },
    standing: async (_character, thread) => standings[thread] ?? "unanswered",
    wrote: async (_character, thread) => { seen.asked.push(thread); return wrote[thread]; },
    notice: async (_character, thread, text) => { quiet.delete(thread); seen.notices.push([thread, text]); },
    changed: (_character, thread) => { seen.changed.push(thread ?? "the list"); },
    env: {},
    zone: () => "UTC",
    now: () => NOW + 30_000,
  };
  return {
    config, dirs, workspace, seen, taken, wrote, deps, archived, quiet, standings, pause,
    clock: new ReminderClock(deps),
    endWith: (thread: string, ...given: (WakeEnd | Error)[]) => { ends[thread] = given; },
    whileWaking: (act: (thread: string) => void | Promise<void>) => { during = act; },
    shown: () => upcoming(readReminders(dirs.data, "ada")).map((each) => each.id),
    reminders: (reminders: ReminderRecord[]) => { writeReminders(dirs.data, "ada", { version: 1, next_id: 50, reminders }); },
    left: () => readReminders(dirs.data, "ada").reminders,
  };
}

const opening = (lines: { id: number; every?: string; from?: string; set?: string; changed?: string; note: string; output?: string; project?: string; check?: string; failed?: string; late?: string }) => [
  `[Reminder #${String(lines.id)} for Wednesday 2026-11-18 · 2:30 PM (set ${lines.set ?? "Tuesday 2026-11-17 · 9:00 AM"}${lines.from === undefined ? "" : ` in "${lines.from}"`}${lines.every === undefined ? "" : `, repeating every ${lines.every}`}${lines.changed === undefined ? "" : `, changed ${lines.changed}`}).${lines.late === undefined ? "" : ` ${lines.late}`}${lines.failed === undefined ? " Note:]" : "]"}`,
  ...(lines.failed === undefined ? [] : ["", `[Check command \`${lines.check ?? ""}\` failed: ${lines.failed}`, "The note was written before the check ran, so what it says may not have happened. Note:]"]),
  "",
  lines.note,
  ...(lines.output === undefined ? [] : ["", "[Check command output:]", lines.output]),
  "",
  `[This is a new wake thread${lines.project === undefined ? "" : ` in project "${lines.project}"`}, not a message from Sam. Replies mark it unread for Sam; an empty wake stays hidden unless Sam looks for it.]`,
].join("\n");

describe("a reminder going off", () => {
  test("opens a thread named from its note, made by the character and labelled from what it writes, and wakes the character there with the reminder's note, for the wake's time limit", async () => {
    const w = await world();
    w.reminders([reminder(1, "2026-11-18T14:00:00.000Z", "Water the plants on the balcony please"), reminder(2, "2026-11-18T14:30:00.001Z", "Not yet.")]);
    w.wrote["water-the-plants-on-the"] = "Watered.";
    await w.clock.ring("ada", NOW);
    expect(w.seen.made).toEqual([["water-the-plants-on-the", {
      auto_label: true, created_by: "character", wake: { reminder: 1, note: "Water the plants on the balcony please", at: ISO, set: "2026-11-17T09:00:00.000Z" },
    }]]);
    expect(w.seen.woken).toEqual([["water-the-plants-on-the", opening({ id: 1, note: "Water the plants on the balcony please" }), 90_000]]);
    expect([w.seen.asked, w.seen.notices, w.seen.changed]).toEqual([["water-the-plants-on-the"], [["water-the-plants-on-the", "Watered."]], ["the list", "water-the-plants-on-the", "water-the-plants-on-the"]]);
    expect(w.left().map((each) => each.id)).toEqual([2]);
  });

  test("says its times on the clock of the zone given", async () => {
    const w = await world();
    w.reminders([reminder(1, "2026-11-18T14:00:00.000Z", "Water")]);
    await new ReminderClock({ ...w.deps, zone: () => "America/New_York" }).ring("ada", NOW);
    expect(w.seen.woken[0]?.[1]).toStartWith("[Reminder #1 for Wednesday 2026-11-18 · 9:30 AM (set Tuesday 2026-11-17 · 4:00 AM)");
  });

  test("that was changed says when, and that the user changed it when they did", async () => {
    const w = await world();
    w.reminders([
      reminder(1, "2026-11-18T14:00:00.000Z", "Water", { changed_at: "2026-11-17T21:00:00.000Z", changed_by: "user" }),
      reminder(2, "2026-11-18T14:10:00.000Z", "Sweep", { changed_at: "2026-11-17T21:00:00.000Z", changed_by: "character" }),
    ]);
    await w.clock.ring("ada", NOW);
    expect(w.seen.woken.map(([, text]) => text)).toEqual([
      opening({ id: 1, note: "Water", changed: "Tuesday 2026-11-17 · 9:00 PM by Sam" }),
      opening({ id: 2, note: "Sweep", changed: "Tuesday 2026-11-17 · 9:00 PM" }),
    ]);
  });

  test("in a live project opens its thread in the project and says so, and in an archived one leaves the project out", async () => {
    const w = await world();
    writeProjects(w.dirs.data, "ada", { version: 1, projects: [
      { id: "garden", name: "Garden", created_at: ISO, created_by: "user", history: [] },
      { id: "old", name: "Old", created_at: ISO, created_by: "user", archived: ISO, history: [] },
    ] });
    w.reminders([
      reminder(1, "2026-11-18T09:00:00.000Z", "Water", { project: "garden", every: "1d", created_in: "main" }),
      reminder(2, "2026-11-18T10:00:00.000Z", "Sweep", { project: "old", created_at: "last week" }),
      reminder(3, "2026-11-18T11:00:00.000Z", "Dust", { project: "ghost" }),
    ]);
    await w.clock.ring("ada", NOW);
    expect(w.seen.made.map(([id, options]) => [id, options.project, options.wake])).toEqual([
      ["water", "garden", { reminder: 1, note: "Water", at: ISO, set: "2026-11-17T09:00:00.000Z", every: "1d", from: "main" }],
      ["sweep", undefined, { reminder: 2, note: "Sweep", at: ISO, set: "last week" }],
      ["dust", undefined, { reminder: 3, note: "Dust", at: ISO, set: "2026-11-17T09:00:00.000Z" }],
    ]);
    expect(w.seen.woken.map(([, text]) => text)).toEqual([
      opening({ id: 1, from: "main", every: "1d", note: "Water", project: "Garden" }),
      opening({ id: 2, set: "last week", note: "Sweep" }),
      opening({ id: 3, note: "Dust" }),
    ]);
    expect(w.left()).toEqual([reminder(1, "2026-11-19T09:00:00.000Z", "Water", { project: "garden", every: "1d", created_in: "main" })]);
  });

  test("names its thread apart from the threads there are, and one that wrote nothing is not marked new", async () => {
    const w = await world();
    w.taken.push("water");
    w.reminders([reminder(1, ISO, "Water")]);
    await w.clock.ring("ada", NOW);
    expect([w.seen.made.map(([id]) => id), w.seen.asked, w.seen.notices, w.seen.changed]).toEqual([["water-2"], ["water-2"], [], ["the list", "water-2"]]);
  });

  test("again and again, whose wake fails, still looks for what was written, logs why, goes off next at its usual time, and doesn't stop the next reminder", async () => {
    const w = await world();
    const logged = spyOn(shoreLog, "error").mockImplementation(() => {});
    try {
      w.reminders([reminder(1, "2026-11-18T09:00:00.000Z", "First", { every: "1d" }), reminder(2, "2026-11-18T10:00:00.000Z", "Second")]);
      w.endWith("first", new Error("the model fell over"));
      w.wrote["first"] = "Half a thought.";
      await w.clock.ring("ada", NOW);
      expect([w.seen.woken.map(([thread]) => thread), w.seen.notices, w.left()]).toEqual([["first", "second"], [["first", "Half a thought."]], [reminder(1, "2026-11-19T09:00:00.000Z", "First", { every: "1d" })]]);
      expect(logged.mock.calls.map(([line]) => String(line))).toEqual(["shore: reminder 1 for ada failed: Error: the model fell over"]);
      expect(w.seen.agains, "each is a first try").toEqual([false, false]);
    } finally {
      logged.mockRestore();
    }
  });

  test("again and again, whose wake fails or runs out of time, says so in the log under its number, and the user is told of one that ran out before the character had done anything", async () => {
    const why = "Timed out before the character responded";
    const logged = spyOn(shoreLog, "error").mockImplementation(() => {});
    try {
      const rows: [WakeEnd, WakeStanding, string[], [string, string][]][] = [
        [{ kind: "failed", problem: "no internet" }, "unanswered", ["shore: reminder 1 for ada failed: no internet"], []],
        [{ kind: "out_of_time" }, "unanswered", [`shore: reminder 1 for ada failed: ${why}`], [["water", why]]],
        [{ kind: "out_of_time" }, "cut_off", [], []],
        [{ kind: "over" }, "answered", [], []],
      ];
      for (const [end, standing, lines, told] of rows) {
        logged.mockClear();
        const w = await world();
        w.reminders([reminder(1, "2026-11-18T09:00:00.000Z", "Water", { every: "1d" })]);
        w.endWith("water", end);
        w.standings["water"] = standing;
        await w.clock.ring("ada", NOW);
        expect([end, standing, logged.mock.calls.map(([said]) => String(said)), w.seen.failed]).toEqual([end, standing, lines, told]);
        expect(w.left()).toEqual([reminder(1, "2026-11-19T09:00:00.000Z", "Water", { every: "1d" })]);
      }
    } finally {
      logged.mockRestore();
    }
  });

  test("that was cancelled, or moved to later, while an earlier reminder's wake ran wakes no one, whether it goes off once or again", async () => {
    const w = await world();
    const kept = reminder(1, "2026-11-18T09:00:00.000Z", "First", { every: "1d" });
    const later = [reminder(4, "2026-11-18T18:00:00.000Z", "Moved", { every: "1h" }), reminder(5, "2026-11-18T18:00:00.000Z", "Moved once")];
    w.reminders([kept, ...["Cancelled", "Cancelled once", "Moved", "Moved once"].map((note, index) => reminder(index + 2, "2026-11-18T10:00:00.000Z", note, index % 2 === 0 ? { every: "1h" } : {}))]);
    w.whileWaking(() => { w.reminders([{ ...kept, at: "2026-11-19T09:00:00.000Z" }, ...later]); });
    await w.clock.ring("ada", NOW);
    expect([w.seen.woken.map(([thread]) => thread), w.left().slice(1)]).toEqual([["first"], later]);
  });

  test("that is cancelled while its check runs, or while Shore looks whether wakes are paused, wakes no one, whether it goes off once or again", async () => {
    for (const every of [{}, { every: "1h" }]) {
      const w = await world();
      const gate = w.deps.paused;
      w.deps.paused = async (character, thread) => { w.reminders([]); return await gate(character, thread); };
      w.reminders([reminder(1, ISO, "Water", every)]);
      await w.clock.ring("ada", NOW);
      expect([w.seen.gated.length, w.seen.made, w.seen.woken, w.left()]).toEqual([1, [], [], []]);
    }
  });

  test("does nothing while wakes are off", async () => {
    const w = await world({ enabled: false });
    w.reminders([reminder(1, ISO, "Water")]);
    await w.clock.ring("ada", NOW);
    expect([w.seen.made, w.seen.changed, w.left().length]).toEqual([[], [], 1]);
  });
});

describe("a reminder that goes off once", () => {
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
      w.reminders([reminder(1, ISO, "Water"), reminder(2, iso(later(90)), "Later")]);
      w.endWith("water", FAILED);
      const during: number[][] = [];
      w.whileWaking(() => { during.push(w.shown(), w.left().map((each) => each.id)); });
      await w.clock.ring("ada", NOW);
      expect(during, "kept on disk the whole time, so a crash doesn't lose it").toEqual([[2], [1, 2]]);
      expect(w.shown()).toEqual([1, 2]);
      expect(w.left()[0]).toEqual(reminder(1, iso(NOW + 90_000), "Water", { waking: { thread: "water", rang: ISO, tries: 1, failed: { at: iso(NOW + 30_000), text: "no internet" } } }));
      expect([w.seen.changed, w.seen.agains, logged()]).toEqual([["the list", "water", "the list"], [false], [`shore: reminder 1 for ada failed: no internet; retrying at ${iso(NOW + 90_000)}`]]);
    });
  });

  test("is tried again in its thread without its check running again, its opening reworded to say it is late and why, and is gone once a wake goes through", async () => {
    await quietly(async () => {
      const w = await world();
      w.reminders([reminder(1, ISO, "Water", { check: "echo ran >> runs; cat runs" })]);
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
        ["water", opening({ ...opened, late: "It is now Wednesday 2026-11-18 · 2:32 PM; waking you failed until now (no internet)." })],
        ["water", opening({ ...opened, late: "It is now Wednesday 2026-11-18 · 2:40 PM; waking you failed until now (still none)." })],
      ]);
      expect([w.seen.agains, w.left()]).toEqual([[false, true, true], []]);
    });
  });

  test("whose wake was cut off partway is woken to carry on, and only what it adds is passed on", async () => {
    await quietly(async () => {
      const w = await world();
      w.reminders([reminder(1, ISO, "Water")]);
      w.endWith("water", FAILED, FAILED);
      w.standings["water"] = "cut_off";
      w.wrote["water"] = "Looking.";
      await w.clock.ring("ada", NOW);
      await w.clock.ring("ada", later(2));
      w.whileWaking(() => { w.wrote["water"] = "Looking.\n\nWatered."; });
      await w.clock.ring("ada", later(10));
      expect(w.seen.woken.slice(1).map(([, text]) => text)).toEqual([
        "[You were cut off here before you had finished with reminder #1 (no internet). It's Wednesday 2026-11-18 · 2:32 PM, and you've been woken again. Carry on from where you stopped.]",
        "[You were cut off here before you had finished with reminder #1 (no internet). It's Wednesday 2026-11-18 · 2:40 PM, and you've been woken again. Carry on from where you stopped.]",
      ]);
      expect([w.seen.notices, w.left()]).toEqual([[["water", "Looking."], ["water", "Watered."]], []]);
    });
  });

  test("whose thread no longer starts with what was passed on has all of it passed on again, and nothing when it is empty", async () => {
    await quietly(async () => {
      for (const [now, notices] of [["Watered.", [["water", "Looking."], ["water", "Watered."]]], [undefined, [["water", "Looking."]]]] as const) {
        const w = await world();
        w.reminders([reminder(1, ISO, "Water")]);
        w.endWith("water", FAILED);
        w.wrote["water"] = "Looking.";
        await w.clock.ring("ada", NOW);
        w.whileWaking(() => { if (now === undefined) delete w.wrote["water"]; else w.wrote["water"] = now; });
        await w.clock.ring("ada", later(2));
        expect(w.seen.notices).toEqual(notices.map((each) => [...each]));
      }
    });
  });

  test("already answered in its thread isn't woken for again, and what was written there is passed on if it hadn't been", async () => {
    for (const untold of [true, false]) {
      const w = await world();
      w.taken.push("water");
      if (untold) w.quiet.add("water");
      w.standings["water"] = "answered";
      w.wrote["water"] = "Watered.";
      w.reminders([reminder(1, ISO, "Water", { waking: { thread: "water", rang: ISO, tries: 1, running: "a daemon that crashed" } })]);
      expect(w.shown(), "a wake that another run of Shore left unfinished is on the list").toEqual([1]);
      await w.clock.ring("ada", NOW);
      expect([w.seen.woken, w.seen.notices, w.left()]).toEqual([[], untold ? [["water", "Watered."]] : [], []]);
    }
  });

  test("whose thread was archived or deleted is opened again in a new one", async () => {
    await quietly(async () => {
      for (const lose of ["archive", "delete"] as const) {
        const w = await world();
        w.reminders([reminder(1, ISO, "Water")]);
        w.endWith("water", FAILED);
        await w.clock.ring("ada", NOW);
        if (lose === "archive") w.archived.add("water");
        else w.taken.splice(w.taken.indexOf("water"), 1);
        await w.clock.ring("ada", later(2));
        const thread = lose === "archive" ? "water-2" : "water";
        expect([w.seen.made.at(-1)?.[0], w.seen.woken.at(-1)?.slice(0, 2), w.seen.readied, w.left()]).toEqual([
          thread, [thread, opening({ id: 1, note: "Water", late: "It is now Wednesday 2026-11-18 · 2:32 PM; waking you failed until now (no internet)." })], [], [],
        ]);
      }
    });
  });

  test("waits longer after each failure and stops retrying after 5 failures", async () => {
    await quietly(async (logged) => {
      const w = await world();
      w.reminders([reminder(1, ISO, "Water")]);
      w.endWith("water", ...Array.from({ length: 6 }, () => FAILED));
      const waits: number[] = [];
      for (let n = 0; n < 4; n += 1) {
        await w.clock.ring("ada", later(n * 100));
        waits.push((Date.parse(w.left()[0]?.at ?? "") - NOW - 30_000) / 60_000);
      }
      expect(waits).toEqual([1, 2, 4, 8]);
      w.seen.changed.length = 0;
      await w.clock.ring("ada", later(400));
      expect(w.left()).toEqual([]);
      expect(w.seen.changed, "the list is said to have changed when it starts and when it gives up").toEqual(["the list", "the list"]);
      expect(logged().slice(4)).toEqual(["shore: reminder 1 for ada failed 5 times (no internet); stopping retries"]);
    });
  });

  test("isn't retried after a safeguard block", async () => {
    await quietly(async () => {
      const w = await world();
      w.reminders([reminder(1, ISO, "Water")]);
      w.endWith("water", { kind: "failed", problem: "API Error: Opus 5.6's safeguards flagged this message." });
      await w.clock.ring("ada", NOW);
      expect(w.left()).toEqual([]);
      await w.clock.ring("ada", later(10));
      expect(w.seen.woken).toHaveLength(1);
    });
  });

  test("stopped at the wake's time limit is done with once the character had got anywhere, and kept when it hadn't, which the user is told of the first time", async () => {
    const why = "Timed out before the character responded";
    await quietly(async () => {
      for (const [standing, left] of [["unopened", 1], ["unanswered", 1], ["cut_off", 0], ["answered", 0]] as const) {
        const w = await world();
        w.reminders([reminder(1, ISO, "Water")]);
        w.endWith("water", { kind: "out_of_time" }, { kind: "out_of_time" });
        w.standings["water"] = standing;
        await w.clock.ring("ada", NOW);
        expect([standing, w.left().length, w.left()[0]?.waking?.failed?.text]).toEqual([standing, left, left === 0 ? undefined : why]);
        await w.clock.ring("ada", later(2));
        expect([standing, w.seen.agains, w.seen.failed]).toEqual([standing, left === 0 ? [false] : [false, true], left === 0 ? [] : [["water", why]]]);
      }
    });
  });

  test("and was made to repeat while it was being tried again finishes that, and is back on the list for its next time", async () => {
    const w = await world();
    w.taken.push("water");
    w.reminders([reminder(1, ISO, "Water", { every: "1h", waking: { thread: "water", rang: ISO, tries: 1, failed: { at: ISO, text: "no internet" } } })]);
    await w.clock.ring("ada", NOW);
    expect([w.seen.woken.map(([thread]) => thread), w.left(), w.shown(), w.seen.changed]).toEqual([["water"], [reminder(1, "2026-11-18T15:32:00.000Z", "Water", { every: "1h" })], [1], ["the list", "the list"]]);
  });

  test("cancelled while its wake runs stays cancelled when that fails, and one cancelled while an earlier reminder rang isn't woken for", async () => {
    await quietly(async () => {
      const w = await world();
      w.reminders([reminder(1, ISO, "Water"), reminder(2, ISO, "Sweep")]);
      w.endWith("water", FAILED);
      w.whileWaking(() => { w.reminders([]); });
      await w.clock.ring("ada", NOW);
      expect([w.seen.woken.map(([thread]) => thread), w.left()]).toEqual([["water"], []]);
    });
  });

  test("keeps only the start of a long reason for failing", async () => {
    await quietly(async () => {
      const w = await world();
      w.reminders([reminder(1, ISO, "Water")]);
      w.endWith("water", { kind: "failed", problem: `\n${"x".repeat(501)}` });
      await w.clock.ring("ada", NOW);
      expect(w.left()[0]?.waking?.failed?.text).toBe(`${"x".repeat(500)}… [truncated]`);
    });
  });
});

describe("a reminder that comes due while wakes are paused", () => {
  const FULL = "Claude 5-hour limit is at 100% (limit 100%, background work paused); resets 2026-11-18 5:00 PM";
  const later = (minutes: number) => NOW + minutes * 60_000;

  test("that goes off once waits on the list, with why and without a thread, until they no longer are, and then wakes the character, saying it is late and why", async () => {
    const w = await world();
    const set = reminder(1, "2026-11-18T14:29:55.000Z", "Water");
    w.reminders([set]);
    w.pause.why = FULL;
    await w.clock.ring("ada", NOW);
    const waiting = { ...set, waking: { rang: ISO, tries: 0, paused: FULL } };
    expect([w.left(), w.shown(), w.seen.made, w.seen.woken, w.seen.changed]).toEqual([[waiting], [1], [], [], ["the list"]]);
    for (const minutes of [1, 30, 149]) await w.clock.ring("ada", later(minutes));
    expect([w.left(), w.seen.changed], "it is asked about again without anyone being told of it").toEqual([[waiting], ["the list"]]);
    w.pause.why = undefined;
    await w.clock.ring("ada", later(150));
    expect(w.seen.woken).toEqual([["water", opening({ id: 1, note: "Water", late: `It is now Wednesday 2026-11-18 · 5:00 PM; waking you failed until now (${FULL}).` }), 90_000]]);
    expect([w.seen.made.map(([, made]) => made.wake?.at), w.seen.agains, w.left()]).toEqual([["2026-11-18T17:00:00.000Z"], [false], []]);
  });

  test("again and again waits too, wakes the character once however often it would have gone off, saying it is late and why, and goes off next at its usual time", async () => {
    const w = await world();
    const set = reminder(1, "2026-11-18T14:00:00.000Z", "Water", { every: "1h" });
    w.reminders([set]);
    w.pause.why = FULL;
    for (const minutes of [0, 60, 120]) await w.clock.ring("ada", later(minutes));
    expect([w.left(), w.seen.made, w.seen.woken, w.seen.changed]).toEqual([[{ ...set, waking: { rang: ISO, tries: 0, paused: FULL } }], [], [], ["the list"]]);
    w.pause.why = undefined;
    await w.clock.ring("ada", later(150));
    await w.clock.ring("ada", later(150));
    expect(w.seen.woken.map(([thread, text]) => [thread, text])).toEqual([["water", opening({ id: 1, every: "1h", note: "Water", late: `It is now Wednesday 2026-11-18 · 5:00 PM; waking you failed until now (${FULL}).` })]]);
    expect([w.left(), w.seen.agains, w.seen.changed.slice(1, 3)]).toEqual([[{ ...set, at: "2026-11-18T18:00:00.000Z" }], [false], ["the list", "water"]]);
    expect(w.seen.made.map(([, made]) => made.wake?.at)).toEqual(["2026-11-18T17:00:00.000Z"]);
  });

  test("has its check run, waits only when that calls for a wake, and isn't checked again before the character has woken with what it printed", async () => {
    const w = await world();
    const runs = join(w.workspace, "runs");
    const counted = `echo "$SHORE_REMINDER" >> ${runs}; grep -c "$SHORE_REMINDER" ${runs}`;
    w.reminders([
      reminder(1, "2026-11-18T14:00:00.000Z", "Quiet", { every: "1h", check: `echo 1 >> ${runs}` }),
      reminder(2, "2026-11-18T14:00:00.000Z", "Prints", { every: "1h", check: counted }),
      reminder(3, "2026-11-18T14:00:00.000Z", "Prints once", { check: counted }),
      reminder(4, "2026-11-18T14:00:00.000Z", "Fails", { every: "1h", check: "exit 3" }),
      reminder(5, "2026-11-18T14:00:00.000Z", "Fails once", { check: "exit 3" }),
    ]);
    w.pause.why = FULL;
    await w.clock.ring("ada", NOW);
    await w.clock.ring("ada", later(5));
    expect((await readFile(runs, "utf8")).split("\n")).toEqual(["1", "2", "3", ""]);
    expect(w.left().map(({ id, at, failed, waking }) => [id, at, failed?.text, waking])).toEqual([
      [1, "2026-11-18T15:00:00.000Z", undefined, undefined],
      [2, "2026-11-18T14:00:00.000Z", undefined, { rang: ISO, tries: 0, output: "1", paused: FULL }],
      [3, "2026-11-18T14:00:00.000Z", undefined, { rang: ISO, tries: 0, output: "1", paused: FULL }],
      [4, "2026-11-18T15:00:00.000Z", "exited with status 3", undefined],
      [5, "2026-11-18T14:00:00.000Z", undefined, { rang: ISO, tries: 0, check_failed: "exited with status 3", paused: FULL }],
    ]);
    w.pause.why = undefined;
    await w.clock.ring("ada", later(10));
    const late = `It is now Wednesday 2026-11-18 · 2:40 PM; waking you failed until now (${FULL}).`;
    expect(w.seen.woken.map(([, text]) => text)).toEqual([
      opening({ id: 2, every: "1h", note: "Prints", output: "1", late }),
      opening({ id: 3, note: "Prints once", output: "1", late }),
      opening({ id: 5, note: "Fails once", check: "exit 3", failed: "exited with status 3", late }),
    ]);
    await w.clock.ring("ada", later(30));
    expect(w.seen.woken.at(-1)?.[1], "its check runs again at its next time").toContain("[Check command output:]\n2\n");
  });

  test("and whose wake had failed waits without using up a try, and is then tried again in its thread", async () => {
    const logged = spyOn(shoreLog, "error").mockImplementation(() => {});
    try {
      const w = await world();
      w.reminders([reminder(1, ISO, "Water")]);
      w.endWith("water", { kind: "failed", problem: "no internet" }, { kind: "failed", problem: "still none" });
      await w.clock.ring("ada", NOW);
      const failed = required(w.left()[0]);
      w.pause.why = FULL;
      for (let minutes = 2; minutes < 200; minutes += 1) await w.clock.ring("ada", later(minutes));
      expect(w.left()).toEqual([{ ...failed, waking: { ...required(failed.waking), paused: FULL } }]);
      w.pause.why = undefined;
      await w.clock.ring("ada", later(200));
      expect(w.seen.readied).toEqual([["water", opening({ id: 1, note: "Water", late: `It is now Wednesday 2026-11-18 · 5:50 PM; waking you failed until now (${FULL}).` })]]);
      expect([w.seen.agains, w.seen.made.length]).toEqual([[false, true], 1]);
      expect(w.left()[0]?.waking, "it failed again, and nothing says it is paused").toEqual({ thread: "water", rang: ISO, tries: 2, failed: { at: new Date(NOW + 30_000).toISOString(), text: "still none" } });
      w.standings["water"] = "cut_off";
      w.pause.why = FULL;
      await w.clock.ring("ada", later(300));
      w.pause.why = undefined;
      await w.clock.ring("ada", later(301));
      expect(w.seen.woken.at(-1)?.[1], "why it was cut off, not why it waited").toBe("[You were cut off here before you had finished with reminder #1 (still none). It's Wednesday 2026-11-18 · 7:31 PM, and you've been woken again. Carry on from where you stopped.]");
      expect(w.left()).toEqual([]);
    } finally {
      logged.mockRestore();
    }
  });

  test("says why it waits now, when that has changed", async () => {
    const w = await world();
    w.reminders([reminder(1, ISO, "Water")]);
    for (const why of [FULL, "budget \"daily\" is over its day limit ($5.02/$5.00); resets 2026-11-19 12:00 AM"]) {
      w.pause.why = why;
      await w.clock.ring("ada", later(1));
      expect(w.left()[0]?.waking?.paused).toBe(why);
    }
    expect(w.seen.changed).toEqual(["the list", "the list"]);
  });

  test("is judged by the thread it will be answered in: its own once it has one, or else a new one in its project if that is live", async () => {
    const w = await world();
    writeProjects(w.dirs.data, "ada", { version: 1, projects: [
      { id: "garden", name: "Garden", created_at: ISO, created_by: "user", history: [] },
      { id: "old", name: "Old", created_at: ISO, created_by: "user", archived: ISO, history: [] },
    ] });
    w.taken.push("sweep", "gone");
    w.archived.add("gone");
    w.reminders([
      reminder(1, ISO, "Water", { project: "garden" }),
      reminder(2, ISO, "Dust", { project: "old" }),
      reminder(3, ISO, "Sweep", { project: "garden", waking: { thread: "sweep", rang: ISO, tries: 1 } }),
      reminder(4, ISO, "Mop", { project: "garden", waking: { thread: "gone", rang: ISO, tries: 1 } }),
    ]);
    w.pause.why = FULL;
    await w.clock.ring("ada", NOW);
    expect(w.seen.gated).toEqual([{ project: "garden" }, {}, { id: "sweep", created_at: ISO }, { project: "garden" }] as ModelledThread[]);
    expect(w.left().map((each) => each.waking?.paused)).toEqual([FULL, FULL, FULL, FULL]);
  });

  test("doesn't wait when the character had already answered in its thread, since no wake is needed", async () => {
    const w = await world();
    w.taken.push("water");
    w.quiet.add("water");
    w.standings["water"] = "answered";
    w.wrote["water"] = "Watered.";
    w.reminders([reminder(1, ISO, "Water", { waking: { thread: "water", rang: ISO, tries: 1, running: "a daemon that crashed" } })]);
    w.pause.why = FULL;
    await w.clock.ring("ada", NOW);
    expect([w.seen.woken, w.seen.notices, w.left()]).toEqual([[], [["water", "Watered."]], []]);
  });
});

describe("a reminder with a check", () => {
  test("wakes the character only when the check prints something, which the opening shows, and a quiet check moves the reminder on without a thread", async () => {
    const w = await world();
    await writeFile(join(w.workspace, "garden", "dry"), "yes\n");
    w.reminders([
      reminder(1, "2026-11-18T09:00:00.000Z", "Water if dry", { check: "cat dry", cwd: "garden", every: "1h" }),
      reminder(2, "2026-11-18T10:00:00.000Z", "Quiet", { check: "true", every: "1d", failed: { at: ISO, text: "old" } }),
      reminder(3, "2026-11-18T11:00:00.000Z", "Says reminder", { check: "echo \"$SHORE_REMINDER in $(basename \"$PWD\")\"" }),
    ]);
    await w.clock.ring("ada", NOW);
    expect(w.seen.woken.map(([thread, text]) => [thread, text])).toEqual([
      ["water-if-dry", opening({ id: 1, every: "1h", note: "Water if dry", output: "yes" })],
      ["says-reminder", opening({ id: 3, note: "Says reminder", output: `3 in ${w.workspace.split("/").at(-1) ?? ""}` })],
    ]);
    expect(w.left()).toEqual([
      reminder(1, "2026-11-18T15:00:00.000Z", "Water if dry", { check: "cat dry", cwd: "garden", every: "1h" }),
      reminder(2, "2026-11-19T10:00:00.000Z", "Quiet", { check: "true", every: "1d" }),
    ]);
    expect(w.seen.changed).toEqual(["the list", "water-if-dry", "the list", "the list", "says-reminder"]);
  });

  test.skipIf(process.platform !== "linux")("has it run as the user the character's tools run as, in the folder chosen for it", async () => {
    try {
      const w = await world({ user: "ada-tools" });
      daemonCapabilities(CAN_SWITCH_USERS);
      const setpriv = standInSetpriv(join(w.dirs.runtime, "bin"));
      const user = ownUserAs("ada-tools", w.dirs.runtime);
      w.reminders([reminder(1, ISO, "Water if dry", { check: "basename \"$PWD\"", cwd: "garden" })]);
      await w.clock.ring("ada", NOW);
      expect(w.seen.woken.map(([, text]) => text)).toEqual([opening({ id: 1, note: "Water if dry", output: "garden" })]);
      expect(setpriv.runs().map((run) => run.args[0])).toEqual([`--reuid=${String(user.uid)}`]);
    } finally {
      mock.restore();
    }
  });

  test("that fails on a reminder that goes off once wakes the character, with the failure before the note, on every try", async () => {
    const logged = spyOn(shoreLog, "error").mockImplementation(() => {});
    try {
      const w = await world();
      const check = "echo no route >&2; exit 7";
      w.reminders([reminder(1, ISO, "The download is done, go tell Sam", { check })]);
      w.endWith("the-download-is-done-go", { kind: "failed", problem: "no internet" });
      await w.clock.ring("ada", NOW);
      const opened = { id: 1, note: "The download is done, go tell Sam", check, failed: "exited with status 7: no route" };
      expect(w.seen.woken.map(([, text]) => text)).toEqual([opening(opened)]);
      await w.clock.ring("ada", NOW + 120_000);
      expect(w.seen.readied.map(([, text]) => text)).toEqual([opening({ ...opened, late: "It is now Wednesday 2026-11-18 · 2:32 PM; waking you failed until now (no internet)." })]);
      expect(w.left()).toEqual([]);
    } finally {
      logged.mockRestore();
    }
  });

  test("that is quiet on a reminder that goes off once is the end of it", async () => {
    const w = await world();
    w.reminders([reminder(1, ISO, "Water", { check: "true" })]);
    await w.clock.ring("ada", NOW);
    expect([w.seen.made, w.seen.woken, w.seen.changed, w.left()]).toEqual([[], [], ["the list"], []]);
  });

  test("that fails on one that goes off again keeps why on the reminder and wakes no one", async () => {
    const w = await world();
    w.reminders([reminder(1, "2026-11-18T09:00:00.000Z", "Water", { check: "echo dry soil >&2; exit 3", every: "1d" })]);
    await w.clock.ring("ada", NOW);
    expect([w.seen.made, w.seen.changed, w.left()]).toEqual([[], ["the list"], [
      reminder(1, "2026-11-19T09:00:00.000Z", "Water", { check: "echo dry soil >&2; exit 3", every: "1d", failed: { at: ISO, text: "exited with status 3: dry soil" } }),
    ]]);
  });
});

describe("a check's run", () => {
  async function checking(command: string, options: { checkLimitMs?: number; cwd?: string; signal?: AbortSignal } = {}) {
    const w = await world(options.checkLimitMs === undefined ? {} : { checkLimitMs: options.checkLimitMs });
    return await runReminderCheck({ workspace: characterWorkspace(w.config, "ada"), character: "ada", reminder: 7, cwd: options.cwd, command, signal: options.signal });
  }

  test("is quiet when it prints nothing but space, and what it prints is trimmed and cut past two thousand characters", async () => {
    expect([await checking("printf '  \\n'"), await checking("printf '  ok  \\n'")]).toEqual([{ kind: "quiet" }, { kind: "printed", output: "ok" }]);
    expect(await checking("printf 'é%.0s' $(seq 2000)")).toEqual({ kind: "printed", output: "é".repeat(2000) });
    expect(await checking("printf 'é%.0s' $(seq 2001)")).toEqual({ kind: "printed", output: `${"é".repeat(2000)}… [truncated]` });
  });

  test("that fails says its status and what it said, cut past five hundred characters, and one that ran too long says so", async () => {
    expect(await checking("exit 4")).toEqual({ kind: "failed", problem: "exited with status 4" });
    expect(await checking("printf 'x%.0s' $(seq 501) >&2; exit 1")).toEqual({ kind: "failed", problem: `exited with status 1: ${"x".repeat(500)}… [truncated]` });
    expect(await checking("printf 'x%.0s' $(seq 500) >&2; exit 1")).toEqual({ kind: "failed", problem: `exited with status 1: ${"x".repeat(500)}` });
    expect(await checking("sleep 5", { checkLimitMs: 100 })).toEqual({ kind: "failed", problem: "timed out" });
    const missing = await checking("pwd", { cwd: "nowhere" });
    expect([missing.kind, missing.kind === "failed" && /^failed to run: ENOENT\b/.test(missing.problem)]).toEqual(["failed", true]);
  });

  test("has no turn of the character's to act for, so shore self fails in it", async () => {
    const launcher = selfLauncherDir(testTmp(`check-launcher-${crypto.randomUUID()}`));
    expect(await checking(`'${launcher}/shore' self project list`)).toEqual({ kind: "failed", problem: "exited with status 1: error: shore self can only be run inside a character command shell (SHORE_TURN is not set)" });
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

describe("the opening of a reminder's thread", () => {
  test("is worded by the character's texts", () => {
    const texts = Texts.from({ reminder_wake: "#{{id}} {{set}} {{note}}{{#if from}} from {{from}}{{/if}}{{#if output}} [{{output}}]{{/if}} for {{user}}" });
    expect(wakeOpener(texts, reminder(4, ISO, "Hi", { created_in: "lamp" }), { now: NOW, zone: "UTC", user: "Sam", output: "out" })).toBe("#4 Tuesday 2026-11-17 · 9:00 AM Hi from lamp [out] for Sam");
  });
});
