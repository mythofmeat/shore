import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";

import { CommandError } from "../src/commands/errors.ts";
import { addReminder, cancelReminder, createProject, editProject, editReminder, listReminders, listProjects, renameProjectFolder, type ProjectsContext } from "../src/commands/projects.ts";
import { changeReminders, withNewReminder } from "../src/engine/reminders.ts";
import { required } from "../src/util/required.ts";
import { testTmp } from "./support/tmp.ts";

const NOW = "2026-11-18T14:30:00.000Z";

async function context(resolveFiles: ProjectsContext["resolveFiles"] = async (files) => await Promise.resolve(files.map((file) => `notes/${file}`))): Promise<{ ctx: ProjectsContext; told: string[] }> {
  const told: string[] = [];
  return { told, ctx: { data: await mkdtemp(testTmp("project-commands-")), character: "ada", resolveFiles, threads: { listed: () => [], archive: async () => await Promise.resolve([]), unarchive: async () => await Promise.resolve([]) }, changed: (what) => { told.push(what); }, now: () => Date.parse(NOW) } };
}

async function refusal(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error instanceof CommandError ? [error.code, error.message] : error;
  }
  return undefined;
}

test("a project the user makes has its files found, is stamped as theirs, says the projects changed and comes back in the listing, with instructions and archived only when it has them", async () => {
  const { ctx, told } = await context();
  await createProject(ctx, { name: "Garden", instructions: "Keep it short", files: ["beds.md"] });
  const listing = await createProject(ctx, { name: "Club" });
  expect(told).toEqual(["projects", "projects"]);
  expect(listing).toEqual({ character: "ada", projects: [
    { id: "garden", name: "Garden", instructions: "Keep it short", files: ["notes/beds.md"], created_at: NOW, created_by: "user", history: [{ at: NOW, by: "user", made: true }] },
    { id: "club", name: "Club", files: [], created_at: NOW, created_by: "user", history: [{ at: NOW, by: "user", made: true }] },
  ] });
  expect(listProjects(ctx)).toEqual(listing);
});

test("an edit sets and clears instructions, archives, and says the projects changed; an unknown project is not found, an archived one or a bad name is refused, and anything else is thrown as it was", async () => {
  const { ctx, told } = await context();
  await createProject(ctx, { name: "Garden" });
  told.length = 0;
  const set = await editProject(ctx, { id: "garden", instructions: "Water on Sundays" });
  expect(set.projects[0]?.instructions).toBe("Water on Sundays");
  const cleared = await editProject(ctx, { id: "garden", instructions: null, files: ["plan.md"] });
  expect([cleared.projects[0]?.instructions, cleared.projects[0]?.files]).toEqual([undefined, ["notes/plan.md"]]);
  const archived = await editProject(ctx, { id: "garden", archived: true });
  expect(archived.projects[0]?.archived).toBe(NOW);
  expect(told).toEqual(["projects", "projects", "projects"]);

  expect(await refusal(() => editProject(ctx, { id: "garden", name: "Allotment" }))).toEqual(["invalid_request", "\"Garden\" is archived. Unarchive it before editing."]);
  expect(await refusal(() => editProject(ctx, { id: "orchard", name: "Orchard" }))).toEqual(["not_found", expect.stringContaining("orchard")]);
  expect(await refusal(() => createProject(ctx, { name: "   " }))).toEqual(["invalid_request", expect.any(String)]);
  const broken = new Error("the disk is gone");
  const failing = await context(async () => { await Promise.resolve(); throw broken; });
  expect(await refusal(() => createProject(failing.ctx, { name: "Garden", files: ["beds.md"] }))).toBe(broken);
  expect(await refusal(() => editProject(failing.ctx, { id: "garden", files: ["beds.md"] }))).toBe(broken);
  expect(failing.told).toEqual([]);
});

test("a project's model and effort are trimmed and listed, kept when left out, and cleared by null or an empty value", async () => {
  const { ctx } = await context();
  const shown = (listing: { projects: { chat_model?: string; reasoning_effort?: string }[] }) => [listing.projects[0]?.chat_model, listing.projects[0]?.reasoning_effort];
  expect(shown(await createProject(ctx, { name: "Garden", model: " anthropic:fable ", effort: " high " }))).toEqual(["anthropic:fable", "high"]);
  expect(shown(await editProject(ctx, { id: "garden", name: "Allotment" }))).toEqual(["anthropic:fable", "high"]);
  expect(shown(await editProject(ctx, { id: "garden", model: null }))).toEqual([undefined, "high"]);
  expect(shown(await editProject(ctx, { id: "garden", effort: null }))).toEqual([undefined, undefined]);
  await editProject(ctx, { id: "garden", model: "anthropic:opus", effort: "low" });
  expect(shown(await editProject(ctx, { id: "garden", model: " ", effort: "" }))).toEqual([undefined, undefined]);
  const bare = await createProject(ctx, { name: "Club", model: null, effort: " " });
  expect([bare.projects[1]?.chat_model, bare.projects[1]?.reasoning_effort]).toEqual([undefined, undefined]);
});

