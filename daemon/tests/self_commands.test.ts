import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, statSync } from "node:fs";
import { join } from "node:path";

import { ReminderError, type ReminderRecord } from "../src/engine/reminders.ts";
import { HISTORY_DB_FILE } from "../src/engine/history_store.ts";
import { ProjectError, type ProjectRecord } from "../src/engine/projects.ts";
import { formatWallClock } from "../src/engine/wall_clock.ts";
import { hostZone } from "../src/ledger/zoned.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { closeStorageConnections } from "../src/storage/store.ts";
import type { ToolContext } from "../src/tools/dispatch.ts";
import { argumentRejection } from "../src/tools/execute.ts";
import { renderToolDefs } from "../src/tools/registry.ts";
import type { SelfActions } from "../src/tools/self_actions.ts";
import { runSelfCommand, selfRunner } from "../src/tools/self_commands.ts";
import { closeSelfDesk, SELF_TURN_VAR, selfDesk, SelfDesk, selfLauncherDir, type SelfServe } from "../src/tools/self_desk.ts";
import { outcomeOf } from "./support/outcome.ts";
import { until } from "./support/until.ts";
import { schemasFrom, type ToolSchemas } from "../src/tools/validate.ts";
import { Texts } from "../src/texts/texts.ts";
import { testTmp } from "./support/tmp.ts";

afterEach(closeStorageConnections);

const AT = "2026-11-20T09:00:00.000Z";
const shown = (iso: string): string => formatWallClock(new Texts(), Date.parse(iso), hostZone());

const reminder = (id: number, more: Partial<ReminderRecord> = {}): ReminderRecord => ({ id, at: AT, note: "Trim the lamp", created_at: AT, created_by: "character", ...more });
const project = (id: string, name: string, more: Partial<ProjectRecord> = {}): ProjectRecord => ({ id, name, created_at: AT, created_by: "user", history: [], ...more });

function turn(self: Partial<SelfActions> | undefined, dryRun = false): { ctx: ToolContext; asked: unknown[] } {
  const data = mkdtempSync(testTmp("shore-self-commands-"));
  initializeDatabase(data);
  const asked: unknown[] = [];
  const unasked = (name: string) => () => { throw new Error(`${name} wasn't expected`); };
  const ctx: ToolContext = {
    texts: new Texts(),
    workspaceDir: data, characterName: "ada", characterDataDir: join(data, "ada"), conversationDir: data,
    historyDbPath: join(data, HISTORY_DB_FILE), configDir: data, thread: "main", userName: "eve", dryRun,
    ...(self === undefined ? {} : {
      self: {
        newThread: unasked("newThread"), addReminder: unasked("addReminder"), reminders: unasked("reminders"), editReminder: unasked("editReminder"), cancelReminder: unasked("cancelReminder"),
        newProject: unasked("newProject"), editProject: unasked("editProject"), projects: unasked("projects"),
        ...self,
      },
    }),
  };
  return { ctx, asked };
}

test("shore self thread starts a thread with the message given, in a project and under a label when given, and needs a message", async () => {
  const asked: unknown[] = [];
  const { ctx } = turn({
    newThread: async (request) => {
      asked.push(request);
      return { thread: { id: "the-lamp", created_at: AT, ...(request.label === undefined ? {} : { label: request.label }) }, project: request.project === undefined ? undefined : "Lighthouse" };
    },
  });
  expect(await runSelfCommand("thread", { text: "  The lamp is lit.  " }, ctx)).toEqual({
    output: 'Started thread "the-lamp" (the-lamp) (unread for eve; you remain in the current thread).',
    failed: false,
  });
  expect((await runSelfCommand("thread", { text: "Hello.", project: "lighthouse", label: "Lamp" }, ctx)).output).toBe(
    'Started thread "Lamp" (the-lamp) in Lighthouse (unread for eve; you remain in the current thread).',
  );
  expect(asked).toEqual([{ text: "The lamp is lit.", project: undefined, label: undefined }, { text: "Hello.", project: "lighthouse", label: "Lamp" }]);
  for (const input of [{}, { text: "   " }, { text: 5 }]) {
    expect(await runSelfCommand("thread", input, ctx)).toEqual({ output: "io: Message text is required: shore self thread new TEXT (or stdin).", failed: true });
  }
  expect(asked).toHaveLength(2);
});

