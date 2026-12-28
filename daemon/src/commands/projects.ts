import { ReminderError, changeReminders, readReminders, requireEdit, requireEvery, requireWhen, upcoming, withNewReminder, withoutReminder, withReminderEdit, type RemindersIndex } from "../engine/reminders.ts";
import { hostZone } from "../ledger/zoned.ts";
import { changeProjects, ProjectError, readProjects, requireLiveProject, requireProject, withFolderRenamed, withNewProject, withProjectEdit, type ProjectRecord } from "../engine/projects.ts";
import { threadsTheCharacterSees, type ThreadRecord } from "../engine/threads.ts";
import type { OperationInput, OperationResult } from "../operations/types.ts";
import type { ReminderView, ProjectView } from "../protocol/operations.ts";
import { invalidRequest, notFound } from "./errors.ts";

export interface ProjectThreads {
  listed: () => readonly Pick<ThreadRecord, "archived" | "project">[];
  archive: (project: ProjectRecord) => Promise<string[]>;
  unarchive: (project: string, archived: string) => Promise<string[]>;
}

export interface ProjectsContext {
  data: string;
  character: string;
  resolveFiles: (files: readonly string[]) => Promise<string[]>;
  threads: ProjectThreads;
  changed?: (what: "projects" | "reminders") => void;
  now?: (() => number) | undefined;
  zone?: (() => string) | undefined;
}

function refused(error: unknown): unknown {
  if (error instanceof ProjectError && error.kind === "archived") return invalidRequest(`${error.text?.values["project"] ?? "Project"} is archived. Unarchive it before editing.`);
  if (error instanceof ProjectError) return error.kind === "not_found" ? notFound(error.message) : invalidRequest(error.message);
  if (error instanceof ReminderError) return error.kind === "not_found" ? notFound(error.message) : invalidRequest(error.message);
  return error;
}

function projectView(project: ProjectRecord): ProjectView {
  return {
    id: project.id,
    name: project.name,
    ...(project.folder === undefined ? {} : { folder: project.folder }),
    ...(project.instructions === undefined ? {} : { instructions: project.instructions }),
    files: project.files ?? [],
    ...(project.chat_model === undefined ? {} : { chat_model: project.chat_model }),
    ...(project.reasoning_effort === undefined ? {} : { reasoning_effort: project.reasoning_effort }),
    created_at: project.created_at,
    created_by: project.created_by,
    ...(project.archived === undefined ? {} : { archived: project.archived }),
    history: project.history.map((change) => ({ ...change })),
  };
}

export function listProjects(ctx: ProjectsContext): OperationResult<"list_projects"> {
  return { character: ctx.character, projects: readProjects(ctx.data, ctx.character).projects.map(projectView) };
}

function chosen(value: string | null | undefined): string | null | undefined {
  return value === undefined ? undefined : value?.trim() || null;
}

function stamp(ctx: ProjectsContext): string {
  return new Date((ctx.now ?? Date.now)()).toISOString();
}

export async function createProject(ctx: ProjectsContext, args: OperationInput<"create_project">): Promise<OperationResult<"create_project">> {
  try {
    const files = await ctx.resolveFiles(args.files ?? []);
    await changeProjects(ctx.data, ctx.character, (index) => {
      const made = withNewProject(index, { name: args.name, folder: args.folder ?? undefined, instructions: args.instructions ?? undefined, files, chat_model: chosen(args.model) ?? undefined, reasoning_effort: chosen(args.effort) ?? undefined, by: "user" }, stamp(ctx));
      return { index: made.index, value: undefined };
    });
  } catch (error) {
    throw refused(error);
  }
  ctx.changed?.("projects");
  return listProjects(ctx);
}

function requireThreadsElsewhere(ctx: ProjectsContext, project: ProjectRecord): void {
  const live = threadsTheCharacterSees(ctx.threads.listed());
  if (live.length > 0 && live.every((thread) => thread.project === project.id)) throw invalidRequest(`Every thread ${ctx.character} has is in ${JSON.stringify(project.name)}, so it can't be archived. Start another thread first.`);
}

async function threadsFollowing(ctx: ProjectsContext, before: ProjectRecord, after: ProjectRecord): Promise<string[]> {
  if (after.archived !== undefined) return await ctx.threads.archive(after);
  return before.archived === undefined ? [] : await ctx.threads.unarchive(after.id, before.archived);
}

