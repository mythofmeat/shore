import type { OperationInput, OperationName, OperationResult } from "../operations/types.ts";
import type { ReminderListing, ReminderView, ProjectListing, ProjectView } from "../protocol/operations.ts";
import { screenOf, type Screen } from "./drawing.ts";
import { connect } from "./session.ts";
import { clearable, cleared, flag, list, text, toggle, wholeNumber, U32_MAX, type CommandSpec, type Invocation } from "./spec.ts";
import { localTimestamp } from "./status.ts";
import { forgetArchived } from "./threads.ts";
import { printJson } from "./terminal.ts";
import { empty, Rows, section } from "./vocab.ts";

const DOT = " · ";

function firstLine(value: string): string {
  return value.split("\n")[0] ?? "";
}

export function reminderFacts(reminder: ReminderView): string {
  return [
    localTimestamp(reminder.at),
    reminder.every === undefined ? [] : [`every ${reminder.every}`],
    reminder.project === undefined ? [] : [`in ${reminder.project}`],
    reminder.check === undefined ? [] : [`checks \`${reminder.check}\``],
    reminder.failed === undefined ? [] : [`last check failed ${localTimestamp(reminder.failed.at)}: ${firstLine(reminder.failed.text)}`],
    reminder.wake_failed === undefined ? [] : [`trying again, the last wake failed ${localTimestamp(reminder.wake_failed.at)}: ${firstLine(reminder.wake_failed.text)}`],
    reminder.wake_paused === undefined ? [] : [`paused: ${reminder.wake_paused}`],
  ].flat().join(DOT);
}

export function reminderList(screen: Screen, data: ReminderListing): string {
  const heading = section(screen, "reminders", data.character);
  if (data.reminders.length === 0) return `${heading}${empty(screen, "no reminders scheduled")}`;
  const rows = new Rows();
  for (const reminder of data.reminders) rows.add(`#${String(reminder.id)}`, reminderFacts(reminder), { note: firstLine(reminder.note), tone: reminder.failed === undefined && reminder.wake_failed === undefined ? "plain" : "warn" });
  return `${heading}${rows.drawn(screen)}`;
}