test("shore self reminder add sets a reminder with what it was given, and needs a time", async () => {
  const asked: unknown[] = [];
  const { ctx } = turn({
    addReminder: async (request) => {
      asked.push(request);
      const every = request.every === undefined ? {} : { every: request.every };
      return { reminder: reminder(3, { ...every, ...(request.check === undefined ? {} : { check: request.check }) }), project: request.project === undefined ? undefined : "Lighthouse" };
    },
  });
  expect(await runSelfCommand("reminder", { action: "add", when: "9:00", note: "Trim the lamp" }, ctx)).toEqual({ output: `Set reminder #3 for ${shown(AT)}.`, failed: false });
  expect((await runSelfCommand("reminder", { when: "9:00", note: "Trim the lamp", every: "1d", project: "lighthouse", check: "cat oil.md", cwd: "notes" }, ctx)).output)
    .toBe(`Set reminder #3 for ${shown(AT)}, repeating every 1d, in project Lighthouse. Runs \`cat oil.md\` first and wakes only on output.`);
  expect(asked).toEqual([
    { when: "9:00", note: "Trim the lamp", every: undefined, project: undefined, check: undefined, cwd: undefined },
    { when: "9:00", note: "Trim the lamp", every: "1d", project: "lighthouse", check: "cat oil.md", cwd: "notes" },
  ]);
  expect((await runSelfCommand("reminder", { when: "9:00", note: "Trim the lamp", check: "cat oil.md" }, ctx)).output)
    .toBe(`Set reminder #3 for ${shown(AT)}. Runs \`cat oil.md\` first and wakes only on output or failure.`);
  for (const input of [{ note: "x" }, { when: "  ", note: "x" }]) {
    expect(await runSelfCommand("reminder", input, ctx)).toEqual({ output: "io: Missing time: shore self reminder add WHEN NOTE", failed: true });
  }
  const { ctx: blank } = turn({ addReminder: async (request) => { asked.push(request); return { reminder: reminder(4) }; } });
  await runSelfCommand("reminder", { when: "9:00" }, blank);
  expect(asked.at(-1)).toMatchObject({ note: "" });
});

test("shore self reminder list shows each reminder, a failing check or wake under it, or says there are none", async () => {
  const failing = reminder(2, { at: "2026-11-21T09:00:00.000Z", every: "1d", project: "lighthouse", check: "cat oil.md", note: "Check the oil", failed: { at: AT, text: "it exited 1" } });
  const { ctx } = turn({ reminders: () => [{ reminder: reminder(1) }, { reminder: failing, project: "Lighthouse" }] });
  expect(await runSelfCommand("reminder", { action: "list" }, ctx)).toEqual({
    output: `#1 ${shown(AT)}: Trim the lamp\n#2 ${shown("2026-11-21T09:00:00.000Z")}, every 1d, project Lighthouse, check \`cat oil.md\`: Check the oil\n    Check failed ${shown(AT)}: it exited 1`,
    failed: false,
  });
  const waiting = reminder(3, { waking: { thread: "trim", rang: AT, tries: 1, failed: { at: AT, text: "no internet" } } });
  expect((await runSelfCommand("reminder", { action: "list" }, turn({ reminders: () => [{ reminder: waiting }] }).ctx)).output)
    .toBe(`#3 ${shown(AT)}: Trim the lamp\n    Came due, but waking you failed ${shown(AT)}; retrying at the time above: no internet`);
  expect(await runSelfCommand("reminder", { action: "list" }, turn({ reminders: () => [] }).ctx)).toEqual({ output: "No reminders.", failed: false });
});