export async function editProject(ctx: ProjectsContext, args: OperationInput<"edit_project">): Promise<OperationResult<"edit_project">> {
  let threads: string[];
  try {
    const files = args.files === undefined || args.files === null ? undefined : await ctx.resolveFiles(args.files);
    const { before, after } = await changeProjects(ctx.data, ctx.character, (index) => {
      const made = withProjectEdit(index, args.id, {
        name: args.name ?? undefined,
        folder: args.folder,
        instructions: args.instructions,
        files,
        chat_model: chosen(args.model),
        reasoning_effort: chosen(args.effort),
        archived: args.archived ?? undefined,
      }, "user", stamp(ctx));
      if (made.project.archived !== undefined) requireThreadsElsewhere(ctx, made.project);
      return { index: made.index, value: { before: requireProject(index, args.id), after: made.project } };
    });
    try {
      threads = await threadsFollowing(ctx, before, after);
    } finally {
      ctx.changed?.("projects");
    }
  } catch (error) {
    throw refused(error);
  }
  return { ...listProjects(ctx), ...(threads.length === 0 ? {} : { threads }) };
}

export async function renameProjectFolder(ctx: ProjectsContext, args: OperationInput<"rename_project_folder">): Promise<OperationResult<"rename_project_folder">> {
  try {
    await changeProjects(ctx.data, ctx.character, (index) => ({ index: withFolderRenamed(index, args.from, args.to, "user", stamp(ctx)).index, value: undefined }));
  } catch (error) {
    throw refused(error);
  }
  ctx.changed?.("projects");
  return listProjects(ctx);
}

export function reminderViews(index: RemindersIndex): ReminderView[] {
  return upcoming(index).map(({ waking, ...reminder }) => ({
    ...reminder,
    ...(waking?.failed === undefined || waking.thread === undefined ? {} : { wake_failed: { ...waking.failed, thread: waking.thread } }),
    ...(waking?.paused === undefined ? {} : { wake_paused: waking.paused }),
  }));
}

export function listReminders(ctx: ProjectsContext): OperationResult<"list_reminders"> {
  return { character: ctx.character, reminders: reminderViews(readReminders(ctx.data, ctx.character)) };
}

function projectOf(ctx: ProjectsContext, named: string | null | undefined): string | undefined {
  const ref = named?.trim() ?? "";
  return ref === "" ? undefined : requireLiveProject(readProjects(ctx.data, ctx.character), ref).id;
}

export async function addReminder(ctx: ProjectsContext, args: OperationInput<"add_reminder">): Promise<OperationResult<"add_reminder">> {
  const now = (ctx.now ?? Date.now)();
  try {
    const at = requireWhen(args.when, now, (ctx.zone ?? hostZone)());
    const every = args.every === undefined || args.every === null || args.every.trim() === "" ? undefined : requireEvery(args.every);
    const project = projectOf(ctx, args.project);
    const check = args.check?.trim() || undefined;
    const cwd = check === undefined ? undefined : args.cwd?.trim() || undefined;
    await changeReminders(ctx.data, ctx.character, (index) => {
      const made = withNewReminder(index, { at, every, project, note: args.note, check, cwd, by: "user" }, now);
      return { index: made.index, value: undefined };
    });
  } catch (error) {
    throw refused(error);
  }
  ctx.changed?.("reminders");
  return listReminders(ctx);
}

export async function cancelReminder(ctx: ProjectsContext, args: OperationInput<"cancel_reminder">): Promise<OperationResult<"cancel_reminder">> {
  try {
    await changeReminders(ctx.data, ctx.character, (index) => ({ index: withoutReminder(index, args.id).index, value: undefined }));
  } catch (error) {
    throw refused(error);
  }
  ctx.changed?.("reminders");
  return listReminders(ctx);
}

export async function editReminder(ctx: ProjectsContext, args: OperationInput<"edit_reminder">): Promise<OperationResult<"edit_reminder">> {
  const now = (ctx.now ?? Date.now)();
  let changed: boolean;
  try {
    const edit = { ...requireEdit(args, now, (ctx.zone ?? hostZone)()), ...(args.project === undefined ? {} : { project: projectOf(ctx, args.project) ?? null }) };
    changed = await changeReminders(ctx.data, ctx.character, (index) => {
      const made = withReminderEdit(index, args.id, edit, "user", now);
      return { index: made.index, value: made.changed };
    });
  } catch (error) {
    throw refused(error);
  }
  if (changed) ctx.changed?.("reminders");
  return listReminders(ctx);
}