export function projectFacts(project: ProjectView): string {
  const count = project.files.length;
  return [
    project.name,
    project.folder === undefined ? [] : [`in ${project.folder}`],
    count === 0 ? [] : [`${String(count)} file${count === 1 ? "" : "s"}`],
    project.chat_model === undefined ? [] : [project.chat_model],
    project.reasoning_effort === undefined ? [] : [`${project.reasoning_effort} effort`],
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

async function setProject(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection, character } = await connect(invocation);
  const data = await connection.operation("edit_project", edited(invocation), terminal);
  if (flag(invocation, "json")) printJson(terminal, data);
  else terminal.out(projectList(screenOf(terminal), data));
  if (flag(invocation, "archive")) for (const thread of data.threads ?? []) forgetArchived(terminal, character, thread);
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
  const effort = cleared(invocation, "effort");
  const archive = flag(invocation, "archive") ? true : flag(invocation, "no-archive") ? false : undefined;
  const changed = files(invocation);
  return {
    id: text(invocation, "id") ?? "",
    ...(text(invocation, "name") === undefined ? {} : { name: text(invocation, "name") ?? null }),
    ...(folder === undefined ? {} : { folder }),
    ...(instructions === undefined ? {} : { instructions }),
    ...(changed === undefined ? {} : { files: changed }),
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
    ...(archive === undefined ? {} : { archived: archive }),
  };
}

const JSON_OPTION = { long: "json", help: "Output raw JSON", inherited: true };
const PROJECT = { name: "ID", help: "Project ID from `shore project`", completes: "projects" } as const;
const FOLDER = { long: "folder", value: "FOLDER", help: "Folder name for grouping projects", completes: "project-folders" } as const;
const INSTRUCTIONS = { long: "instructions", value: "TEXT", help: "Instructions appended to the system prompt for all threads in this project" };
const MODEL = { long: "model", value: "MODEL", help: "Default chat model for threads in this project without a thread override", completes: "models" } as const;
const EFFORT = { long: "effort", value: "LEVEL", help: "Default reasoning effort for threads in this project without a thread override, e.g. low or high" } as const;
const FILE = { long: "file", value: "FILE", repeats: true, help: "File added to every thread in this project (workspace path, [[link]], or !command; repeatable)", completes: "workspace-files" } as const;

const REMINDER_ID = { name: "ID", help: "Reminder ID from `shore reminder`", check: wholeNumber(U32_MAX) } as const;

function addedReminder(invocation: Invocation): OperationInput<"add_reminder"> {
  const every = text(invocation, "every");
  const project = text(invocation, "project");
  const check = text(invocation, "check");
  const cwd = text(invocation, "in");
  return {
    when: text(invocation, "when") ?? "",
    note: list(invocation, "note").join(" "),
    ...(every === undefined ? {} : { every }),
    ...(project === undefined ? {} : { project }),
    ...(check === undefined ? {} : { check }),
    ...(cwd === undefined ? {} : { cwd }),
  };
}

function changedReminder(invocation: Invocation): OperationInput<"edit_reminder"> {
  const every = cleared(invocation, "every");
  const project = cleared(invocation, "project");
  const check = cleared(invocation, "check");
  const cwd = cleared(invocation, "in");
  return {
    id: Number(text(invocation, "id") ?? "0"),
    ...(text(invocation, "when") === undefined ? {} : { when: text(invocation, "when") ?? "" }),
    ...(text(invocation, "note") === undefined ? {} : { note: text(invocation, "note") ?? "" }),
    ...(every === undefined ? {} : { every }),
    ...(project === undefined ? {} : { project }),
    ...(check === undefined ? {} : { check }),
    ...(cwd === undefined ? {} : { cwd }),
  };
}

export const REMINDER: CommandSpec = {
  name: "reminder",
  about: "List, schedule, change, or cancel the character's reminders",
  more: "When a reminder comes due, the character wakes in a new thread.",
  options: [JSON_OPTION],
  commands: [
    {
      name: "add",
      about: "Schedule a new reminder",
      more: "WHEN accepts local times ('18:00', 'tomorrow 9:00', 'fri 18:00', '2026-12-24 08:00'), delays ('in 2h'), or ISO instants.",
      examples: ["shore reminder add 'tomorrow 9:00' Check on the garden", "shore reminder add 'in 2h' --every 1d --project work Review open PRs"],
      args: [
        { name: "WHEN", help: "When the reminder comes due" },
        { name: "NOTE", help: "What the character is told when it comes due", many: true },
      ],
      options: [
        { long: "every", value: "EVERY", help: "Recurrence interval, e.g. 30m, 2h, 1d, 1w" },
        { long: "project", value: "PROJECT", help: "Project name or ID the wake thread belongs to", completes: "projects" },
        { long: "check", value: "COMMAND", help: "Shell command run first; wakes only on output" },
        { long: "in", value: "FOLDER", help: "Workspace folder the check runs in" },
      ],
      run: shown("add_reminder", addedReminder, reminderList),
    },
    {
      name: "set",
      about: "Change a reminder's time, note, repeat interval, project, or check",
      more: "Only the options given change. --when accepts local times ('18:00', 'tomorrow 9:00', 'fri 18:00', '2026-12-24 08:00') or delays ('in 2h'). The character is told the reminder was changed, and by you, when it comes due.",
      examples: ["shore reminder set 4 --when 'fri 18:00'", "shore reminder set 11 --every 2d --note 'Look at the notebook again.'", "shore reminder set 16 --no-check"],
      args: [REMINDER_ID],
      options: [
        { long: "when", value: "WHEN", help: "Next time it is due" },
        { long: "note", value: "NOTE", help: "What the character is told when it comes due" },
        ...clearable({ long: "every", value: "EVERY", help: "Recurrence interval, e.g. 30m, 2h, 1d, 1w" }, "Make the reminder one-shot"),
        ...clearable({ long: "project", value: "PROJECT", help: "Project name or ID the wake thread belongs to", completes: "projects" }, "Take the reminder out of its project"),
        ...clearable({ long: "check", value: "COMMAND", help: "Shell command run first; wakes only on output" }, "Remove the check"),
        ...clearable({ long: "in", value: "FOLDER", help: "Workspace folder the check runs in" }, "Run the check in the workspace root"),
      ],
      run: shown("edit_reminder", changedReminder, reminderList),
    },
    {
      name: "cancel",
      about: "Cancel a reminder",
      args: [REMINDER_ID],
      run: shown("cancel_reminder", (invocation) => ({ id: Number(text(invocation, "id") ?? "0") }), reminderList),
    },
  ],
  run: shown("list_reminders", () => ({}), reminderList),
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
      options: [FOLDER, INSTRUCTIONS, FILE, MODEL, EFFORT],
      run: shown("create_project", (invocation) => ({
        name: text(invocation, "name") ?? "",
        ...(text(invocation, "folder") === undefined ? {} : { folder: text(invocation, "folder") ?? null }),
        ...(text(invocation, "instructions") === undefined ? {} : { instructions: text(invocation, "instructions") ?? null }),
        ...(list(invocation, "file").length === 0 ? {} : { files: [...list(invocation, "file")] }),
        ...(text(invocation, "model") === undefined ? {} : { model: text(invocation, "model") ?? null }),
        ...(text(invocation, "effort") === undefined ? {} : { effort: text(invocation, "effort") ?? null }),
      }), projectList),
    },
    {
      name: "set",
      about: "Update a project's name, folder, instructions, files, model, reasoning effort, or archive status",
      more: "Archiving a project archives its threads, and unarchiving it brings those threads back. A thread's own model and reasoning effort take precedence over the project's. A new model that doesn't support the project's reasoning effort resets it.",
      examples: ["shore project set album-club --file album-club/so-far.md --file album-club/rules.md", "shore project set album-club --model anthropic:claude-fable-5-2", "shore project set album-club --archive"],
      args: [PROJECT],
      options: [
        { long: "name", value: "NAME", help: "New project name" },
        ...clearable(FOLDER, "Remove from folder"),
        ...clearable(INSTRUCTIONS, "Clear project instructions"),
        ...clearable({ ...FILE, help: "Replace project files (repeatable)" }, "Clear project files", "no-files"),
        ...clearable(MODEL, "Reset to character default model"),
        ...clearable(EFFORT, "Reset to character default reasoning effort"),
        ...toggle("archive", "Archive project and its threads", "Unarchive project and the threads archived with it"),
      ],
      run: setProject,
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