test("archiving a project says which threads went with it and bringing it back says which came back, and the projects are said to have changed even when its threads can't follow", async () => {
  const { ctx, told } = await context();
  await createProject(ctx, { name: "Garden" });
  const asked: unknown[] = [];
  ctx.threads = {
    listed: () => [{ project: "garden" }, { project: "kitchen" }, { project: "kitchen", archived: NOW }],
    archive: async ({ id, archived }) => { asked.push(["archive", id, archived, told.length]); return await Promise.resolve(["beans"]); },
    unarchive: async (...args) => { asked.push(["unarchive", ...args]); return await Promise.resolve(["beans"]); },
  };
  expect(await editProject(ctx, { id: "garden", instructions: "Keep it short" })).not.toHaveProperty("threads");
  expect((await editProject(ctx, { id: "garden", archived: true })).threads).toEqual(["beans"]);
  expect((await editProject(ctx, { id: "Garden", archived: false })).threads).toEqual(["beans"]);
  expect([asked, told]).toEqual([[["archive", "garden", NOW, 2], ["unarchive", "garden", NOW]], ["projects", "projects", "projects", "projects"]]);

  const broken = new Error("the disk is gone");
  ctx.threads.archive = async () => { await Promise.resolve(); throw broken; };
  expect(await refusal(() => editProject(ctx, { id: "garden", archived: true }))).toBe(broken);
  expect([listProjects(ctx).projects[0]?.archived, told.length]).toEqual([NOW, 5]);
});

test("a project that holds every thread the character still has can't be archived, unless there are none to keep", async () => {
  const { ctx, told } = await context();
  await createProject(ctx, { name: "Garden" });
  told.length = 0;
  for (const live of [1, 2]) {
    ctx.threads.listed = () => [...Array.from({ length: live }, () => ({ project: "garden" })), { project: "kitchen", archived: NOW }];
    expect(await refusal(() => editProject(ctx, { id: "garden", archived: true })), `with ${String(live)} in it`).toEqual(["invalid_request", "Every thread ada has is in \"Garden\", so it can't be archived. Start another thread first."]);
  }
  expect([listProjects(ctx).projects[0]?.archived, told]).toEqual([undefined, []]);
  expect((await editProject(ctx, { id: "garden", name: "Allotment" })).projects[0]?.name).toBe("Allotment");
  ctx.threads.listed = () => [{ project: "garden", archived: NOW }];
  expect((await editProject(ctx, { id: "garden", archived: true })).projects[0]?.archived).toBe(NOW);
});

test("a project's folder is given when it is made, changed or cleared by an edit, and renamed with every project in it; a folder no project is in is not found, and a bad name is refused", async () => {
  const { ctx, told } = await context();
  await createProject(ctx, { name: "Saltmarsh", folder: " rp " });
  await createProject(ctx, { name: "Garden", folder: null });
  const moved = await editProject(ctx, { id: "garden", folder: "RP" });
  expect(moved.projects.map((each) => each.folder)).toEqual(["rp", "rp"]);
  expect(moved.projects[1]?.history.at(-1)).toEqual({ at: NOW, by: "user", folder: "rp" });
  const renamed = await renameProjectFolder(ctx, { from: "rp", to: "Roleplay" });
  expect(renamed.projects.map((each) => each.folder)).toEqual(["Roleplay", "Roleplay"]);
  expect((await editProject(ctx, { id: "garden", folder: null })).projects.map((each) => each.folder)).toEqual(["Roleplay", undefined]);
  expect((await renameProjectFolder(ctx, { from: "roleplay" })).projects.map((each) => each.folder)).toEqual([undefined, undefined]);
  expect(told).toEqual(["projects", "projects", "projects", "projects", "projects", "projects"]);
  expect(await refusal(() => renameProjectFolder(ctx, { from: "rp", to: "x" }))).toEqual(["not_found", "Folder not found: \"rp\"."]);
  expect(await refusal(() => editProject(ctx, { id: "garden", folder: "x".repeat(41) }))).toEqual(["invalid_request", "Folder name exceeds 40 characters."]);
  expect(told.length).toBe(6);
});

test("reminders are listed soonest first, and cancelling one takes it out and says the reminders changed, or says it isn't there", async () => {
  const { ctx, told } = await context();
  const now = Date.parse(NOW);
  await changeReminders(ctx.data, ctx.character, (index) => {
    const first = withNewReminder(index, { at: now + 7_200_000, note: "later", by: "character" }, now);
    return { index: withNewReminder(first.index, { at: now + 3_600_000, note: "sooner", by: "user" }, now).index, value: undefined };
  });
  expect(listReminders(ctx).reminders.map((reminder) => [reminder.id, reminder.note])).toEqual([[2, "sooner"], [1, "later"]]);
  const left = await cancelReminder(ctx, { id: 2 });
  expect([left.character, left.reminders.map((reminder) => reminder.id), told]).toEqual(["ada", [1], ["reminders"]]);
  expect(await refusal(() => cancelReminder(ctx, { id: 9 }))).toEqual(["not_found", expect.stringContaining("9")]);
  expect(told).toEqual(["reminders"]);
});

