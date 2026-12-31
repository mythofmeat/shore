import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { reminderFacts, reminderList, projectFacts, projectList } from "../src/cli/reminders.ts";
import type { Screen } from "../src/cli/drawing.ts";
import { localTimestamp } from "../src/cli/status.ts";
import type { ReminderView, ProjectView } from "../src/protocol/operations.ts";
import { output, standIn, type Call, type StandIn } from "./support/cli_stand_in.ts";

const running: StandIn[] = [];
const PLAIN: Screen = { coloured: false, decorated: false, width: 60 };
const ESC = String.fromCharCode(27);
const AT = "2026-11-19T09:00:00Z";

afterEach(async () => {
  await Promise.all(running.splice(0).map((daemon) => daemon.stop()));
});

function answering(data: (call: Call) => unknown): StandIn {
  const daemon = standIn((call) => output(call, data(call)));
  running.push(daemon);
  return daemon;
}

function reminder(id: number, more: Partial<ReminderView> = {}): ReminderView {
  return { id, at: AT, note: `Reminder ${String(id)}.`, created_at: "2026-11-01T00:00:00Z", created_by: "character", ...more };
}

function project(id: string, more: Partial<ProjectView> = {}): ProjectView {
  return { id, name: id[0]?.toUpperCase() + id.slice(1), files: [], created_at: "2026-11-01T00:00:00Z", created_by: "user", history: [], ...more };
}

const REMINDERS = { character: "ada", reminders: [reminder(1)] };
const PROJECTS = { character: "ada", projects: [project("garden")] };

