import { SELF_TURN_VAR, type SelfAnswer, type SelfCommand } from "../tools/self_desk.ts";
import { cleared, flag, list, optional, text, type CommandSpec, type Invocation } from "./spec.ts";
import { Reported } from "./terminal.ts";

const NOT_IN_A_TURN = `shore self works only in a character's shell while Shore runs one of its commands (${SELF_TURN_VAR} is not set)`;

async function ask(invocation: Invocation, command: SelfCommand, input: Record<string, unknown>): Promise<void> {
  const { terminal } = invocation;
  const turn = terminal.env[SELF_TURN_VAR];
  if (turn === undefined || turn === "") throw new Error(NOT_IN_A_TURN);
  let response: Response;
  try {
    response = await fetch(turn, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ command, input }) });
  } catch (error) {
    throw new Error(`could not reach Shore at ${SELF_TURN_VAR}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (response.status === 404) throw new Error("the command that started this shell has finished, so Shore takes no more from it");
  if (!response.ok) throw new Error(`Shore refused the request (${String(response.status)})`);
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

const FOLDER_HELP = "The folder it is listed in for the user, to keep a long list of projects tidy. Use one that is there already, or name a new one";
const FILE_HELP = "A file the project adds to its threads' prompt: a workspace path, a [[link]], or !command for what a command prints; repeat for more";

const THREAD: CommandSpec = {
  name: "thread",
  about: "Start a thread with the user",
  commands: [
    {
      name: "new",
      about: "Start a thread with the user, with TEXT as your first message in it",
      more: "The thread is marked new for the user, and you stay in this one. With no TEXT, or with -, the message is read from standard input.",
      examples: ["shore self thread new 'I finished the lighthouse chapter. Want to read it?'", "shore self thread new --project saltmarsh < chapter-4.md"],
      args: [{ name: "TEXT", help: "Your first message in it", optional: true, hyphens: true }],
      options: [
        { long: "project", value: "PROJECT", help: "The project to start it in, by name or id" },
        { long: "label", value: "LABEL", help: "The name shown in the user's list; without it the thread is named from TEXT", hyphens: true },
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

const ALARM: CommandSpec = {
  name: "alarm",
  about: "Set alarms that wake you, list them, or cancel one",
  commands: [
    {
      name: "add",
      about: "Set an alarm that wakes you in a new thread of your own",
      more: "WHEN is a local time: '18:00', '6pm', 'tomorrow 9:00', 'fri 18:00', '2026-12-24 08:00', or a length like 'in 2h' or '90m'. With --every it goes off again and again; days and weeks keep the same time of day. With --check, the command runs at each time first, and you are woken only when it prints something, which you are shown; a check that prints nothing is a chore that never wakes you.",
      examples: ["shore self alarm add 'thu 18:00' 'Ask how the report went.'", "shore self alarm add 'sun 10:00' --every 1w --project 'Album club' 'Update listened.md from the week.'", "shore self alarm add 'in 10m' --every 10m --check ./new-mail 'Read the new mail it printed.'"],
      args: [
        { name: "WHEN", help: "When it goes off first" },
        { name: "NOTE", help: "What you'll be told when it goes off, so say what it is for", optional: true, hyphens: true },
      ],
      options: [
        { long: "every", value: "EVERY", help: "Go off again every so often, like 30m, 2h, 1d or 1w" },
        { long: "project", value: "PROJECT", help: "Wake in a new thread in this project, by name or id" },
        { long: "check", value: "COMMAND", help: "Run this first, and wake only if it prints something" },
        { long: "in", value: "FOLDER", help: "The folder the check runs in, from your workspace; your workspace if not given" },
      ],
      run: async (invocation) => {
        const note = text(invocation, "note");
        await ask(invocation, "alarm", {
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
      about: "List your alarms, soonest first",
      run: async (invocation) => await ask(invocation, "alarm", { action: "list" }),
    },
    {
      name: "cancel",
      about: "Cancel an alarm",
      args: [{ name: "ID", help: "The alarm's number, as alarm list shows it" }],
      run: async (invocation) => await ask(invocation, "alarm", { action: "cancel", id: text(invocation, "id") }),
    },
  ],
};

const PROJECT: CommandSpec = {
  name: "project",
  about: "Make or change a project: threads that share instructions and files",
  commands: [
    {
      name: "new",
      about: "Make a project",
      more: "A project's instructions and files go in the prompt of every thread in it. The user sees its threads on the project's page.",
      examples: ["shore self project new Saltmarsh --instructions 'Stay in the story.' --file rp/saltmarsh/world.md --file rp/saltmarsh/cast.md"],
      args: [{ name: "NAME", help: "Its name", hyphens: true }],
      options: [
        { long: "folder", value: "FOLDER", help: FOLDER_HELP, hyphens: true },
        { long: "instructions", value: "TEXT", help: "What every thread in it should know or do", hyphens: true },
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
      about: "Change a project's name, folder, instructions or files",
      more: "Give only what should change. --file replaces the whole list; --add-file and --remove-file change one at a time. Threads already open see a change after a long pause or after they compact.",
      examples: ["shore self project edit Saltmarsh --add-file rp/saltmarsh/so-far.md"],
      args: [{ name: "PROJECT", help: "The project, by name or id", hyphens: true }],
      options: [
        { long: "name", value: "NAME", help: "A new name", hyphens: true },
        { long: "folder", value: "FOLDER", help: FOLDER_HELP, hyphens: true, conflicts: ["no-folder"] },
        { long: "no-folder", help: "Take it out of its folder" },
        { long: "instructions", value: "TEXT", help: "New instructions", hyphens: true, conflicts: ["no-instructions"] },
        { long: "no-instructions", help: "Clear the instructions" },
        { long: "file", value: "FILE", help: FILE_HELP, repeats: true, conflicts: ["no-files", "add-file", "remove-file"] },
        { long: "no-files", help: "Clear the files" },
        { long: "add-file", value: "FILE", help: "Add a file", repeats: true },
        { long: "remove-file", value: "FILE", help: "Take a file away", repeats: true },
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
      about: "List your projects with their instructions and files",
      run: async (invocation) => await ask(invocation, "project", { action: "list" }),
    },
  ],
};

export const SELF: CommandSpec = {
  name: "self",
  about: "What a character runs from its own shell",
  more: `These work only in a shell Shore started for a character's command, which has ${SELF_TURN_VAR} set; each one acts for the turn that ran the command.`,
  hidden: true,
  commands: [THREAD, ALARM, PROJECT],
};
