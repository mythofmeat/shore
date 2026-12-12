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

const SEND: CommandSpec = {
  name: "send",
  about: "Send the user a message",
  more: "From a wake the message is posted in the thread the wake ran in, once the wake ends. From a conversation it goes to another thread, so give --to. With no TEXT, or with -, the message is read from standard input.",
  examples: ["shore self send 'The bread is out of the oven.'", "shore self send --to lighthouse --push < note.md"],
  args: [{ name: "TEXT", help: "The message", optional: true, hyphens: true }],
  options: [
    { long: "to", value: "THREAD", help: "The thread to post it in, if not the one this turn is in" },
    { long: "push", help: "Also send it to the user's phone as a notification" },
  ],
  run: async (invocation) => await ask(invocation, "send", {
    text: await messageText(invocation),
    ...optional("thread", text(invocation, "to")),
    ...(flag(invocation, "push") ? { push: true } : {}),
  }),
};

const FILE_HELP = "A prompt file for the thread: a workspace path, a [[link]], or !command; repeat for more";
const TAG_HELP = "A tag the user's thread list can be narrowed to; repeat for more";

const THREAD: CommandSpec = {
  name: "thread",
  about: "Start a side thread, or change one",
  commands: [
    {
      name: "start",
      about: "Start a side thread",
      more: "The thread shows up in the user's thread list; you stay in this one. With --sealed-until it is a sealed thread, which the user can't see until then; it takes only --label and --sealed-until.",
      examples: ["shore self thread start lighthouse --label 'The lighthouse story' --opening 'Where were we?'"],
      args: [{ name: "NAME", help: "The new thread's id: letters, digits, dot, dash or underscore" }],
      options: [
        { long: "label", value: "LABEL", help: "The name shown in the thread list", hyphens: true },
        { long: "purpose", value: "TEXT", help: "A line or two on what the thread is for", hyphens: true },
        { long: "file", value: "FILE", help: FILE_HELP, repeats: true },
        { long: "opening", value: "TEXT", help: "Your first message in the thread", hyphens: true },
        { long: "tag", value: "TAG", help: TAG_HELP, repeats: true },
        { long: "sealed-until", value: "TIME", help: "Seal it until this local time, like '2026-12-24 08:00'" },
      ],
      run: async (invocation) => {
        const files = list(invocation, "file");
        const tags = list(invocation, "tag");
        await ask(invocation, "thread", {
          action: "start",
          name: text(invocation, "name"),
          ...optional("label", text(invocation, "label")),
          ...optional("purpose", text(invocation, "purpose")),
          ...(files.length === 0 ? {} : { pins: [...files] }),
          ...optional("opening", text(invocation, "opening")),
          ...(tags.length === 0 ? {} : { tags: [...tags] }),
          ...optional("sealed_until", text(invocation, "sealed-until")),
        });
      },
    },
    {
      name: "edit",
      about: "Change a side thread's label, purpose, prompt files or tags",
      more: "Give only what should change. --file and --tag replace the thread's whole list. It works on any side thread but the home thread and those the user has locked.",
      examples: ["shore self thread edit lighthouse --purpose 'The second book' --file notes/lighthouse.md"],
      args: [{ name: "NAME", help: "The thread's id" }],
      options: [
        { long: "label", value: "LABEL", help: "The name shown in the thread list", hyphens: true, conflicts: ["no-label"] },
        { long: "no-label", help: "Clear the label" },
        { long: "purpose", value: "TEXT", help: "A line or two on what the thread is for", hyphens: true, conflicts: ["no-purpose"] },
        { long: "no-purpose", help: "Clear the purpose" },
        { long: "file", value: "FILE", help: FILE_HELP, repeats: true, conflicts: ["no-files"] },
        { long: "no-files", help: "Clear the prompt files" },
        { long: "tag", value: "TAG", help: TAG_HELP, repeats: true, conflicts: ["no-tags"] },
        { long: "no-tags", help: "Clear the tags" },
      ],
      run: async (invocation) => {
        const files = list(invocation, "file");
        const tags = list(invocation, "tag");
        const label = cleared(invocation, "label");
        const purpose = cleared(invocation, "purpose");
        await ask(invocation, "thread", {
          action: "edit",
          name: text(invocation, "name"),
          ...(label === undefined ? {} : { label: label ?? "" }),
          ...(purpose === undefined ? {} : { purpose: purpose ?? "" }),
          ...(files.length > 0 || flag(invocation, "no-files") ? { pins: [...files] } : {}),
          ...(tags.length > 0 || flag(invocation, "no-tags") ? { tags: [...tags] } : {}),
        });
      },
    },
  ],
};

const WAKE: CommandSpec = {
  name: "wake",
  about: "Ask for one wake, or call one off",
  more: "The wake is told TEXT and nothing else, so say what it is for. Without --when it starts once this turn is over. It runs in your scheduled conversation for one-offs, apart from your chat threads, and what it sends is posted there. Asked for in a sealed thread, or with --to naming one, it runs in that sealed thread.",
  examples: ["shore self wake 'Finish the chapter and send it'", "shore self wake 'Ask how the interview went' --when '2026-12-11 18:00'", "shore self wake 'Draft the next scene' --limit 1h", "shore self wake --call-off 3"],
  args: [
    { name: "TEXT", help: "What the wake is for", optional: true, hyphens: true },
  ],
  options: [
    { long: "when", value: "TIME", help: "Start it at this local time, like '2026-12-11 18:00', or after a length like 2h" },
    { long: "to", value: "THREAD", help: "A sealed thread to run it in" },
    { long: "limit", value: "DURATION", help: "How long it may run, like 20m" },
    { long: "run", value: "SCHEDULE", help: "Wake once now for this schedule instead, whether or not its check prints. TEXT, if given, is added to what the wake is told", conflicts: ["when", "to", "limit"] },
    { long: "call-off", value: "N", help: "Call off the waiting wake with this number instead", conflicts: ["when", "to", "limit", "run"] },
  ],
  run: async (invocation) => await ask(invocation, "wake", {
    ...optional("text", text(invocation, "text")),
    ...optional("when", text(invocation, "when")),
    ...optional("to", text(invocation, "to")),
    ...optional("limit", text(invocation, "limit")),
    ...optional("run", text(invocation, "run")),
    ...optional("call_off", text(invocation, "call-off")),
  }),
};

export const SELF: CommandSpec = {
  name: "self",
  about: "What a character runs from its own shell",
  more: `These work only in a shell Shore started for a character's command, which has ${SELF_TURN_VAR} set; each one acts for the turn that ran the command.`,
  hidden: true,
  commands: [
    SEND,
    THREAD,
    WAKE,
    {
      name: "schedules",
      about: "Show what Shore made of your schedule files",
      more: "When each schedule is next due, how often it has woken you, the wakes you asked for that haven't started, and any schedule that isn't running and why.",
      run: async (invocation) => await ask(invocation, "schedules", {}),
    },
    {
      name: "guide",
      about: "Print a topic of Shore's guide",
      more: "Without TOPIC it prints the list of topics.",
      args: [{ name: "TOPIC", help: "The topic", optional: true, choices: ["schedules", "wakes", "threads", "messages"] }],
      run: async (invocation) => await ask(invocation, "guide", optional("topic", text(invocation, "topic"))),
    },
  ],
};