describe("each reminder and project command line sends the daemon exactly this command", () => {
  const cases: [readonly string[], string, unknown][] = [
    [["reminder"], "list_reminders", {}],
    [["reminder", "cancel", "3"], "cancel_reminder", { id: 3 }],
    [["reminder", "add", "in 2h", "Water", "the", "roses."], "add_reminder", { when: "in 2h", note: "Water the roses." }],
    [["reminder", "add", "in 2h", "--every", "1d", "--project", "garden", "--check", "./dry", "--in", "beds", "Look."], "add_reminder", { when: "in 2h", note: "Look.", every: "1d", project: "garden", check: "./dry", cwd: "beds" }],
    [["reminder", "set", "3"], "edit_reminder", { id: 3 }],
    [["reminder", "set", "3", "--when", "fri 18:00", "--note", "Water the roses.", "--every", "2d", "--check", "./dry", "--in", "beds"], "edit_reminder", { id: 3, when: "fri 18:00", note: "Water the roses.", every: "2d", check: "./dry", cwd: "beds" }],
    [["reminder", "set", "3", "--no-every", "--no-check", "--no-in"], "edit_reminder", { id: 3, every: null, check: null, cwd: null }],
    [["reminder", "set", "3", "--project", "club"], "edit_reminder", { id: 3, project: "club" }],
    [["reminder", "set", "3", "--no-project"], "edit_reminder", { id: 3, project: null }],
    [["project"], "list_projects", {}],
    [["project", "new", "Album club"], "create_project", { name: "Album club" }],
    [["project", "new", "Album club", "--instructions", "One a week.", "--file", "club/so-far.md", "--file", "!date"], "create_project", { name: "Album club", instructions: "One a week.", files: ["club/so-far.md", "!date"] }],
    [["project", "set", "club"], "edit_project", { id: "club" }],
    [["project", "set", "club", "--name", "Club", "--instructions", "Two a week.", "--file", "a.md", "--archive"], "edit_project", { id: "club", name: "Club", instructions: "Two a week.", files: ["a.md"], archived: true }],
    [["project", "set", "club", "--no-instructions", "--no-files", "--no-archive"], "edit_project", { id: "club", instructions: null, files: [], archived: false }],
    [["project", "new", "Album club", "--folder", "Clubs"], "create_project", { name: "Album club", folder: "Clubs" }],
    [["project", "set", "club", "--folder", "Clubs"], "edit_project", { id: "club", folder: "Clubs" }],
    [["project", "set", "club", "--no-folder"], "edit_project", { id: "club", folder: null }],
    [["project", "new", "Album club", "--model", "anthropic:claude-fable-5-2"], "create_project", { name: "Album club", model: "anthropic:claude-fable-5-2" }],
    [["project", "set", "club", "--model", "fable"], "edit_project", { id: "club", model: "fable" }],
    [["project", "set", "club", "--no-model"], "edit_project", { id: "club", model: null }],
    [["project", "new", "Album club", "--effort", "high"], "create_project", { name: "Album club", effort: "high" }],
    [["project", "set", "club", "--effort", "low"], "edit_project", { id: "club", effort: "low" }],
    [["project", "set", "club", "--no-effort"], "edit_project", { id: "club", effort: null }],
    [["project", "folder", "rename", "Clubs", "Societies"], "rename_project_folder", { from: "Clubs", to: "Societies" }],
    [["project", "folder", "remove", "Clubs"], "rename_project_folder", { from: "Clubs", to: null }],
  ];
  for (const [argv, name, body] of cases) {
    test(argv.join(" "), async () => {
      const daemon = answering(() => (name.endsWith("reminder") || name === "list_reminders" ? REMINDERS : PROJECTS));
      const ran = await daemon.run(argv);
      expect([ran.code, ran.stderr]).toEqual([0, ""]);
      expect(daemon.calls.map((call): unknown[] => [call.name, call.body])).toEqual([[name, body]]);
    });
  }

  test("renaming a folder needs its new name, and nothing is sent without one", async () => {
    const daemon = answering(() => PROJECTS);
    expect([(await daemon.run(["project", "folder", "rename", "Clubs"])).code, (await daemon.run(["project", "folder", "remove"])).code]).toEqual([2, 2]);
    expect(daemon.calls).toEqual([]);
  });

  test("a reminder is cancelled by a whole number, and nothing is sent for anything else", async () => {
    const daemon = answering(() => REMINDERS);
    for (const id of ["-1", "x", "1.5", "4294967296"]) expect([id, (await daemon.run(["reminder", "cancel", id])).code]).toEqual([id, 2]);
    expect(daemon.calls).toEqual([]);
  });

  test("a change and its opposite are refused before anything is sent", async () => {
    const daemon = answering(() => PROJECTS);
    for (const [on, off, value] of [["instructions", "no-instructions", " <TEXT>"], ["file", "no-files", " <FILE>"], ["model", "no-model", " <MODEL>"], ["effort", "no-effort", " <LEVEL>"], ["archive", "no-archive", ""]] as const) {
      const both = await daemon.run(["project", "set", "club", `--${on}`, ...(value === "" ? [] : ["x"]), `--${off}`]);
      expect([on, both.code, both.stderr.split("\n")[0]]).toEqual([on, 2, `error: the argument '--${on}${value}' cannot be used with '--${off}'`]);
    }
    expect(daemon.calls).toEqual([]);
  });

  test("archiving the project of the saved thread forgets that thread, and any other saved thread stays", async () => {
    const gone = { ...PROJECTS, threads: ["beans", "pond"] };
    const daemon = answering(() => gone);
    const at = join(daemon.env["SHORE_DATA_DIR"] ?? "", "active_thread", "ada");
    const save = (thread: string) => { mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, thread); };
    save("pond");
    const archived = await daemon.run(["project", "set", "garden", "--archive"]);
    expect([archived.code, archived.stdout, archived.stderr, existsSync(at)]).toEqual([0, projectList({ coloured: false, decorated: false, width: 80 }, PROJECTS), "Cleared active thread pond; falling back to most recently active thread\n", false]);
    save("pond");
    const back = await daemon.run(["project", "set", "garden", "--no-archive", "--json"]);
    expect([JSON.parse(back.stdout), back.stderr, existsSync(at)]).toEqual([gone, "", true]);
    save("side");
    expect([(await daemon.run(["project", "set", "garden", "--archive"])).stderr, readFileSync(at, "utf8")]).toEqual(["", "side"]);
  });

  test("what the daemon answers is drawn, or printed as it is with --json", async () => {
    const daemon = answering((call) => (call.name.includes("reminder") ? REMINDERS : PROJECTS));
    expect((await daemon.run(["reminder"])).stdout).toBe(reminderList({ coloured: false, decorated: false, width: 80 }, REMINDERS));
    expect(JSON.parse((await daemon.run(["reminder", "--json"])).stdout)).toEqual(REMINDERS);
    expect(JSON.parse((await daemon.run(["project", "--json"])).stdout)).toEqual(PROJECTS);
    expect((await daemon.run(["project"])).stdout).toBe(projectList({ coloured: false, decorated: false, width: 80 }, PROJECTS));
    for (const argv of [["reminder", "cancel", "1", "--json"], ["reminder", "--json", "cancel", "1"]]) expect([argv.join(" "), JSON.parse((await daemon.run(argv)).stdout)]).toEqual([argv.join(" "), REMINDERS]);
    const added = await daemon.run(["reminder", "add", "tomorrow 9:00", "--every", "1d", "--project", "club", "Water", "the", "plants", "--json"]);
    expect([added.code, JSON.parse(added.stdout), daemon.calls.at(-1)?.name, daemon.calls.at(-1)?.body]).toEqual([0, REMINDERS, "add_reminder", { when: "tomorrow 9:00", note: "Water the plants", every: "1d", project: "club" }]);
    for (const argv of [["project", "new", "Club", "--json"], ["project", "set", "club", "--archive", "--json"]]) expect([argv.join(" "), JSON.parse((await daemon.run(argv)).stdout)]).toEqual([argv.join(" "), PROJECTS]);
  });
});