test("the user adds a reminder with a repeat, a project and a check when given, its folder only beside a check, and is stamped as having made it", async () => {
  const { ctx, told } = await context();
  ctx.zone = () => "America/New_York";
  const { projects: [garden] } = await createProject(ctx, { name: "Garden" });
  told.length = 0;
  const made = { created_at: NOW, created_by: "user" as const };
  const listing = await addReminder(ctx, { when: "tomorrow 9:00", note: " Water the roses ", every: " 1d ", project: "Garden", check: " ./dry ", cwd: " beds " });
  expect(listing).toEqual({ character: "ada", reminders: [{ id: 1, at: "2026-11-19T14:00:00.000Z", note: "Water the roses", every: "1d", project: required(garden).id, check: "./dry", cwd: "beds", ...made }] });
  expect(told).toEqual(["reminders"]);
  const plain = { at: "2026-11-18T15:30:00.000Z", note: "Sweep", ...made };
  await addReminder(ctx, { when: "in 1h", note: "Sweep" });
  await addReminder(ctx, { when: "in 1h", note: "Sweep", every: null, project: null, check: null, cwd: "beds" });
  await addReminder(ctx, { when: "in 1h", note: "Sweep", every: " ", project: " ", check: " ", cwd: "beds" });
  await addReminder(ctx, { when: "in 1h", note: "Sweep", check: "./dry", cwd: " " });
  expect(listReminders(ctx).reminders.slice(0, 4)).toEqual([{ id: 2, ...plain }, { id: 3, ...plain }, { id: 4, ...plain }, { id: 5, ...plain, check: "./dry" }]);
  told.length = 0;
  for (const bad of [{ when: "whenever" }, { every: "monthly" }, { note: " " }]) {
    expect(await refusal(() => addReminder(ctx, { when: "in 1h", note: "Sweep", ...bad }))).toEqual(["invalid_request", expect.any(String)]);
  }
  expect([told, listReminders(ctx).reminders.length]).toEqual([[], 5]);
});

test("the user changes a reminder by its number, read on the clock of the zone given, and is stamped as having changed it; nothing new says nothing changed, and a bad change is refused or not found", async () => {
  const { ctx, told } = await context();
  ctx.zone = () => "America/New_York";
  const now = Date.parse(NOW);
  await changeReminders(ctx.data, ctx.character, (index) => ({ index: withNewReminder(index, { at: now + 3_600_000, every: { count: 1, unit: "d" }, note: "Water", check: "./dry", cwd: "beds", by: "character" }, now).index, value: undefined }));
  const listing = await editReminder(ctx, { id: 1, when: "tomorrow 9:00", note: " Water the roses ", every: null, check: "./wet", cwd: null });
  expect(listing).toEqual({ character: "ada", reminders: [{ id: 1, at: "2026-11-19T14:00:00.000Z", note: "Water the roses", check: "./wet", created_at: NOW, created_by: "character", changed_at: NOW, changed_by: "user" }] });
  expect(told).toEqual(["reminders"]);
  expect(await editReminder(ctx, { id: 1, note: "Water the roses" })).toEqual(listing);
  expect(told, "a change to what it already is says nothing changed").toEqual(["reminders"]);
  expect(await refusal(() => editReminder(ctx, { id: 9, note: "x" }))).toEqual(["not_found", expect.stringContaining("9")]);
  const { projects: [garden] } = await createProject(ctx, { name: "Garden" });
  await createProject(ctx, { name: "Shed" });
  await editProject(ctx, { id: "Shed", archived: true });
  told.length = 0;
  expect((await editReminder(ctx, { id: 1, project: " garden " })).reminders[0]).toMatchObject({ note: "Water the roses", project: garden?.id });
  expect((await editReminder(ctx, { id: 1, note: "Water the roses" })).reminders[0], "a project left out is kept").toHaveProperty("project", garden?.id);
  for (const project of ["Shed", "Nowhere"]) expect(await refusal(() => editReminder(ctx, { id: 1, project }))).toEqual([expect.any(String), expect.any(String)]);
  expect((await editReminder(ctx, { id: 1, project: null })).reminders[0]).not.toHaveProperty("project");
  expect(told).toEqual(["reminders", "reminders"]);
  told.splice(0, 2, "reminders");
  for (const bad of [{ when: "whenever" }, { when: "2026-11-18 09:00" }, { every: "monthly" }, { note: " " }]) {
    expect(await refusal(() => editReminder(ctx, { id: 1, ...bad }))).toEqual(["invalid_request", expect.any(String)]);
  }
  expect(told).toEqual(["reminders"]);
});
