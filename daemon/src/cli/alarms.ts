import type { OperationInput, OperationName, OperationResult } from "../operations/types.ts";
import type { AlarmListing, AlarmView, ProjectListing, ProjectView } from "../protocol/operations.ts";
import { screenOf, type Screen } from "./drawing.ts";
import { connect } from "./session.ts";
import { clearable, cleared, flag, list, text, toggle, wholeNumber, U32_MAX, type CommandSpec, type Invocation } from "./spec.ts";
import { localTimestamp } from "./status.ts";
import { printJson } from "./terminal.ts";
import { empty, Rows, section } from "./vocab.ts";

const DOT = " · ";

function firstLine(value: string): string {
  return value.split("\n")[0] ?? "";
}

export function alarmFacts(alarm: AlarmView): string {
  return [
    localTimestamp(alarm.at),
    alarm.every === undefined ? [] : [`every ${alarm.every}`],
    alarm.project === undefined ? [] : [`in ${alarm.project}`],
    alarm.check === undefined ? [] : [`checks \`${alarm.check}\``],
    alarm.failed === undefined ? [] : [`last check failed: ${firstLine(alarm.failed.text)}`],
    alarm.wake_failed === undefined ? [] : [`trying again, the last wake failed: ${firstLine(alarm.wake_failed.text)}`],
  ].flat().join(DOT);
}

export function alarmList(screen: Screen, data: AlarmListing): string {
  const heading = section(screen, "alarms", data.character);
  if (data.alarms.length === 0) return `${heading}${empty(screen, "no alarms scheduled")}`;
  const rows = new Rows();
  for (const alarm of data.alarms) rows.add(`#${String(alarm.id)}`, alarmFacts(alarm), { note: firstLine(alarm.note), tone: alarm.failed === undefined && alarm.wake_failed === undefined ? "plain" : "warn" });
  return `${heading}${rows.drawn(screen)}`;
}

export function projectFacts(project: ProjectView): string {
  const count = project.files.length;
  return [
    project.name,
    project.folder === undefined ? [] : [`in ${project.folder}`],
    count === 0 ? [] : [`${String(count)} file${count === 1 ? "" : "s"}`],
    project.chat_model === undefined ? [] : [project.chat_model],
    project.archived === undefined ? [] : ["archived"],
  ].flat().join(DOT);
}

export function projectList(screen: Screen, data: ProjectListing): string {
  const heading = section(screen, "projects", data.character);
  if (data.projects.length === 0) return `${heading}${empty(screen, "no projects")}`;
  const rows = new Rows();
  for (const project of data.projects) rows.add(project.id, projectFacts(project), { note: firstLine(project.instructions ?? ""), tone: project.archived === undefined ? "plain" : "muted" });
  return `${heading}${rows.drawn(screen)}`;
}

function shown<N extends OperationName>(name: N, args: (invocation: Invocation) => OperationInput<N>, render: (screen: Screen, data: OperationResult<N>) => string): (invocation: Invocation) => Promise<void> {
  return async (invocation) => {
    const { terminal } = invocation;
    const { connection } = await connect(invocation);
    const data = await connection.operation(name, args(invocation), terminal);
    if (flag(invocation, "json")) printJson(terminal, data);
    else terminal.out(render(screenOf(terminal), data));
  };
}

function files(invocation: Invocation): string[] | undefined {
  if (flag(invocation, "no-files")) return [];
  const given = list(invocation, "file");
  return given.length === 0 ? undefined : [...given];
}

function edited(invocation: Invocation): OperationInput<"edit_project"> {
  const instructions = cleared(invocation, "instructions");
  const folder = cleared(invocation, "folder");
  const model = cleared(invocation, "model");
  const archive = flag(invocation, "archive") ? true : flag(invocation, "no-archive") ? false : undefined;
  const changed = files(invocation);
  return {
    id: text(invocation, "id") ?? "",
    ...(text(invocation, "name") === undefined ? {} : { name: text(invocation, "name") ?? null }),
    ...(folder === undefined ? {} : { folder }),
    ...(instructions === undefined ? {} : { instructions }),
    ...(changed === undefined ? {} : { files: changed }),
    ...(model === undefined ? {} : { model }),
    ...(archive === undefined ? {} : { archived: archive }),
  };
}

