import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { CharacterRegistry } from "../src/characters.ts";
import type { LoadedConfig } from "../src/config/loader.ts";
import { emptyCatalog } from "../src/config/models.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { readReminders, writeReminders } from "../src/engine/reminders.ts";
import { readProjects, withNewProject, writeProjects } from "../src/engine/projects.ts";
import { selfActions } from "../src/handler/self_actions.ts";
import type { Message } from "../src/engine/types.ts";
import type { ServerMessage } from "../src/protocol/server.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { closeStorageConnections } from "../src/storage/store.ts";
import { characterWorkspace } from "../src/tools/character_workspace.ts";
import { outcomeOf } from "./support/outcome.ts";
import { promptedAppConfig } from "./support/prompt_list.ts";
import { testTmp } from "./support/tmp.ts";

afterEach(closeStorageConnections);

const NOW = Date.parse("2026-11-21T10:00:00.000Z");
const ISO = "2026-11-21T10:00:00.000Z";

async function world(options: { named?: boolean; emits?: boolean } = {}) {
  const root = testTmp(`self-actions-${crypto.randomUUID()}`);
  const dirs = { config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache"), runtime: join(root, "run") };
  for (const dir of Object.values(dirs)) await mkdir(dir, { recursive: true });
  await mkdir(join(dirs.data, "ada"), { recursive: true });
  initializeDatabase(dirs.data);
  const app = promptedAppConfig();
  app.tools.enabled = ["bash"];
  const config: LoadedConfig = { app, models: emptyCatalog(), providers: ProviderRegistry.empty(), dirs, rawTable: undefined };
  const workspace = characterWorkspace(config, "ada").dir;
  await mkdir(join(workspace, "notes"), { recursive: true });
  await writeFile(join(workspace, "SOUL.md"), "Ada");
  for (const name of ["a.md", "b.md", "c.md"]) await writeFile(join(workspace, "notes", name), name);
  const registry = await CharacterRegistry.create(dirs.config, dirs.data, config);
  const events: ServerMessage[] = [];
  const named: [string, string, string][] = [];
  const self = selfActions({
    registry,
    dataDir: dirs.data,
    ...(options.emits === false ? {} : { emitEvent: (message: ServerMessage) => { events.push(message); } }),
    ...(options.named === false ? {} : { nameThread: (character: string, thread: string, messages: readonly Message[]) => { named.push([character, thread, messages.map((message) => `${message.role}: ${message.content}`).join("\n")]); } }),
    now: () => NOW,
    zone: () => "UTC",
  }, "ada", "main");
  const project = (name: string, extra: { archived?: string; files?: string[] } = {}) => {
    const made = withNewProject(readProjects(dirs.data, "ada"), { name, by: "user", ...(extra.files === undefined ? {} : { files: extra.files }), ...(extra.archived === undefined ? {} : { archived: extra.archived }) }, ISO);
    writeProjects(dirs.data, "ada", made.index);
    return made.project.id;
  };
  return { dirs, registry, self, events, named, workspace, project, types: () => events.map((event) => event.type) };
}

describe("a thread the character starts", () => {
  test("is named from its first words, opens with the character's message, made by the character, and is named again from its text by the titler", async () => {
    const w = await world();
    const started = await w.self.newThread({ text: "The lamp is lit tonight, finally." });
    expect(started).toEqual({ thread: { id: "the-lamp-is-lit-tonight", created_at: expect.any(String) as string, created_by: "character", auto_label: true }, project: undefined });
    const engine = await w.registry.getOrCreate("ada", "the-lamp-is-lit-tonight");
    expect(engine.messages().map((message) => [message.role, message.content, message.timestamp, message.images])).toEqual([["assistant", "The lamp is lit tonight, finally.", ISO, []]]);
    expect(w.named, "the titler reads the character's opening message").toEqual([["ada", "the-lamp-is-lit-tonight", "assistant: The lamp is lit tonight, finally."]]);
    expect(w.types()).toEqual(["new_message", "threads_changed"]);
    expect(w.events.at(-1)).toEqual({ type: "threads_changed", character: "ada", thread: "the-lamp-is-lit-tonight" });
  });

  test("whose first words name a thread that is already there is numbered after it", async () => {
    const w = await world();
    const text = "Where do the beans go now?";
    const started: string[] = [];
    for (let n = 0; n < 3; n += 1) started.push((await w.self.newThread({ text })).thread.id);
    expect(started).toEqual(["where-do-the-beans-go", "where-do-the-beans-go-2", "where-do-the-beans-go-3"]);
    expect((await w.registry.getOrCreate("ada", "where-do-the-beans-go")).messages()).toHaveLength(1);
  });

  test("under a label is named from the label and kept so, and in a live project is put there", async () => {
    const w = await world();
    w.project("Lighthouse");
    const started = await w.self.newThread({ text: "Hello.", label: "  The Lamp  ", project: "lighthouse" });
    expect(started).toEqual({ thread: { id: "the-lamp", label: "The Lamp", created_at: expect.any(String) as string, created_by: "character", project: "lighthouse" }, project: "Lighthouse" });
    const blank = await w.self.newThread({ text: "Again.", label: "   ", project: "  " });
    expect([blank.thread.id, blank.thread.label, blank.thread.auto_label, blank.project]).toEqual(["again", undefined, true, undefined]);
    expect(w.named.map(([, thread]) => thread)).toEqual(["again"]);
  });

  test("isn't started in an archived project, or with a picture that can't be sent", async () => {
    const w = await world();
    w.project("Old", { archived: ISO });
    expect(await outcomeOf(w.self.newThread({ text: "Hi.", project: "old" }))).toThrow();
    expect(await outcomeOf(w.self.newThread({ text: "Look: ![x](missing.png)" }))).toThrow("Not started, images could not be sent:\n- ![x](missing.png): no file matches");
    expect([w.registry.listThreads("ada").map((record) => record.id), w.events]).toEqual([["main"], []]);
  });

  test("still starts with nothing listening", async () => {
    const w = await world({ named: false, emits: false });
    expect((await w.self.newThread({ text: "Quiet." })).thread.id).toBe("quiet");
  });
});

describe("the character's reminders", () => {
  test("are set from when, how often, where and what to check, made in this thread, and said to have changed", async () => {
    const w = await world();
    w.project("Garden");
    const set = await w.self.addReminder({ when: "in 2h", every: "1d", project: "garden", note: "Water.", check: "test -f dry", cwd: "notes" });
    expect(set).toEqual({ reminder: { id: 1, at: "2026-11-21T12:00:00.000Z", every: "1d", project: "garden", note: "Water.", check: "test -f dry", cwd: "notes", created_at: ISO, created_by: "character", created_in: "main" }, project: "Garden" });
    const once = await w.self.addReminder({ when: "tomorrow 9:00", every: "  ", note: "Once." });
    expect([once.reminder.at, once.reminder.every, once.project]).toEqual(["2026-11-22T09:00:00.000Z", undefined, undefined]);
    expect(w.events).toEqual([{ type: "reminders_changed", character: "ada" }, { type: "reminders_changed", character: "ada" }]);
    expect(readReminders(w.dirs.data, "ada").reminders.map((reminder) => reminder.id)).toEqual([1, 2]);
  });

  test("aren't set at a time that can't be read, at an interval that can't, or in an archived project", async () => {
    const w = await world();
    w.project("Old", { archived: ISO });
    for (const request of [{ when: "someday", note: "x" }, { when: "in 1h", every: "often", note: "x" }, { when: "in 1h", project: "old", note: "x" }]) expect(await outcomeOf(w.self.addReminder(request))).toThrow();
    expect([readReminders(w.dirs.data, "ada").reminders, w.events]).toEqual([[], []]);
  });

  test("are listed soonest first with their project's name, or its id once it's gone, and cancelled by number", async () => {
    const w = await world();
    w.project("Garden");
    writeReminders(w.dirs.data, "ada", { version: 1, next_id: 4, reminders: [
      { id: 1, at: "2026-11-23T00:00:00.000Z", note: "Late", project: "garden", created_at: ISO, created_by: "character" },
      { id: 2, at: "2026-11-22T00:00:00.000Z", note: "Soon", project: "ghost", created_at: ISO, created_by: "character" },
      { id: 3, at: "2026-11-24T00:00:00.000Z", note: "Last", created_at: ISO, created_by: "user" },
    ] });
    expect(w.self.reminders().map(({ reminder, project }) => [reminder.id, project])).toEqual([[2, "ghost"], [1, "Garden"], [3, undefined]]);
    expect((await w.self.cancelReminder(2)).note).toBe("Soon");
    expect(await outcomeOf(w.self.cancelReminder(9))).toThrow();
    expect([readReminders(w.dirs.data, "ada").reminders.map((reminder) => reminder.id), w.types()]).toEqual([[1, 3], ["reminders_changed"]]);
  });
});

describe("a reminder the character changes", () => {
  test("is read on its clock, stamped as changed by the character, said to have changed only when it did, and refused when it isn't there or can't be read", async () => {
    const w = await world();
    w.project("Garden");
    writeReminders(w.dirs.data, "ada", { version: 1, next_id: 2, reminders: [{ id: 1, at: "2026-11-23T00:00:00.000Z", note: "Water", project: "garden", every: "1d", created_at: ISO, created_by: "character" }] });
    const edited = await w.self.editReminder(1, { when: "tomorrow 9:00", note: "Water the roses", every: null });
    expect([edited.changed, edited.project, edited.reminder]).toEqual([true, "Garden", { id: 1, at: "2026-11-22T09:00:00.000Z", note: "Water the roses", project: "garden", created_at: ISO, created_by: "character", changed_at: ISO, changed_by: "character" }]);
    expect(w.types()).toEqual(["reminders_changed"]);
    expect((await w.self.editReminder(1, { note: "Water the roses" })).changed).toBe(false);
    for (const change of [{ when: "someday" }, { every: "often" }, { note: "" }]) expect(await outcomeOf(w.self.editReminder(1, change))).toThrow();
    expect(await outcomeOf(w.self.editReminder(9, { note: "x" }))).toThrow();
    expect([readReminders(w.dirs.data, "ada").reminders, w.types()]).toEqual([[edited.reminder], ["reminders_changed"]]);
  });
});

describe("the character's projects", () => {
  test("are made by the character with files that are there, and said to have changed", async () => {
    const w = await world();
    const made = await w.self.newProject({ name: "Story", instructions: "Write.", files: ["notes/a.md", "!date"] });
    expect(made).toEqual({ id: "story", name: "Story", instructions: "Write.", files: ["notes/a.md", "!date"], created_at: ISO, created_by: "character", history: [{ at: ISO, by: "character", made: true }] });
    expect(await outcomeOf(w.self.newProject({ name: "Gone", files: ["notes/nope.md"] }))).toThrow();
    expect([readProjects(w.dirs.data, "ada").projects.map((project) => project.id), w.events]).toEqual([["story"], [{ type: "projects_changed", character: "ada" }]]);
  });

  test("are edited by name or id, adding and taking away files or replacing them all, and said to have changed only when something did", async () => {
    const w = await world();
    w.project("Story", { files: ["notes/a.md", "notes/b.md"] });
    const added = await w.self.editProject("story", { add: ["notes/c.md"], remove: ["notes/a.md"] });
    expect([added.changed, added.project.files]).toEqual([true, ["notes/b.md", "notes/c.md"]]);
    const replaced = await w.self.editProject("STORY", { files: ["notes/a.md"], add: ["notes/c.md"], remove: [] });
    expect([replaced.changed, replaced.project.files]).toEqual([true, ["notes/a.md"]]);
    const renamed = await w.self.editProject("story", { name: "Tale", instructions: "Shorter.", add: [], remove: [] });
    expect([renamed.changed, renamed.project.name, renamed.project.instructions, renamed.project.files]).toEqual([true, "Tale", "Shorter.", ["notes/a.md"]]);
    const same = await w.self.editProject("Tale", { name: "Tale", add: [], remove: [] });
    expect(same.changed).toBe(false);
    expect(w.types()).toEqual(["projects_changed", "projects_changed", "projects_changed"]);
    expect(readProjects(w.dirs.data, "ada").projects[0]?.history.map(({ at: _at, ...entry }) => entry)).toEqual([
      { by: "user", made: true },
      { by: "character", added: ["notes/c.md"], removed: ["notes/a.md"] },
      { by: "character", added: ["notes/a.md"], removed: ["notes/b.md", "notes/c.md"] },
      { by: "character", renamed: "Tale" },
      { by: "character", instructions: "set" },
    ]);
    const taken = await w.self.editProject("Tale", { add: [], remove: ["notes/a.md"] });
    expect([taken.changed, taken.project.files ?? []]).toEqual([true, []]);
  });

  test("with a file that has gone can be renamed, but take on no file until it's taken away", async () => {
    const w = await world();
    w.project("Story", { files: ["notes/old.md"] });
    expect((await w.self.editProject("story", { name: "Tale", add: [], remove: [] })).project.files).toEqual(["notes/old.md"]);
    expect(await outcomeOf(w.self.editProject("story", { add: ["notes/a.md"], remove: [] }))).toThrow("- notes/old.md does not exist");
    expect((await w.self.editProject("story", { add: ["notes/a.md"], remove: ["notes/old.md"] })).project.files).toEqual(["notes/a.md"]);
    expect(await outcomeOf(w.self.editProject("nothing", { add: [], remove: [] }))).toThrow();
  });

  test("are listed with how many of their threads aren't archived", async () => {
    const w = await world();
    w.project("Story");
    w.project("Empty");
    await w.registry.createThread("ada", "one", { project: "story" });
    await w.registry.createThread("ada", "two", { project: "story" });
    await w.registry.createThread("ada", "loose", {});
    await w.registry.createThread("ada", "done", { project: "story" });
    await w.registry.archiveThread("ada", "done");
    expect(w.self.projects().map(({ project, threads }) => [project.id, threads])).toEqual([["story", 2], ["empty", 0]]);
  });
});