test("shore self reminder cancel takes the reminder's number, with or without its #, and says what it was for", async () => {
  const asked: number[] = [];
  const { ctx } = turn({ cancelReminder: async (id) => { asked.push(id); return reminder(id); } });
  expect(await runSelfCommand("reminder", { action: "cancel", id: "#7" }, ctx)).toEqual({ output: "Cancelled reminder #7 (Trim the lamp).", failed: false });
  expect((await runSelfCommand("reminder", { action: "cancel", id: "1" }, ctx)).failed).toBe(false);
  for (const id of [undefined, "seven", "0", "-1", "1.5", "99999999999999999999"]) {
    expect(await runSelfCommand("reminder", { action: "cancel", id }, ctx)).toEqual({ output: "io: Invalid reminder ID. See `shore self reminder list`.", failed: true });
  }
  expect(asked).toEqual([7, 1]);
});

test("shore self reminder edit passes on only what it is given, empty to take a repeat or check away, says what the reminder is now, and needs something to change", async () => {
  const asked: unknown[] = [];
  const changed = reminder(7, { at: "2026-11-21T09:00:00.000Z", every: "2d", check: "./dry", project: "garden" });
  const { ctx } = turn({ editReminder: async (id, change) => { asked.push([id, change]); return { reminder: changed, project: "Garden", changed: true }; } });
  expect(await runSelfCommand("reminder", { action: "edit", id: "#7", when: "sat 9:00", note: "Water", every: "2d", check: "./dry", cwd: "beds" }, ctx)).toEqual({
    output: `Changed reminder #7: now ${shown("2026-11-21T09:00:00.000Z")}, repeating every 2d, in project Garden. Runs \`./dry\` first and wakes only on output.`,
    failed: false,
  });
  await runSelfCommand("reminder", { action: "edit", id: "7", every: "", check: "", cwd: "" }, ctx);
  expect(asked).toEqual([
    [7, { when: "sat 9:00", note: "Water", every: "2d", check: "./dry", cwd: "beds" }],
    [7, { when: undefined, note: undefined, every: null, check: null, cwd: null }],
  ]);
  expect(await runSelfCommand("reminder", { action: "edit", id: "7" }, ctx)).toEqual({ output: "io: Nothing to change: give at least one of --when, --note, --every, --no-every, --check, --no-check or --in.", failed: true });
  expect(await runSelfCommand("reminder", { action: "edit", id: "seven", note: "x" }, ctx)).toEqual({ output: "io: Invalid reminder ID. See `shore self reminder list`.", failed: true });
  expect(asked).toHaveLength(2);
  const same = turn({ editReminder: async () => ({ reminder: reminder(3), changed: false }) }).ctx;
  expect(await runSelfCommand("reminder", { action: "edit", id: "3", note: "Trim the lamp" }, same)).toEqual({ output: "Nothing changed: reminder #3 already reads that way.", failed: false });
  const refused = turn({ editReminder: async () => { throw new ReminderError("invalid_when", "past", { name: "reminders_when_past", values: { when: "yesterday 9:00" } }); } }).ctx;
  const said = await runSelfCommand("reminder", { action: "edit", id: "3", when: "yesterday 9:00" }, refused);
  expect(said.failed).toBe(true);
  expect(said.output).toContain("yesterday 9:00");
});