const JSON_OPTION = { long: "json", help: "Output raw JSON", inherited: true };
const PROJECT = { name: "ID", help: "Project ID from `shore project`", completes: "projects" } as const;
const FOLDER = { long: "folder", value: "FOLDER", help: "Folder name for grouping projects", completes: "project-folders" } as const;
const INSTRUCTIONS = { long: "instructions", value: "TEXT", help: "Instructions appended to the system prompt for all threads in this project" };
const MODEL = { long: "model", value: "MODEL", help: "Default chat model for threads in this project without a thread override", completes: "models" } as const;
const FILE = { long: "file", value: "FILE", repeats: true, help: "File added to every thread in this project (workspace path, [[link]], or !command; repeatable)", completes: "workspace-files" } as const;

export const ALARM: CommandSpec = {
  name: "alarm",
  about: "List or cancel scheduled alarms",
  more: "When an alarm fires, the character wakes in a new thread.",
  options: [JSON_OPTION],
  commands: [
    {
      name: "cancel",
      about: "Cancel an alarm",
      args: [{ name: "ID", help: "Alarm ID from `shore alarm`", check: wholeNumber(U32_MAX) }],
      run: shown("cancel_alarm", (invocation) => ({ id: Number(text(invocation, "id") ?? "0") }), alarmList),
    },
  ],
  run: shown("list_alarms", () => ({}), alarmList),
};

export const PROJECT_COMMAND: CommandSpec = {
  name: "project",
  about: "List, create, or update projects",
  more: "Project instructions and files are included in every thread assigned to the project.",
  options: [JSON_OPTION],
  commands: [
    {
      name: "new",
      about: "Create a project",
      examples: ["shore project new 'Album club' --instructions 'One album a week.' --file album-club/so-far.md"],
      args: [{ name: "NAME", help: "Project name" }],
      options: [FOLDER, INSTRUCTIONS, FILE, MODEL],
      run: shown("create_project", (invocation) => ({
        name: text(invocation, "name") ?? "",
        ...(text(invocation, "folder") === undefined ? {} : { folder: text(invocation, "folder") ?? null }),
        ...(text(invocation, "instructions") === undefined ? {} : { instructions: text(invocation, "instructions") ?? null }),
        ...(list(invocation, "file").length === 0 ? {} : { files: [...list(invocation, "file")] }),
        ...(text(invocation, "model") === undefined ? {} : { model: text(invocation, "model") ?? null }),
      }), projectList),
    },
    {
      name: "set",
      about: "Update a project's name, folder, instructions, files, model, or archive status",
      more: "Archiving a project does not archive its threads. Thread-level model overrides take precedence over the project model.",
      examples: ["shore project set album-club --file album-club/so-far.md --file album-club/rules.md", "shore project set album-club --model anthropic:claude-fable-5-2", "shore project set album-club --archive"],
      args: [PROJECT],
      options: [
        { long: "name", value: "NAME", help: "New project name" },
        ...clearable(FOLDER, "Remove from folder"),
        ...clearable(INSTRUCTIONS, "Clear project instructions"),
        ...clearable({ ...FILE, help: "Replace project files (repeatable)" }, "Clear project files", "no-files"),
        ...clearable(MODEL, "Reset to character default model"),
        ...toggle("archive", "Archive project", "Unarchive project"),
      ],
      run: shown("edit_project", edited, projectList),
    },
    {
      name: "folder",
      about: "Rename or remove a project folder",
      commands: [
        {
          name: "rename",
          about: "Rename a folder",
          more: "Renaming to an existing folder name merges both folders.",
          examples: ["shore project folder rename rp roleplay"],
          args: [{ name: "FOLDER", help: "Current folder name", completes: "project-folders" }, { name: "NAME", help: "New folder name" }],
          run: shown("rename_project_folder", (invocation) => ({ from: text(invocation, "folder") ?? "", to: text(invocation, "name") ?? "" }), projectList),
        },
        {
          name: "remove",
          about: "Remove a folder and unassign its projects",
          more: "Projects are kept but no longer assigned to a folder.",
          args: [{ name: "FOLDER", help: "Folder name", completes: "project-folders" }],
          run: shown("rename_project_folder", (invocation) => ({ from: text(invocation, "folder") ?? "", to: null }), projectList),
        },
      ],
    },
  ],
  run: shown("list_projects", () => ({}), projectList),
};