describe("reminder listings", () => {
  const FAILED = "2026-11-18T21:07:00.000Z";

  test("say when each rings, how often, where, what it checks, when and how its last check or wake failed and why its wake waits, beside the first line of its note", () => {
    expect(reminderFacts(reminder(1))).toBe(localTimestamp(AT));
    expect(reminderFacts(reminder(2, { every: "1d", project: "garden", check: "./dry.sh", failed: { at: FAILED, text: "exit 1\nmore" } }))).toBe(
      `${localTimestamp(AT)} · every 1d · in garden · checks \`./dry.sh\` · last check failed ${localTimestamp(FAILED)}: exit 1`,
    );
    expect(reminderFacts(reminder(3, { wake_failed: { at: FAILED, text: "no internet\nat all", thread: "water" } }))).toBe(`${localTimestamp(AT)} · trying again, the last wake failed ${localTimestamp(FAILED)}: no internet`);
    expect(reminderFacts(reminder(4, { every: "1d", wake_paused: "the plan is full" }))).toBe(`${localTimestamp(AT)} · every 1d · paused: the plan is full`);
    expect(reminderList(PLAIN, { character: "ada", reminders: [reminder(1, { note: "Water the plants.\nAll of them." }), reminder(12, { every: "2h" })] })).toBe([
      `── reminders · ada ${"─".repeat(41)}`,
      `  #1   ${localTimestamp(AT).padEnd(27)}  Water the plants.`,
      `  #12  ${localTimestamp(AT)} · every 2h  Reminder 12.`,
      "",
    ].join("\n"));
  });

  test("say when there are none, and mark a reminder whose check or wake failed", () => {
    expect(reminderList(PLAIN, { character: "ada", reminders: [] })).toBe(`── reminders · ada ${"─".repeat(41)}\n  (no reminders scheduled)\n`);
    const coloured = reminderList({ coloured: true, decorated: true, width: 80 }, { character: "ada", reminders: [reminder(1), reminder(2, { failed: { at: AT, text: "no" } }), reminder(3, { wake_failed: { at: AT, text: "no", thread: "t" } })] });
    expect([coloured.split("\n")[1]?.includes(`${ESC}[38;5;11m`), coloured.split("\n")[2]?.includes(`${ESC}[38;5;11m${localTimestamp(AT)} · last check failed ${localTimestamp(AT)}: no${ESC}[0m`), coloured.split("\n")[3]?.includes(`${ESC}[38;5;11m`)]).toEqual([false, true, true]);
  });
});

describe("project listings", () => {
  test("say each project's name, how many files it has, its model, its effort and whether it is archived, beside the first line of its instructions", () => {
    expect([projectFacts(project("garden")), projectFacts(project("garden", { files: ["a.md"] })), projectFacts(project("garden", { files: ["a.md", "!date"], chat_model: "anthropic:fable", reasoning_effort: "high", archived: AT }))]).toEqual([
      "Garden", "Garden · 1 file", "Garden · 2 files · anthropic:fable · high effort · archived",
    ]);
    expect(projectList(PLAIN, { character: "ada", projects: [project("garden", { instructions: "Keep it short.\nAlways." }), project("lawn")] })).toBe([
      `── projects · ada ${"─".repeat(42)}`,
      "  garden  Garden  Keep it short.",
      "  lawn    Lawn",
      "",
    ].join("\n"));
  });

  test("say when there are none, and dim an archived project", () => {
    expect(projectList(PLAIN, { character: "ada", projects: [] })).toBe(`── projects · ada ${"─".repeat(42)}\n  (no projects)\n`);
    const coloured = projectList({ coloured: true, decorated: true, width: 80 }, { character: "ada", projects: [project("garden"), project("old", { archived: AT })] });
    expect([coloured.split("\n")[1]?.endsWith("  Garden"), coloured.split("\n")[2]?.endsWith(`${ESC}[38;5;8mOld · archived${ESC}[0m`)]).toEqual([true, true]);
  });
});
