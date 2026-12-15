import { ReminderError, reminderErrorText, type ReminderRecord } from "../engine/reminders.ts";
import { formatWallClock } from "../engine/wall_clock.ts";
import { ProjectError, projectErrorText, type ProjectRecord } from "../engine/projects.ts";
import { hostZone } from "../ledger/zoned.ts";
import type { Texts } from "../texts/texts.ts";
import type { ToolContext } from "./dispatch.ts";
import { errorText, ToolIoError } from "./errors.ts";
import type { SelfActions } from "./self_actions.ts";
import type { SelfAnswer, SelfCommand, SelfRun } from "./self_desk.ts";

function given(input: Record<string, unknown>, key: string): string | undefined {
  const value = input[key];
  return typeof value === "string" ? value : undefined;
}

function words(input: Record<string, unknown>, key: string): string[] {
  const value = input[key];
  return Array.isArray(value) ? value.filter((each): each is string => typeof each === "string") : [];
}

function when(texts: Texts, iso: string): string {
  const at = Date.parse(iso);
  return Number.isNaN(at) ? iso : formatWallClock(texts, at, hostZone());
}

function actions(ctx: ToolContext): SelfActions {
  if (ctx.self === undefined) throw new ToolIoError(ctx.texts.always("self_unavailable"));
  if (ctx.dryRun === true) throw new ToolIoError(ctx.texts.always("tool_dry_run", { tool: "shore self" }));
  return ctx.self;
}

async function thread(input: Record<string, unknown>, ctx: ToolContext): Promise<string> {
  const text = given(input, "text")?.trim() ?? "";
  if (text === "") throw new ToolIoError(ctx.texts.always("self_thread_no_text"));
  const started = await actions(ctx).newThread({ text, project: given(input, "project"), label: given(input, "label") });
  return ctx.texts.always("self_thread_started", { thread: started.thread.id, label: started.thread.label ?? started.thread.id, project: started.project, user: ctx.userName });
}

function reminderLine(texts: Texts, record: ReminderRecord, projectName: string | undefined): string {
  return texts.always("self_reminder_line", {
    id: String(record.id),
    when: when(texts, record.at),
    every: record.every,
    project: projectName,
    check: record.check,
    note: record.note,
    failed: record.failed?.text,
    failed_at: record.failed === undefined ? undefined : when(texts, record.failed.at),
    wake_failed: record.waking?.failed?.text,
    wake_failed_at: record.waking?.failed === undefined ? undefined : when(texts, record.waking.failed.at),
  });
}

function cleared(input: Record<string, unknown>, key: string): string | null | undefined {
  const value = given(input, key);
  return value === "" ? null : value;
}

