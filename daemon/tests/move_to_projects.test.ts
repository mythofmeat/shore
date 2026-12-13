import { describe, expect, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";

import { characterDataDir, characterThreadsIndex } from "../src/config/dirs.ts";
import { readAlarms } from "../src/engine/alarms.ts";
import { moveToProjects } from "../src/engine/move_to_projects.ts";
import { readProjects, withNewProject, writeProjects } from "../src/engine/projects.ts";
import { readThreadsIndex } from "../src/engine/threads.ts";
import * as threadsModule from "../src/engine/threads.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { readDocument, writeDocument } from "../src/storage/documents.ts";
import { testTmp } from "./support/tmp.ts";

const NOW = Date.parse("2026-11-21T10:00:00.000Z");
const ISO = "2026-11-21T10:00:00.000Z";
const MADE = "2026-10-01T00:00:00.000Z";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

async function place(files: Record<string, unknown>): Promise<{ data: string; dir: string; file: (name: string) => string | undefined }> {
  const data = await mkdtemp(testTmp("move-to-projects-"));
  initializeDatabase(data);
  const dir = characterDataDir(data, "ada");
  for (const [name, value] of Object.entries(files)) writeDocument(name === "threads.json" ? characterThreadsIndex(data, "ada") : join(dir, name), typeof value === "string" ? value : JSON.stringify(value));
  return { data, dir, file: (name) => readDocument(join(dir, name)) };
}

const thread = (id: string, extra: Record<string, unknown> = {}) => ({ id, created_at: MADE, compaction: true, ...extra });

describe("moving a character's threads to projects and alarms", () => {
  test("leaves a character with no thread list, one it can't read, or one already moved alone", async () => {
    expect(await moveToProjects((await place({})).data, "ada", NOW)).toBeUndefined();
    expect(await moveToProjects((await place({ "threads.json": "{ nope" })).data, "ada", NOW)).toBeUndefined();
    expect(await moveToProjects((await place({ "threads.json": { version: 1, home: "main", threads: "main" } })).data, "ada", NOW)).toBeUndefined();
    const moved = await place({ "threads.json": { version: 1, home: "main", threads: [thread("main", { pinned: MADE })] } });
    expect([await moveToProjects(moved.data, "ada", NOW), moved.file("retired/threads.json")]).toEqual([undefined, undefined]);
  });

  test("gives each thread with a purpose or files a project of its own, archived with the thread or while it was on hold, and pins the favourites and the home thread", async () => {
    const w = await place({ "threads.json": {
      version: 1, home: "main", wakes: "wakes", asked: "asked", heartbeat: "beat",
      threads: [
        thread("main"),
        thread("story", { label: "Story", purpose: "  Write a story.  ", pins: ["a.md", "!date"], favorite: "2026-10-05T00:00:00.000Z", tags: ["x"], locked: true, schedule: "s", from_schedule: "t" }),
        thread("tale", { label: "Story", purpose: "Another." }),
        thread("held", { on_hold: true }),
        thread("paused", { on_hold: true, purpose: "Later." }),
        thread("feedy", { feed: true }),
        thread("wakes"),
        thread("asked"),
        thread("gone", { archived: MADE, favorite: MADE, pins: ["b.md"] }),
        thread("mine", { created_by: "character", purpose: "Mine." }),
        thread("bad", { pins: ["../out.md"] }),
        thread("blank", { purpose: "   " }),
      ],
    } });
    const moved = await moveToProjects(w.data, "ada", NOW);
    expect(moved).toEqual({ projects: 5, archived: ["held", "feedy", "wakes", "asked"], alarms: 0, skipped: [] });
    expect(readProjects(w.data, "ada").projects.map((project) => [project.id, project.name, project.instructions, project.files, project.created_by, project.archived])).toEqual([
      ["story", "Story", "Write a story.", ["a.md", "!date"], "user", undefined],
      ["story-2", "Story (2)", "Another.", undefined, "user", undefined],
      ["paused", "paused", "Later.", undefined, "user", ISO],
      ["gone", "gone", undefined, ["b.md"], "user", ISO],
      ["mine", "mine", "Mine.", undefined, "character", undefined],
    ]);
    const threads = (await readThreadsIndex(w.data, "ada"))?.threads ?? [];
    expect(threads.map((each) => [each.id, each.project, each.pinned, each.archived === undefined ? undefined : "archived"])).toEqual([
      ["main", undefined, ISO, undefined],
      ["story", "story", "2026-10-05T00:00:00.000Z", undefined],
      ["tale", "story-2", undefined, undefined],
      ["held", undefined, undefined, "archived"],
      ["paused", "paused", undefined, undefined],
      ["feedy", undefined, undefined, "archived"],
      ["wakes", undefined, undefined, "archived"],
      ["asked", undefined, undefined, "archived"],
      ["gone", "gone", undefined, "archived"],
      ["mine", "mine", undefined, undefined],
      ["bad", undefined, undefined, undefined],
      ["blank", undefined, undefined, undefined],
    ]);
    expect(threads.flatMap((each) => Object.keys(each)).filter((key) => ["purpose", "pins", "tags", "on_hold", "favorite", "locked", "feed", "schedule", "from_schedule"].includes(key))).toEqual([]);
    const index = JSON.parse(readDocument(characterThreadsIndex(w.data, "ada")) ?? "{}") as Record<string, unknown>;
    expect([index["wakes"], index["asked"], index["heartbeat"], index["home"]]).toEqual([undefined, undefined, undefined, "main"]);
    const kept = JSON.parse(w.file("retired/threads.json") ?? "{}") as { wakes?: string; heartbeat?: string; threads: { id: string; purpose?: string }[] };
    expect([kept.wakes, kept.heartbeat, kept.threads.find((each) => each.id === "story")?.purpose]).toEqual(["wakes", "beat", "  Write a story.  "]);
    expect(await moveToProjects(w.data, "ada", NOW), "once moved, it isn't moved again").toBeUndefined();
  });

  test("keeps a home thread's own pin, names a project apart from those there are, and brings back threads that were sealed away", async () => {
    const w = await place({
      "threads.json": { version: 1, home: "main", threads: [thread("main", { favorite: "2026-10-03T00:00:00.000Z" }), thread("lamp", { label: "Lamp", purpose: "Light." })] },
      "sealed.json": [{ id: "secret", label: "Secret", created_at: MADE }, { id: "main" }, { id: 3 }, { id: "bare", label: 4 }],
    });
    writeProjects(w.data, "ada", withNewProject({ version: 1, projects: [] }, { name: "lamp", by: "user" }, MADE).index);
    expect(await moveToProjects(w.data, "ada", NOW)).toEqual({ projects: 2, archived: [], alarms: 0, skipped: [] });
    expect(readProjects(w.data, "ada").projects.map((project) => [project.id, project.name])).toEqual([["lamp", "lamp"], ["lamp-2", "Lamp (2)"]]);
    expect((await readThreadsIndex(w.data, "ada"))?.threads).toEqual([
      { id: "main", created_at: MADE, compaction: true, pinned: "2026-10-03T00:00:00.000Z" },
      { id: "lamp", label: "Lamp", created_at: MADE, compaction: true, project: "lamp-2" },
      { id: "secret", label: "Secret", created_at: MADE, created_by: "character", compaction: false },
      { id: "bare", created_at: new Date(0).toISOString(), created_by: "character", compaction: false },
    ]);
    expect([existsSync(join(w.dir, "sealed.json")), w.file("retired/sealed.json") !== undefined]).toEqual([false, true]);
  });

  test("moves a list whose only old mark is its wakes or its asked thread, keeps it as it was written, names a third project apart, brings back a lone sealed thread, and leaves a thread it can't archive, saying so", async () => {
    const raw = { version: 1, home: "main", wakes: "woken", threads: [thread("main"), thread("woken"), thread("a", { label: "Story", purpose: "One." }), thread("b", { label: "Story", purpose: "Two." }), thread("c", { label: "Story", purpose: "Three." })] };
    const w = await place({ "threads.json": raw, "sealed.json": [{ id: "secret", created_at: MADE }] });
    const archiving = spyOn(threadsModule, "archiveThread").mockImplementation(async () => { await Promise.resolve(); throw new Error("the thread is busy"); });
    try {
      expect(await moveToProjects(w.data, "ada", NOW)).toEqual({ projects: 3, archived: ["woken"], alarms: 0, skipped: ["woken"] });
    } finally { archiving.mockRestore(); }
    expect(w.file("retired/threads.json")).toBe(`${JSON.stringify(raw, null, 2)}\n`);
    expect(readProjects(w.data, "ada").projects.map((project) => project.name)).toEqual(["Story", "Story (2)", "Story (3)"]);
    expect((await readThreadsIndex(w.data, "ada"))?.threads.map((each) => each.id)).toEqual(["main", "woken", "a", "b", "c", "secret"]);
    const asked = await place({ "threads.json": { version: 1, home: "main", asked: "asked", threads: [thread("main"), thread("asked")] } });
    expect(await moveToProjects(asked.data, "ada", NOW)).toEqual({ projects: 0, archived: ["asked"], alarms: 0, skipped: [] });
  });

  test("turns each repeating schedule into an alarm, a check that never woke into one that keeps quiet, and a wake asked for into a one-off alarm, and puts the old files away", async () => {
    const w = await place({
      "threads.json": { version: 1, home: "main", threads: [thread("main", { pinned: MADE })] },
      "triggers.json": { last: {
        daily: { name: "daily", folder: "garden", when: { kind: "every", everyMs: DAY }, text: "  Water the plants.  ", check: "  test -f dry  " },
        quiet: { name: "quiet", when: { kind: "every", everyMs: 2 * HOUR }, wakes: false, check: "./look.sh" },
        weekly: { name: "weekly", when: { kind: "every", everyMs: 14 * DAY } },
        halves: { name: "halves", when: { kind: "every", everyMs: 90 * 60_000 }, text: "" },
        unnamed: { when: { kind: "every", everyMs: 60_000 } },
        monday: { name: "monday", when: { kind: "weekly", weekdays: [1], minute: 540 }, text: "Mondays" },
        odd: { name: "odd", when: { kind: "every", everyMs: 1500 }, text: "Odd" },
        mute: { name: "mute", when: { kind: "every", everyMs: HOUR }, wakes: false, check: "   " },
      } },
      "asked_wakes.json": { waiting: [{ text: "  Remind me.  ", from: "story", at: NOW + HOUR }, { text: "   " }, { text: "Now.", at: "soon", from: 3 }, { at: NOW }] },
      "push.json": "{}",
      "feed_responses.json": "{}",
      "wakes.jsonl": "",
    });
    const moved = await moveToProjects(w.data, "ada", NOW);
    expect(moved).toEqual({ projects: 0, archived: [], alarms: 7, skipped: ["monday", "odd", "mute"] });
    const at = (ms: number) => new Date(NOW + ms).toISOString();
    const made = { created_at: ISO, created_by: "character" as const };
    expect(readAlarms(w.data, "ada")).toEqual({ version: 1, next_id: 8, alarms: [
      { id: 1, at: at(DAY), every: "1d", note: "Water the plants.", check: "test -f dry", cwd: "garden", ...made },
      { id: 2, at: at(2 * HOUR), every: "2h", note: "quiet", check: "./look.sh > /dev/null", ...made },
      { id: 3, at: at(14 * DAY), every: "2w", note: "weekly", ...made },
      { id: 4, at: at(90 * 60_000), every: "90m", note: "halves", ...made },
      { id: 5, at: at(60_000), every: "1m", note: "schedule", ...made },
      { id: 6, at: at(HOUR), note: "Remind me.", ...made, created_in: "story" },
      { id: 7, at: ISO, note: "Now.", ...made },
    ] });
    for (const name of ["triggers.json", "asked_wakes.json", "push.json", "feed_responses.json", "wakes.jsonl"]) expect([name, existsSync(join(w.dir, name)), existsSync(join(w.dir, "retired", name))]).toEqual([name, false, true]);
  });

  test("moves the old files away even from a thread list already in the new shape", async () => {
    const w = await place({ "threads.json": { version: 1, home: "main", threads: [thread("main", { pinned: MADE })] }, "push.json": "{}" });
    expect(await moveToProjects(w.data, "ada", NOW)).toEqual({ projects: 0, archived: [], alarms: 0, skipped: [] });
    expect([existsSync(join(w.dir, "push.json")), w.file("retired/push.json"), w.file("retired/threads.json") !== undefined]).toEqual([false, "{}", true]);
  });
});
