import { SELF_TURN_VAR, type SelfAnswer, type SelfCommand } from "../tools/self_desk.ts";
import { clearable, cleared, flag, list, optional, text, type CommandSpec, type Invocation } from "./spec.ts";
import { Reported } from "./terminal.ts";

const NOT_IN_A_TURN = `shore self can only be run inside a character command shell (${SELF_TURN_VAR} is not set)`;

async function ask(invocation: Invocation, command: SelfCommand, input: Record<string, unknown>): Promise<void> {
  const { terminal } = invocation;
  const turn = terminal.env[SELF_TURN_VAR];
  if (turn === undefined || turn === "") throw new Error(NOT_IN_A_TURN);
  let response: Response;
  try {
    response = await fetch(turn, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ command, input }) });
  } catch (error) {
    throw new Error(`failed to reach Shore at ${SELF_TURN_VAR}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (response.status === 404) throw new Error("parent command has already exited; Shore is no longer accepting requests from this shell");
  if (!response.ok) throw new Error(`Shore rejected request (HTTP ${String(response.status)})`);
  const answer = await response.json() as SelfAnswer;
  const output = answer.output.endsWith("\n") || answer.output === "" ? answer.output : `${answer.output}\n`;
  if (!answer.failed) {
    terminal.out(output);
    return;
  }
  terminal.err(output);
  throw new Reported();
}

async function messageText(invocation: Invocation): Promise<string> {
  const given = text(invocation, "text");
  if (given !== undefined && given !== "-") return given;
  return (await invocation.terminal.readInput()).replace(/\n$/, "");
}

const FOLDER_HELP = "Folder name for grouping projects in the UI (existing or new)";
const FILE_HELP = "File injected into the system prompt for all project threads (workspace path, [[link]], or !command; repeatable)";

const THREAD: CommandSpec = {
  name: "thread",
  about: "Start a new thread with the user",
  commands: [
    {
      name: "new",
      about: "Create a thread with the user using TEXT as the opening message",
      more: "Marks the new thread as unread for the user while keeping your current thread active. Omit TEXT or pass '-' to read from standard input.",
      examples: ["shore self thread new 'I finished the lighthouse chapter. Want to read it?'", "shore self thread new --project saltmarsh < chapter-4.md"],
      args: [{ name: "TEXT", help: "Opening message text", optional: true, hyphens: true }],
      options: [
        { long: "project", value: "PROJECT", help: "Project name or ID" },
        { long: "label", value: "LABEL", help: "Thread display label (default: derived from TEXT)", hyphens: true },
      ],
      run: async (invocation) => await ask(invocation, "thread", {
        action: "new",
        text: await messageText(invocation),
        ...optional("project", text(invocation, "project")),
        ...optional("label", text(invocation, "label")),
      }),
    },
  ],
};

const REMINDER: CommandSpec = {
  name: "reminder",
  about: "Set, change, list, or cancel reminders for yourself",
  commands: [
    {
      name: "add",
      about: "Set a reminder that wakes you in a new thread",
      more: "WHEN accepts local times ('18:00', '6pm', 'tomorrow 9:00', 'fri 18:00', '2026-12-24 08:00') or relative durations ('in 2h', '90m'). Use --every for recurring reminders (day/week intervals preserve time of day). Use --check to run a command first and wake only if it produces output.",
      examples: ["shore self reminder add 'thu 18:00' 'Ask how the report went.'", "shore self reminder add 'sun 10:00' --every 1w --project 'Album club' 'Update listened.md from the week.'", "shore self reminder add 'in 10m' --every 10m --check ./new-mail 'Read the new mail it printed.'"],
      args: [
        { name: "WHEN", help: "When it is first due: a local time or a delay" },
        { name: "NOTE", help: "What you are told when the reminder comes due (omit or pass '-' for stdin)", optional: true, hyphens: true },
      ],
      options: [
        { long: "every", value: "EVERY", help: "Recurrence interval, e.g. 30m, 2h, 1d, 1w" },
        { long: "project", value: "PROJECT", help: "Project name or ID for the wake thread" },
        { long: "check", value: "COMMAND", help: "Shell command to run before waking (wakes only if stdout is non-empty)" },
        { long: "in", value: "FOLDER", help: "Working directory for --check relative to workspace (default: workspace root)" },
      ],
      run: async (invocation) => {
        const note = text(invocation, "note");
        await ask(invocation, "reminder", {
          action: "add",
          when: text(invocation, "when"),
          note: note === undefined || note === "-" ? (await invocation.terminal.readInput()).replace(/\n$/, "") : note,
          ...optional("every", text(invocation, "every")),
          ...optional("project", text(invocation, "project")),
          ...optional("check", text(invocation, "check")),
          ...optional("cwd", text(invocation, "in")),
        });
      },
    },
    {
      name: "list",
      about: "List your reminders, soonest first",
      run: async (invocation) => await ask(invocation, "reminder", { action: "list" }),
    },
    {
      name: "edit",
      about: "Change a reminder's time, note, repeat interval, or check",
      more: "Only the options given change. --when takes the same forms as WHEN for `add`. --no-every makes the reminder one-shot and --no-check removes its check. Pass --note - to read the note from standard input.",
      examples: ["shore self reminder edit 4 --when 'fri 18:00'", "shore self reminder edit 11 --every 2d --note 'Look at the notebook again.'", "shore self reminder edit 16 --no-check"],
      args: [{ name: "ID", help: "Reminder ID from `shore self reminder list`" }],
      options: [
        { long: "when", value: "WHEN", help: "Next time it is due, in the forms `add` takes" },
        { long: "note", value: "NOTE", help: "New note ('-' reads standard input)", hyphens: true },
        ...clearable({ long: "every", value: "EVERY", help: "Recurrence interval, e.g. 30m, 2h, 1d, 1w" }, "Make the reminder one-shot"),
        ...clearable({ long: "check", value: "COMMAND", help: "Shell command to run before waking (wakes only if stdout is non-empty)" }, "Remove the check"),
        { long: "in", value: "FOLDER", help: "Working directory for the check relative to workspace" },
      ],
      run: async (invocation) => {
        const note = text(invocation, "note");
        const every = cleared(invocation, "every");
        const check = cleared(invocation, "check");
        await ask(invocation, "reminder", {
          action: "edit",
          id: text(invocation, "id"),
          ...optional("when", text(invocation, "when")),
          ...(note === undefined ? {} : { note: note === "-" ? (await invocation.terminal.readInput()).replace(/\n$/, "") : note }),
          ...(every === undefined ? {} : { every: every ?? "" }),
          ...(check === undefined ? {} : { check: check ?? "" }),
          ...optional("cwd", text(invocation, "in")),
        });
      },
    },
    {
      name: "cancel",
      about: "Cancel a scheduled reminder",
      args: [{ name: "ID", help: "Reminder ID from `shore self reminder list`" }],
      run: async (invocation) => await ask(invocation, "reminder", { action: "cancel", id: text(invocation, "id") }),
    },
  ],
};

const PROJECT: CommandSpec = {
  name: "project",
  about: "Create, edit, or list projects",
  commands: [
    {
      name: "new",
      about: "Create a project",
      more: "Project instructions and files are injected into the system prompt for every thread in the project.",
      examples: ["shore self project new Saltmarsh --instructions 'Stay in the story.' --file rp/saltmarsh/world.md --file rp/saltmarsh/cast.md"],
      args: [{ name: "NAME", help: "Project name", hyphens: true }],
      options: [
        { long: "folder", value: "FOLDER", help: FOLDER_HELP, hyphens: true },
        { long: "instructions", value: "TEXT", help: "Instructions included in every thread in the project", hyphens: true },
        { long: "file", value: "FILE", help: FILE_HELP, repeats: true },
      ],
      run: async (invocation) => await ask(invocation, "project", {
        action: "new",
        name: text(invocation, "name"),
        ...optional("folder", text(invocation, "folder")),
        ...optional("instructions", text(invocation, "instructions")),
        files: [...list(invocation, "file")],
      }),
    },
    {
      name: "edit",
      about: "Update a project's name, folder, instructions, or files",
      more: "Only specified fields are modified. --file replaces the entire file list; use --add-file and --remove-file for incremental updates. Existing threads pick up changes after an idle period or compaction.",
      examples: ["shore self project edit Saltmarsh --add-file rp/saltmarsh/so-far.md"],
      args: [{ name: "PROJECT", help: "Project name or ID", hyphens: true }],
      options: [
        { long: "name", value: "NAME", help: "New project name", hyphens: true },
        { long: "folder", value: "FOLDER", help: FOLDER_HELP, hyphens: true, conflicts: ["no-folder"] },
        { long: "no-folder", help: "Remove from folder" },
        { long: "instructions", value: "TEXT", help: "New project instructions", hyphens: true, conflicts: ["no-instructions"] },
        { long: "no-instructions", help: "Clear project instructions" },
        { long: "file", value: "FILE", help: FILE_HELP, repeats: true, conflicts: ["no-files", "add-file", "remove-file"] },
        { long: "no-files", help: "Clear project files" },
        { long: "add-file", value: "FILE", help: "Add a file to the project (repeatable)", repeats: true },
        { long: "remove-file", value: "FILE", help: "Remove a file from the project (repeatable)", repeats: true },
      ],
      run: async (invocation) => {
        const files = list(invocation, "file");
        const instructions = cleared(invocation, "instructions");
        const folder = cleared(invocation, "folder");
        await ask(invocation, "project", {
          action: "edit",
          project: text(invocation, "project"),
          ...optional("name", text(invocation, "name")),
          ...(folder === undefined ? {} : { folder: folder ?? "" }),
          ...(instructions === undefined ? {} : { instructions: instructions ?? "" }),
          ...(files.length > 0 || flag(invocation, "no-files") ? { files: [...files] } : {}),
          add: [...list(invocation, "add-file")],
          remove: [...list(invocation, "remove-file")],
        });
      },
    },
    {
      name: "list",
      about: "List projects with their instructions and files",
      run: async (invocation) => await ask(invocation, "project", { action: "list" }),
    },
  ],
};

export const SELF: CommandSpec = {
  name: "self",
  about: "Internal commands available inside character shells",
  more: `Available only in shells spawned by Shore for character tool execution (where ${SELF_TURN_VAR} is set).`,
  hidden: true,
  commands: [THREAD, REMINDER, PROJECT],
};