function reminderId(input: Record<string, unknown>, texts: Texts): number {
  const id = Number(given(input, "id")?.replace(/^#/, ""));
  if (!Number.isSafeInteger(id) || id < 1) throw new ToolIoError(texts.always("self_reminder_id_form"));
  return id;
}

async function reminder(input: Record<string, unknown>, ctx: ToolContext): Promise<string> {
  const texts = ctx.texts;
  switch (given(input, "action")) {
    case "list": {
      const listed = actions(ctx).reminders();
      return listed.length === 0 ? texts.always("self_reminder_none") : listed.map((each) => reminderLine(texts, each.reminder, each.project)).join("\n");
    }
    case "edit": {
      const id = reminderId(input, texts);
      const change = { when: given(input, "when"), note: given(input, "note"), every: cleared(input, "every"), check: cleared(input, "check"), cwd: cleared(input, "cwd") };
      if (Object.values(change).every((value) => value === undefined)) throw new ToolIoError(texts.always("self_reminder_edit_nothing"));
      const edited = await actions(ctx).editReminder(id, change);
      if (!edited.changed) return texts.always("self_reminder_unchanged", { id: String(id) });
      return texts.always("self_reminder_changed", { id: String(id), when: when(texts, edited.reminder.at), every: edited.reminder.every, project: edited.project, check: edited.reminder.check });
    }
    case "cancel": {
      const cancelled = await actions(ctx).cancelReminder(reminderId(input, texts));
      return texts.always("self_reminder_cancelled", { id: String(cancelled.id), note: cancelled.note });
    }
    default: {
      const at = given(input, "when");
      if (at === undefined || at.trim() === "") throw new ToolIoError(texts.always("self_reminder_no_when"));
      const set = await actions(ctx).addReminder({
        when: at,
        note: given(input, "note") ?? "",
        every: given(input, "every"),
        project: given(input, "project"),
        check: given(input, "check"),
        cwd: given(input, "cwd"),
      });
      return texts.always("self_reminder_set", { id: String(set.reminder.id), when: when(texts, set.reminder.at), every: set.reminder.every, project: set.project, check: set.reminder.check });
    }
  }
}

function fileList(record: ProjectRecord): string | undefined {
  return record.files === undefined || record.files.length === 0 ? undefined : record.files.join(", ");
}

async function project(input: Record<string, unknown>, ctx: ToolContext): Promise<string> {
  const texts = ctx.texts;
  switch (given(input, "action")) {
    case "list": {
      const listed = actions(ctx).projects();
      if (listed.length === 0) return texts.always("self_project_none");
      return listed.map(({ project: each, threads }) => texts.always("self_project_line", {
        name: each.name,
        project: each.id,
        folder: each.folder,
        archived: each.archived === undefined ? undefined : "yes",
        count: String(threads),
        one: threads === 1 ? "yes" : undefined,
        instructions: each.instructions,
        files: fileList(each),
      })).join("\n");
    }
    case "edit": {
      const ref = given(input, "project");
      if (ref === undefined || ref.trim() === "") throw new ToolIoError(texts.always("self_project_no_name"));
      const instructions = input["instructions"];
      const folder = input["folder"];
      const files = input["files"];
      const before = actions(ctx).projects().find(({ project: each }) => each.id === ref || each.name.toLowerCase() === ref.trim().toLowerCase())?.project;
      const { project: after, changed } = await actions(ctx).editProject(ref, {
        name: given(input, "name"),
        folder: typeof folder === "string" ? folder === "" ? null : folder : undefined,
        instructions: typeof instructions === "string" ? instructions === "" ? null : instructions : undefined,
        files: Array.isArray(files) ? words(input, "files") : undefined,
        add: words(input, "add"),
        remove: words(input, "remove"),
      });
      if (!changed) return texts.always("self_project_unchanged", { name: after.name });
      const changes = [
        before !== undefined && before.name !== after.name ? texts.always("self_change_name", { name: after.name }) : undefined,
        before !== undefined && before.folder !== after.folder ? texts.always("self_change_folder", { folder: after.folder }) : undefined,
        before !== undefined && before.instructions !== after.instructions
          ? texts.always("self_change_instructions", { set: before.instructions === undefined ? "yes" : undefined, cleared: after.instructions === undefined ? "yes" : undefined })
          : undefined,
        before !== undefined && (before.files ?? []).join("\n") !== (after.files ?? []).join("\n") ? texts.always("self_change_files", { files: fileList(after) }) : undefined,
      ].filter((each) => each !== undefined);
      return texts.always("self_project_changed", { name: after.name, changes: changes.join("; ") });
    }
    default: {
      const made = await actions(ctx).newProject({ name: given(input, "name") ?? "", folder: given(input, "folder"), instructions: given(input, "instructions"), files: words(input, "files") });
      return texts.always("self_project_made", { name: made.name, project: made.id, folder: made.folder, files: fileList(made) });
    }
  }
}

async function answer(command: SelfCommand, input: Record<string, unknown>, ctx: ToolContext): Promise<string> {
  switch (command) {
    case "thread":
      return await thread(input, ctx);
    case "reminder":
      return await reminder(input, ctx);
    case "project":
      return await project(input, ctx);
  }
}

function failure(ctx: ToolContext, error: unknown): string {
  if (error instanceof ReminderError) return reminderErrorText(ctx.texts, error);
  if (error instanceof ProjectError) return projectErrorText(ctx.texts, error, { user: ctx.userName });
  return errorText(ctx.texts, error);
}

export async function runSelfCommand(command: SelfCommand, input: Record<string, unknown>, ctx: ToolContext): Promise<SelfAnswer> {
  try {
    return { output: await answer(command, input, ctx), failed: false };
  } catch (error) {
    return { output: failure(ctx, error), failed: true };
  }
}

export function selfRunner(ctx: ToolContext): SelfRun {
  return async (command, input) => await runSelfCommand(command, input, ctx);
}
