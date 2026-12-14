import { afterEach, describe, expect, test } from "bun:test";

import { alarmFacts, alarmList, projectFacts, projectList } from "../src/cli/alarms.ts";
import type { Screen } from "../src/cli/drawing.ts";
import { localTimestamp } from "../src/cli/status.ts";
import type { AlarmView, ProjectView } from "../src/protocol/operations.ts";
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

function alarm(id: number, more: Partial<AlarmView> = {}): AlarmView {
  return { id, at: AT, note: `Alarm ${String(id)}.`, created_at: "2026-11-01T00:00:00Z", created_by: "character", ...more };
}

function project(id: string, more: Partial<ProjectView> = {}): ProjectView {
  return { id, name: id[0]?.toUpperCase() + id.slice(1), files: [], created_at: "2026-11-01T00:00:00Z", created_by: "user", history: [], ...more };
}

const ALARMS = { character: "ada", alarms: [alarm(1)] };
const PROJECTS = { character: "ada", projects: [project("garden")] };

describe("each alarm and project command line sends the daemon exactly this command", () => {
  const cases: [readonly string[], string, unknown][] = [
    [["alarm"], "list_alarms", {}],
    [["alarm", "cancel", "3"], "cancel_alarm", { id: 3 }],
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
    [["project", "folder", "rename", "Clubs", "Societies"], "rename_project_folder", { from: "Clubs", to: "Societies" }],
    [["project", "folder", "remove", "Clubs"], "rename_project_folder", { from: "Clubs", to: null }],
  ];
  for (const [argv, name, body] of cases) {
    test(argv.join(" "), async () => {
      const daemon = answering(() => (name.endsWith("alarm") || name === "list_alarms" ? ALARMS : PROJECTS));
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

  test("an alarm is cancelled by a whole number, and nothing is sent for anything else", async () => {
    const daemon = answering(() => ALARMS);
    for (const id of ["-1", "x", "1.5", "4294967296"]) expect([id, (await daemon.run(["alarm", "cancel", id])).code]).toEqual([id, 2]);
    expect(daemon.calls).toEqual([]);
  });

  test("a change and its opposite are refused before anything is sent", async () => {
    const daemon = answering(() => PROJECTS);
    for (const [on, off, value] of [["instructions", "no-instructions", " <TEXT>"], ["file", "no-files", " <FILE>"], ["model", "no-model", " <MODEL>"], ["archive", "no-archive", ""]] as const) {
      const both = await daemon.run(["project", "set", "club", `--${on}`, ...(value === "" ? [] : ["x"]), `--${off}`]);
      expect([on, both.code, both.stderr.split("\n")[0]]).toEqual([on, 2, `error: the argument '--${on}${value}' cannot be used with '--${off}'`]);
    }
    expect(daemon.calls).toEqual([]);
  });

  test("what the daemon answers is drawn, or printed as it is with --json", async () => {
    const daemon = answering((call) => (call.name.includes("alarm") ? ALARMS : PROJECTS));
    expect((await daemon.run(["alarm"])).stdout).toBe(alarmList({ coloured: false, decorated: false, width: 80 }, ALARMS));
    expect(JSON.parse((await daemon.run(["alarm", "--json"])).stdout)).toEqual(ALARMS);
    expect(JSON.parse((await daemon.run(["project", "--json"])).stdout)).toEqual(PROJECTS);
    expect((await daemon.run(["project"])).stdout).toBe(projectList({ coloured: false, decorated: false, width: 80 }, PROJECTS));
    for (const argv of [["alarm", "cancel", "1", "--json"], ["alarm", "--json", "cancel", "1"]]) expect([argv.join(" "), JSON.parse((await daemon.run(argv)).stdout)]).toEqual([argv.join(" "), ALARMS]);
    for (const argv of [["project", "new", "Club", "--json"], ["project", "set", "club", "--archive", "--json"]]) expect([argv.join(" "), JSON.parse((await daemon.run(argv)).stdout)]).toEqual([argv.join(" "), PROJECTS]);
  });
});

describe("alarm listings", () => {
  test("say when each rings, how often, where, what it checks and how its last check failed, beside the first line of its note", () => {
    expect(alarmFacts(alarm(1))).toBe(localTimestamp(AT));
    expect(alarmFacts(alarm(2, { every: "1d", project: "garden", check: "./dry.sh", failed: { at: AT, text: "exit 1\nmore" } }))).toBe(
      `${localTimestamp(AT)} · every 1d · in garden · checks \`./dry.sh\` · last check failed: exit 1`,
    );
    expect(alarmFacts(alarm(3, { wake_failed: { at: AT, text: "no internet\nat all", thread: "water" } }))).toBe(`${localTimestamp(AT)} · trying again, the last wake failed: no internet`);
    expect(alarmList(PLAIN, { character: "ada", alarms: [alarm(1, { note: "Water the plants.\nAll of them." }), alarm(12, { every: "2h" })] })).toBe([
      `── alarms · ada ${"─".repeat(44)}`,
      `  #1   ${localTimestamp(AT).padEnd(27)}  Water the plants.`,
      `  #12  ${localTimestamp(AT)} · every 2h  Alarm 12.`,
      "",
    ].join("\n"));
  });

  test("say when there are none, and mark an alarm whose check or wake failed", () => {
    expect(alarmList(PLAIN, { character: "ada", alarms: [] })).toBe(`── alarms · ada ${"─".repeat(44)}\n  (none, so ada only works while you're there)\n`);
    const coloured = alarmList({ coloured: true, decorated: true, width: 80 }, { character: "ada", alarms: [alarm(1), alarm(2, { failed: { at: AT, text: "no" } }), alarm(3, { wake_failed: { at: AT, text: "no", thread: "t" } })] });
    expect([coloured.split("\n")[1]?.includes(`${ESC}[38;5;11m`), coloured.split("\n")[2]?.includes(`${ESC}[38;5;11m${localTimestamp(AT)} · last check failed: no${ESC}[0m`), coloured.split("\n")[3]?.includes(`${ESC}[38;5;11m`)]).toEqual([false, true, true]);
  });
});

describe("project listings", () => {
  test("say each project's name, how many files it has, its model and whether it is archived, beside the first line of its instructions", () => {
    expect([projectFacts(project("garden")), projectFacts(project("garden", { files: ["a.md"] })), projectFacts(project("garden", { files: ["a.md", "!date"], chat_model: "anthropic:fable", archived: AT }))]).toEqual([
      "Garden", "Garden · 1 file", "Garden · 2 files · anthropic:fable · archived",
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