test("shore self project new makes a project and lists its files, list shows each with its threads, and says when there are none", async () => {
  const asked: unknown[] = [];
  const { ctx } = turn({
    newProject: async (request) => { asked.push(request); return project("lighthouse", request.name, request.files.length === 0 ? {} : { files: [...request.files] }); },
    projects: () => [
      { project: project("lighthouse", "Lighthouse", { instructions: "Keep the light.", files: ["notes.md", "!date"] }), threads: 1 },
      { project: project("garden", "Garden", { archived: AT, files: [] }), threads: 0 },
    ],
  });
  expect(await runSelfCommand("project", { name: "Lighthouse", files: ["notes.md", 3, "!date"] }, ctx)).toEqual({
    output: "Created project Lighthouse (lighthouse). Files: notes.md, !date.",
    failed: false,
  });
  expect((await runSelfCommand("project", { action: "new", name: "Lighthouse", instructions: "Keep it." }, ctx)).output).toBe(
    "Created project Lighthouse (lighthouse).",
  );
  await runSelfCommand("project", { action: "new" }, ctx);
  expect(asked).toEqual([{ name: "Lighthouse", instructions: undefined, files: ["notes.md", "!date"] }, { name: "Lighthouse", instructions: "Keep it.", files: [] }, { name: "", instructions: undefined, files: [] }]);
  expect(await runSelfCommand("project", { action: "list" }, ctx)).toEqual({
    output: "Lighthouse (lighthouse): 1 thread\n  Instructions: Keep the light.\n  Files: notes.md, !date\nGarden (garden), archived: 0 threads",
    failed: false,
  });
  expect(await runSelfCommand("project", { action: "list" }, turn({ projects: () => [] }).ctx)).toEqual({ output: "No projects.", failed: false });
});

test("shore self project edit names what changed, or says nothing did, and needs the project", async () => {
  const before = project("lighthouse", "Lighthouse", { instructions: "Keep the light.", files: ["notes.md"] });
  const asked: unknown[] = [];
  const edited = (after: ProjectRecord, changed = true): Partial<SelfActions> => ({
    projects: () => [{ project: before, threads: 0 }],
    editProject: async (ref, edit) => { asked.push([ref, edit]); return { project: after, changed }; },
  });
  const edit = async (input: Record<string, unknown>, after: ProjectRecord, changed = true) => await runSelfCommand("project", { action: "edit", ...input }, turn(edited(after, changed)).ctx);
  expect(await edit({ project: "LIGHTHOUSE ", name: "Beacon" }, { ...before, name: "Beacon" })).toEqual({
    output: "Updated Beacon: renamed to Beacon. Existing threads pick up changes on idle refresh or compaction.",
    failed: false,
  });
  expect((await edit({ project: "lighthouse", instructions: "" }, project("lighthouse", "Lighthouse", { files: ["notes.md"] }))).output).toStartWith("Updated Lighthouse: instructions cleared.");
  expect((await edit({ project: "lighthouse", instructions: "Keep it lit." }, { ...before, instructions: "Keep it lit." })).output).toStartWith("Updated Lighthouse: instructions updated.");
  expect((await edit({ project: "lighthouse", files: ["a.md", 3], add: ["b.md"], remove: ["notes.md"] }, { ...before, files: [] })).output).toStartWith("Updated Lighthouse: files cleared.");
  expect((await edit({ project: "lighthouse", add: ["b.md"] }, { ...before, name: "Beacon", instructions: "New.", files: ["notes.md", "b.md"] })).output)
    .toStartWith("Updated Beacon: renamed to Beacon; instructions updated; files: notes.md, b.md.");
  expect(await edit({ project: "lighthouse", name: "Lighthouse" }, before, false)).toEqual({ output: "No changes to Lighthouse.", failed: false });
  expect(asked).toEqual([
    ["LIGHTHOUSE ", { name: "Beacon", instructions: undefined, files: undefined, add: [], remove: [] }],
    ["lighthouse", { name: undefined, instructions: null, files: undefined, add: [], remove: [] }],
    ["lighthouse", { name: undefined, instructions: "Keep it lit.", files: undefined, add: [], remove: [] }],
    ["lighthouse", { name: undefined, instructions: undefined, files: ["a.md"], add: ["b.md"], remove: ["notes.md"] }],
    ["lighthouse", { name: undefined, instructions: undefined, files: undefined, add: ["b.md"], remove: [] }],
    ["lighthouse", { name: "Lighthouse", instructions: undefined, files: undefined, add: [], remove: [] }],
  ]);
  const plain = project("garden", "Garden");
  const { ctx } = turn({ projects: () => [{ project: plain, threads: 0 }], editProject: async () => ({ project: { ...plain, instructions: "Water it." }, changed: true }) });
  expect((await runSelfCommand("project", { action: "edit", project: "garden", instructions: "Water it." }, ctx)).output).toStartWith("Updated Garden: instructions set.");
  const lamp = project("lamp", "The lamp", { instructions: "Keep it lit.", files: ["lamp.md"] });
  const { ctx: two } = turn({ projects: () => [{ project: plain, threads: 0 }, { project: lamp, threads: 0 }], editProject: async () => ({ project: { ...lamp, instructions: "Trim the wick." }, changed: true }) });
  expect((await runSelfCommand("project", { action: "edit", project: "lamp", instructions: "Trim the wick." }, two)).output, "the project named by its id, not the first that isn't").toStartWith("Updated The lamp: instructions updated.");
  const { ctx: one } = turn({ projects: () => [{ project: lamp, threads: 0 }], editProject: async () => ({ project: { ...lamp, files: ["wick.md"] }, changed: true }) });
  expect((await runSelfCommand("project", { action: "edit", project: "lamp", files: ["wick.md"] }, one)).output).toStartWith("Updated The lamp: files: wick.md.");
  const { ctx: unknown } = turn({ projects: () => [], editProject: async () => ({ project: plain, changed: true }) });
  expect((await runSelfCommand("project", { action: "edit", project: "elsewhere", name: "Garden" }, unknown)).output).toStartWith("Updated Garden: .");
  for (const input of [{}, { project: " " }]) {
    expect(await runSelfCommand("project", { action: "edit", ...input }, ctx)).toEqual({ output: "io: Project name or ID is required.", failed: true });
  }
});

