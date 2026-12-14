import { AlarmError, changeAlarms, readAlarms, upcoming, withoutAlarm, type AlarmsIndex } from "../engine/alarms.ts";
import { changeProjects, ProjectError, readProjects, withFolderRenamed, withNewProject, withProjectEdit, type ProjectRecord } from "../engine/projects.ts";
import type { OperationInput, OperationResult } from "../operations/types.ts";
import type { AlarmView, ProjectView } from "../protocol/operations.ts";
import { invalidRequest, notFound } from "./errors.ts";

export interface ProjectsContext {
  data: string;
  character: string;
  resolveFiles: (files: readonly string[]) => Promise<string[]>;
  changed?: (what: "projects" | "alarms") => void;
  now?: (() => number) | undefined;
}

function refused(error: unknown): unknown {
  if (error instanceof ProjectError && error.kind === "archived") return invalidRequest(`${error.text?.values["project"] ?? "The project"} is archived. Unarchive it to change it.`);
  if (error instanceof ProjectError) return error.kind === "not_found" ? notFound(error.message) : invalidRequest(error.message);
  if (error instanceof AlarmError) return notFound(error.message);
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
    created_at: project.created_at,
    created_by: project.created_by,
    ...(project.archived === undefined ? {} : { archived: project.archived }),
    history: project.history.map((change) => ({ ...change })),
  };
}

export function listProjects(ctx: ProjectsContext): OperationResult<"list_projects"> {
  return { character: ctx.character, projects: readProjects(ctx.data, ctx.character).projects.map(projectView) };
}

function chosenModel(model: string | null | undefined): string | null | undefined {
  return model?.trim() === "" ? null : model?.trim();
}

function stamp(ctx: ProjectsContext): string {
  return new Date((ctx.now ?? Date.now)()).toISOString();
}

export async function createProject(ctx: ProjectsContext, args: OperationInput<"create_project">): Promise<OperationResult<"create_project">> {
  try {
    const files = await ctx.resolveFiles(args.files ?? []);
    await changeProjects(ctx.data, ctx.character, (index) => {
      const made = withNewProject(index, { name: args.name, folder: args.folder ?? undefined, instructions: args.instructions ?? undefined, files, chat_model: chosenModel(args.model) ?? undefined, by: "user" }, stamp(ctx));
      return { index: made.index, value: undefined };
    });
  } catch (error) {
    throw refused(error);
  }
  ctx.changed?.("projects");
  return listProjects(ctx);
}

export async function editProject(ctx: ProjectsContext, args: OperationInput<"edit_project">): Promise<OperationResult<"edit_project">> {
  try {
    const files = args.files === undefined || args.files === null ? undefined : await ctx.resolveFiles(args.files);
    await changeProjects(ctx.data, ctx.character, (index) => {
      const made = withProjectEdit(index, args.id, {
        name: args.name ?? undefined,
        folder: args.folder,
        instructions: args.instructions,
        files,
        chat_model: chosenModel(args.model),
        archived: args.archived ?? undefined,
      }, "user", stamp(ctx));
      return { index: made.index, value: undefined };
    });
  } catch (error) {
    throw refused(error);
  }
  ctx.changed?.("projects");
  return listProjects(ctx);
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

export function alarmViews(index: AlarmsIndex): AlarmView[] {
  return upcoming(index).map(({ waking, ...alarm }) => waking?.failed === undefined ? alarm : { ...alarm, wake_failed: { ...waking.failed, thread: waking.thread } });
}

export function listAlarms(ctx: ProjectsContext): OperationResult<"list_alarms"> {
  return { character: ctx.character, alarms: alarmViews(readAlarms(ctx.data, ctx.character)) };
}

export async function cancelAlarm(ctx: ProjectsContext, args: OperationInput<"cancel_alarm">): Promise<OperationResult<"cancel_alarm">> {
  try {
    await changeAlarms(ctx.data, ctx.character, (index) => ({ index: withoutAlarm(index, args.id).index, value: undefined }));
  } catch (error) {
    throw refused(error);
  }
  ctx.changed?.("alarms");
  return listAlarms(ctx);
}
