import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";

import { CommandError } from "../src/commands/errors.ts";
import { cancelAlarm, createProject, editProject, listAlarms, listProjects, type ProjectsContext } from "../src/commands/projects.ts";
import { changeAlarms, withNewAlarm } from "../src/engine/alarms.ts";
import { testTmp } from "./support/tmp.ts";

const NOW = "2026-11-18T14:30:00.000Z";

async function context(resolveFiles: ProjectsContext["resolveFiles"] = async (files) => await Promise.resolve(files.map((file) => `notes/${file}`))): Promise<{ ctx: ProjectsContext; told: string[] }> {
  const told: string[] = [];
  return { told, ctx: { data: await mkdtemp(testTmp("project-commands-")), character: "ada", resolveFiles, changed: (what) => { told.push(what); }, now: () => Date.parse(NOW) } };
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

  expect(await refusal(() => editProject(ctx, { id: "garden", name: "Allotment" }))).toEqual(["invalid_request", "\"Garden\" is archived. Unarchive it to change it."]);
  expect(await refusal(() => editProject(ctx, { id: "orchard", name: "Orchard" }))).toEqual(["not_found", expect.stringContaining("orchard")]);
  expect(await refusal(() => createProject(ctx, { name: "   " }))).toEqual(["invalid_request", expect.any(String)]);
  const broken = new Error("the disk is gone");
  const failing = await context(async () => { await Promise.resolve(); throw broken; });
  expect(await refusal(() => createProject(failing.ctx, { name: "Garden", files: ["beds.md"] }))).toBe(broken);
  expect(await refusal(() => editProject(failing.ctx, { id: "garden", files: ["beds.md"] }))).toBe(broken);
  expect(failing.told).toEqual([]);
});

test("alarms are listed soonest first, and cancelling one takes it out and says the alarms changed, or says it isn't there", async () => {
  const { ctx, told } = await context();
  const now = Date.parse(NOW);
  await changeAlarms(ctx.data, ctx.character, (index) => {
    const first = withNewAlarm(index, { at: now + 7_200_000, note: "later", by: "character" }, now);
    return { index: withNewAlarm(first.index, { at: now + 3_600_000, note: "sooner", by: "user" }, now).index, value: undefined };
  });
  expect(listAlarms(ctx).alarms.map((alarm) => [alarm.id, alarm.note])).toEqual([[2, "sooner"], [1, "later"]]);
  const left = await cancelAlarm(ctx, { id: 2 });
  expect([left.character, left.alarms.map((alarm) => alarm.id), told]).toEqual(["ada", [1], ["alarms"]]);
  expect(await refusal(() => cancelAlarm(ctx, { id: 9 }))).toEqual(["not_found", expect.stringContaining("9")]);
  expect(told).toEqual(["alarms"]);
});