test("shore self project puts a project in a folder when it makes or edits one, takes it out with an empty folder, and lists the folder it is in", async () => {
  const asked: unknown[] = [];
  const filed = project("saltmarsh", "Saltmarsh", { folder: "rp" });
  const { ctx } = turn({
    newProject: async (request) => { asked.push(request); return project("saltmarsh", request.name, request.folder === undefined ? {} : { folder: request.folder }); },
    projects: () => [{ project: filed, threads: 2 }, { project: project("garden", "Garden", { folder: "Home", archived: AT }), threads: 0 }],
    editProject: async (ref, edit) => { asked.push([ref, edit]); return { project: edit.folder === null ? project("saltmarsh", "Saltmarsh") : { ...filed, folder: edit.folder ?? "rp" }, changed: true }; },
  });
  expect((await runSelfCommand("project", { action: "new", name: "Saltmarsh", folder: "rp" }, ctx)).output).toBe("Created project Saltmarsh (saltmarsh) in folder rp.");
  expect((await runSelfCommand("project", { action: "edit", project: "saltmarsh", folder: "Stories" }, ctx)).output).toStartWith("Updated Saltmarsh: folder: Stories.");
  expect((await runSelfCommand("project", { action: "edit", project: "saltmarsh", folder: "" }, ctx)).output).toStartWith("Updated Saltmarsh: folder cleared.");
  expect(asked).toEqual([
    { name: "Saltmarsh", folder: "rp", instructions: undefined, files: [] },
    ["saltmarsh", { name: undefined, folder: "Stories", instructions: undefined, files: undefined, add: [], remove: [] }],
    ["saltmarsh", { name: undefined, folder: null, instructions: undefined, files: undefined, add: [], remove: [] }],
  ]);
  expect((await runSelfCommand("project", { action: "list" }, ctx)).output).toBe("Saltmarsh (saltmarsh), folder rp: 2 threads\nGarden (garden), folder Home, archived: 0 threads");
});

test("what the reminders and projects refuse is said in their own words, and anything else as an error", async () => {
  const { ctx } = turn({
    cancelReminder: async (id) => { throw new ReminderError("not_found", "gone", { name: "reminders_not_found", values: { id: String(id) } }); },
    newProject: async () => { throw new ProjectError("archived", "archived", { name: "projects_archived", values: { project: "Garden" } }); },
    editProject: async () => { throw new ProjectError("invalid_files", "nothing changed, because of the files"); },
    projects: () => [],
    newThread: async () => { throw new Error("the disk is full"); },
  });
  expect(await runSelfCommand("reminder", { action: "cancel", id: "4" }, ctx)).toEqual({ output: "Reminder #4 not found.", failed: true });
  expect(await runSelfCommand("project", { name: "Garden" }, ctx)).toEqual({ output: "Project Garden is archived (only eve can unarchive it).", failed: true });
  expect(await runSelfCommand("project", { action: "edit", project: "garden", add: ["x.md"] }, ctx)).toEqual({ output: "nothing changed, because of the files", failed: true });
  expect((await runSelfCommand("thread", { text: "Hello." }, ctx)).output).toContain("the disk is full");
});

test("a shell Shore started without what self commands need can't run them, and a dry run changes nothing", async () => {
  const { ctx } = turn(undefined);
  for (const [command, input] of [["thread", { text: "Hello." }], ["reminder", { action: "list" }], ["project", { action: "list" }]] as const) {
    expect(await runSelfCommand(command, input, ctx)).toEqual({ output: "io: `shore self` is unavailable in this shell.", failed: true });
  }
  const { ctx: dry } = turn({ reminders: () => [] }, true);
  expect(await selfRunner(dry)("reminder", { action: "list" })).toEqual({ output: "io: shore self blocked: dry-run tools cannot change files or external state", failed: true });
});

function deskOnly(): { desk: SelfDesk; served: { handler?: (request: Request) => Promise<Response>; closed: number; started: number } } {
  const served: { handler?: (request: Request) => Promise<Response>; closed: number; started: number } = { closed: 0, started: 0 };
  const serve: SelfServe = (handler) => {
    served.handler = handler;
    served.started += 1;
    return { url: "http://desk", close: () => { served.closed += 1; } };
  };
  return { desk: new SelfDesk(serve), served };
}

test("the desk answers a command only for a turn still open, under that turn's own token, and refuses what isn't a command", async () => {
  const { desk, served } = deskOnly();
  const calls: unknown[] = [];
  const one = desk.open(async (command, input) => { calls.push(["one", command, input]); return { output: "done", failed: false }; });
  const two = desk.open(async (command) => { calls.push(["two", command]); return { output: "no", failed: true }; });
  const url = (opened: { env: Record<string, string> }) => opened.env[SELF_TURN_VAR] ?? "";
  expect(url(one)).toStartWith("http://desk/");
  expect(url(one)).not.toBe(url(two));
  expect(desk.openTurns).toBe(2);
  const post = async (to: string, body: unknown) => {
    const answer = await served.handler?.(new Request(to, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }));
    return [answer?.status, answer?.status === 200 ? await answer.json() : null];
  };
  expect(await post(url(one), { command: "thread", input: { text: "hi" } })).toEqual([200, { output: "done", failed: false }]);
  expect(await post(url(two), { command: "reminder" })).toEqual([200, { output: "no", failed: true }]);
  expect(await post(url(one), { command: "rm", input: {} })).toEqual([400, null]);
  expect(await post(url(one), "not json")).toEqual([400, null]);
  expect(await post(url(one), { command: "thread", input: [] })).toEqual([400, null]);
  expect(await post(url(one), { command: "thread", input: "hi" })).toEqual([400, null]);
  expect(await post(url(one), { command: 7 })).toEqual([400, null]);
  expect((await served.handler?.(new Request(url(one))))?.status).toBe(405);
  one.close();
  expect(await post(url(one), { command: "thread", input: { text: "late" } })).toEqual([404, null]);
  expect(await post("http://desk/guessed", { command: "thread", input: {} })).toEqual([404, null]);
  expect(calls).toEqual([["one", "thread", { text: "hi" }], ["two", "reminder"]]);
  expect(desk.openTurns).toBe(1);
  desk.close();
  expect([desk.openTurns, served.closed]).toEqual([0, 1]);
  desk.open(async () => ({ output: "", failed: false }));
  expect(served.started).toBe(2);
});

const answered = { output: "done", failed: false };

async function sent(url: string): Promise<unknown> {
  const response = await fetch(url, { method: "POST", body: JSON.stringify({ command: "thread", input: { text: "hi" } }) });
  return await response.json();
}

test("the desk listens on loopback until it is closed, and closing it cuts off a command still being answered", async () => {
  const desk = new SelfDesk();
  const gate = Promise.withResolvers<undefined>();
  let waiting = false;
  const open = desk.open(async () => ({ output: "done", failed: false }));
  const slow = desk.open(async () => {
    waiting = true;
    await gate.promise;
    return answered;
  });
  const url = open.env[SELF_TURN_VAR] ?? "";
  expect(url).toStartWith("http://127.0.0.1:");
  expect(await sent(url)).toEqual(answered);
  const late = outcomeOf(sent(slow.env[SELF_TURN_VAR] ?? ""));
  await until(() => waiting, "the slow command to start");
  desk.close();
  expect(await late).toThrow();
  gate.resolve(undefined);
  expect(await outcomeOf(sent(url))).toThrow();
});

test("the shared desk is a new one once closed, and the old one no longer listens", async () => {
  const first = selfDesk();
  const url = first.open(async () => answered).env[SELF_TURN_VAR] ?? "";
  expect(await sent(url)).toEqual(answered);
  closeSelfDesk();
  expect(await outcomeOf(sent(url))).toThrow();
  const second = selfDesk();
  expect(second).not.toBe(first);
  closeSelfDesk();
});

test("an open desk doesn't keep the daemon from exiting", async () => {
  const script = [
    `import { selfDesk } from ${JSON.stringify(join(import.meta.dir, "..", "src", "tools", "self_desk.ts"))};`,
    `selfDesk().open(async () => ({ output: "", failed: false }));`,
    `console.log("open");`,
  ].join("\n");
  const daemon = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => { daemon.kill(); }, 4_000);
  try {
    expect(await daemon.exited).toBe(0);
    expect(await new Response(daemon.stdout).text()).toBe("open\n");
  } finally {
    clearTimeout(timer);
  }
});

test("the shore launcher is written once where it is missing or out of date, readable and runnable by every user", () => {
  const cache = join(mkdtempSync(testTmp("shore-launcher-")), "not", "made");
  const folder = selfLauncherDir(cache, "#!/bin/sh\necho one\n");
  const launcher = join(folder, "shore");
  expect(folder).toBe(join(cache, "bin"));
  expect(Bun.spawnSync([launcher]).stdout.toString()).toBe("one\n");
  expect([statSync(folder).mode & 0o777, statSync(launcher).mode & 0o777]).toEqual([0o755, 0o755]);
  const written = statSync(launcher).ino;
  chmodSync(launcher, 0o700);
  chmodSync(folder, 0o700);
  selfLauncherDir(cache, "#!/bin/sh\necho one\n");
  expect(statSync(launcher).ino).toBe(written);
  expect([statSync(folder).mode & 0o777, statSync(launcher).mode & 0o777]).toEqual([0o755, 0o755]);
  selfLauncherDir(cache, "#!/bin/sh\necho two\n");
  expect(Bun.spawnSync([launcher]).stdout.toString()).toBe("two\n");
});

test("a call to a tool the character isn't offered isn't run, whether Shore once had it or never did", () => {
  const offered = (...names: string[]) => schemasFrom(renderToolDefs(new Texts(), { enabled: names }, "ada", "eve"));
  const rejected = (name: string, schemas: ToolSchemas | undefined) => argumentRejection(new Texts(), { id: "t1", name, input: {} }, schemas);
  const shell = offered("bash", "read");
  const unavailable = (name: string) => `${name} was not run: this tool is not available in the current tool set.`;
  expect(rejected("send_message", shell)).toBe(unavailable("send_message"));
  expect(rejected("frobnicate", shell)).toBe(unavailable("frobnicate"));
  expect(rejected("send_message", undefined)).toBeUndefined();
});
