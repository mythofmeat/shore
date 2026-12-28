import type { PinShown, ThreadForkResult, ThreadListing, ThreadPinStatus, ThreadPromptView, ThreadView } from "../protocol/operations.ts";
import type { OperationInput, OperationName, OperationResult } from "../operations/types.ts";
import { required } from "../util/required.ts";
import { helloDeadline, type Connection } from "./connection.ts";
import { screenOf, textLines, type Screen } from "./drawing.ts";
import { characterNotFound, connect } from "./session.ts";
import { clearable, cleared, flag, switched, text, toggle, U32_MAX, wholeNumber, type ArgSpec, type CommandSpec, type Invocation, type OptionSpec } from "./spec.ts";
import { clearActiveThread, readActiveThread, writeActiveThread } from "./state.ts";
import { printError, printJson, printWarning, type Terminal } from "./terminal.ts";
import { turns } from "./transcript.ts";
import { empty, indentTo, note, Rows, section, type Tint } from "./vocab.ts";

const DOT = " · ";

function threadTurns(count: number, used: boolean): string {
  return count === 0 && !used ? "empty" : turns(count);
}

function filled(value: string | null | undefined): string {
  return value ?? "";
}

export function threadFacts(thread: ThreadView): string {
  const model = filled(thread.chat_model);
  const source = filled(thread.forked_from?.source);
  const project = filled(thread.project);
  const unread = thread.unread ?? 0;
  return [
    thread.pinned === undefined ? [] : ["pinned"],
    thread.hidden === undefined ? [] : ["hidden"],
    project === "" ? [] : [`in ${project}`],
    thread.wake === undefined ? [] : [`reminder ${String(thread.wake.reminder)}${thread.quiet === true ? ", quiet" : ""}`],
    unread > 0 ? [`${String(unread)} new`] : [],
    thread.turns === undefined || thread.turns === null ? [] : [threadTurns(thread.turns, typeof thread.last_active === "string")],
    thread.warm === true ? ["cache warm"] : [],
    model === "" ? [] : [model],
    source === "" ? [] : [`forked from ${source}`],
    typeof thread.archived === "string" ? ["archived"] : [],
  ].flat().join(DOT);
}

export function threadNote(thread: Pick<ThreadView, "label" | "wake">): string {
  const label = filled(thread.label);
  return label === "" && thread.wake !== undefined ? thread.wake.note.split("\n")[0] ?? "" : label;
}

function forkNote(data: ThreadListing | ThreadForkResult): string | undefined {
  if (!("fork" in data)) return undefined;
  const { fork } = data;
  const copied = turns(fork.turns);
  const scope = fork.scope === "last_turns" ? `last ${copied}` : `full active context (${copied})`;
  return `Forked ${fork.thread} from ${fork.source}: ${scope}. Changes to either thread are independent`;
}

export function threadList(screen: Screen, data: ThreadListing | ThreadForkResult): string {
  const { threads } = data;
  const heading = section(screen, "threads", data.character === "" ? undefined : data.character);
  if (threads.length === 0) return `${heading}${empty(screen, "no threads")}`;
  const rows = new Rows();
  for (const thread of threads) rows.add(thread.id, threadFacts(thread), { mark: thread.current ? "active" : "none", note: threadNote(thread), tone: thread.current ? "active" : "plain" });
  const fork = forkNote(data);
  return `${heading}${rows.drawn(screen)}${fork === undefined ? "" : `\n${note(screen, fork)}`}`;
}

function size(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  const tenths = Math.floor((bytes * 10) / 1024);
  const whole = String(Math.floor(tenths / 10));
  return tenths % 10 === 0 ? `${whole} KB` : `${whole}.${String(tenths % 10)} KB`;
}

const PAST_LIMIT = "exceeded project file size limit";
const CHANGED = "modified in workspace; pass --refresh to reload";

const PIN_STATES: Readonly<Record<Exclude<PinShown, "nothing">, { readonly words: string; readonly tone: Tint }>> = {
  whole: { words: "", tone: "plain" },
  cut: { words: `, truncated (${PAST_LIMIT})`, tone: "warn" },
  left_out: { words: `, omitted (${PAST_LIMIT})`, tone: "bad" },
};

function pinState(pin: ThreadPinStatus): { readonly words: string; readonly tone: Tint } {
  if (pin.shown !== "nothing") {
    const state = PIN_STATES[pin.shown];
    return { words: `${size(pin.bytes)}${state.words}`, tone: state.tone };
  }
  return pin.pin.startsWith("!") ? { words: "pending (runs on next message)", tone: "muted" } : { words: "empty or missing in workspace", tone: "bad" };
}

function indented(shown: string): string {
  return textLines(shown).map((line) => `${line === "" ? "" : indentTo(0)}${line}\n`).join("");
}

export function threadPrompt(screen: Screen, view: ThreadPromptView): string {
  const parts = view.parts.map((part) => `${section(screen, part.label, part.changed ? CHANGED : undefined)}${indented(part.text)}`);
  let shown = view.parts.length === 0 ? empty(screen, "no system prompt") : parts.join("\n");
  if (view.handover !== null) shown += `\n${section(screen, "handover", "opening handover")}${indented(view.handover)}`;
  if (view.pins.length === 0) return shown;
  const rows = new Rows();
  for (const pin of view.pins) {
    const { words, tone } = pinState(pin);
    rows.add(pin.pin, words, pin.changed ? { note: CHANGED, tone } : { tone });
  }
  shown += `\n${section(screen, "project files")}${rows.drawn(screen)}`;
  return shown;
}

function named(invocation: Invocation): string {
  return text(invocation, "name") ?? "";
}

async function listing(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const data = await connection.operation("list_threads", {}, terminal);
  if (flag(invocation, "json")) printJson(terminal, data);
  else terminal.out(threadList(screenOf(terminal), data));
}

type Listed = { [N in OperationName]: OperationResult<N> extends ThreadListing ? N : never }[OperationName];

function changing<N extends Listed>(name: N, args: (invocation: Invocation) => OperationInput<N>): (invocation: Invocation) => Promise<void> {
  return async (invocation) => {
    const { terminal } = invocation;
    const { connection } = await connect(invocation);
    const data: ThreadListing = await connection.operation(name, args(invocation), terminal);
    if (flag(invocation, "json")) printJson(terminal, data);
    else terminal.out(threadList(screenOf(terminal), data));
  };
}

async function choose(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const name = named(invocation);
  const { connection, character } = await connect(invocation);
  const hello = await connection.hello(character, name, helloDeadline());
  if (hello.selected_character !== character) throw characterNotFound(character);
  if (hello.selected_thread !== name) throw new Error(`thread ${JSON.stringify(name)} not found for ${character}; run \`shore thread\` to list available threads`);
  writeActiveThread(terminal.env, character, name);
  terminal.out(`Active thread set to ${name}\n`);
  const shell = terminal.env["SHORE_THREAD"];
  if (shell !== undefined && shell !== "" && shell !== name) printWarning(terminal, `SHORE_THREAD is set to ${shell} in this shell and overrides the saved selection; unset it to use ${name}`);
}

export function forgetArchived(terminal: Terminal, character: string, archived: string): void {
  if (readActiveThread(terminal.env, character) === archived) {
    try {
      clearActiveThread(terminal.env, character);
      terminal.err(`Cleared active thread ${archived}; falling back to most recently active thread\n`);
    } catch (error) {
      printError(terminal, `failed to clear active thread ${archived}: ${(error as Error).message}`);
    }
  }
  if (terminal.env["SHORE_THREAD"] === archived) printWarning(terminal, `SHORE_THREAD is still set to ${archived} in this shell; unset it`);
}

async function prompt(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const data = await connection.operation(flag(invocation, "refresh") ? "thread_prompt_refresh" : "thread_prompt", { name: named(invocation) }, terminal);
  if (flag(invocation, "json")) printJson(terminal, data);
  else terminal.out(threadPrompt(screenOf(terminal), data));
}

function created(invocation: Invocation): OperationInput<"create_thread"> {
  return {
    name: named(invocation),
    label: text(invocation, "label") ?? null,
    project: text(invocation, "project") ?? null,
    model: text(invocation, "model") ?? null,
  };
}

type Change = (connection: Connection, terminal: Terminal) => Promise<ThreadListing>;

function change<N extends Listed>(name: N, args: OperationInput<N>): Change {
  return async (connection, terminal) => {
    const data: ThreadListing = await connection.operation(name, args, terminal);
    return data;
  };
}

function threadChanges(invocation: Invocation): Change[] {
  const name = named(invocation);
  const changes: Change[] = [];
  if (flag(invocation, "no-archive")) changes.push(change("unarchive_thread", { name }));
  const label = cleared(invocation, "label");
  if (label !== undefined && flag(invocation, "auto-label")) throw new Error("cannot combine --label and --auto-label");
  if (label !== undefined) changes.push(change("thread_label", { name, label }));
  if (flag(invocation, "auto-label")) changes.push(change("thread_label", { name, auto: true }));
  const project = cleared(invocation, "project");
  if (project !== undefined) changes.push(change("thread_project", { name, project }));
  const pinned = switched(invocation, "pin");
  if (pinned !== undefined) changes.push(change("thread_pin", { name, pinned }));
  const hidden = switched(invocation, "hide");
  if (hidden === true && pinned === true) throw new Error("cannot combine --pin and --hide");
  if (hidden !== undefined) changes.push(change("thread_hide", { name, hidden }));
  const model = cleared(invocation, "model");
  if (model !== undefined) changes.push(change("thread_model", { name, model }));
  if (flag(invocation, "archive")) changes.push(change("archive_thread", { name }));
  return changes;
}

async function setThread(invocation: Invocation): Promise<void> {
  const changes = threadChanges(invocation);
  if (changes.length === 0) throw new Error("no changes specified; see `shore thread set --help`");
  const { terminal } = invocation;
  const { connection, character } = await connect(invocation);
  let data: ThreadListing | undefined;
  for (const apply of changes) data = await apply(connection, terminal);
  const last = required(data);
  if (flag(invocation, "json")) printJson(terminal, last);
  else terminal.out(threadList(screenOf(terminal), last));
  if (flag(invocation, "archive")) forgetArchived(terminal, character, named(invocation));
}

function forked(invocation: Invocation): OperationInput<"fork_thread"> {
  const count = text(invocation, "turns");
  return { name: named(invocation), from: text(invocation, "from") ?? null, turns: count === undefined ? null : Number(count) };
}

const THREAD: ArgSpec = { name: "NAME", help: "Thread ID from `shore thread`", completes: "threads" };
const NEW_NAME = "Thread ID (letters, digits, dots, hyphens, or underscores)";

const LABEL: OptionSpec = { long: "label", value: "LABEL", help: "Display label shown in thread lists" };
const PROJECT: OptionSpec = { long: "project", value: "PROJECT", help: "Project ID from `shore project`", completes: "projects" };
const MODEL: OptionSpec = { long: "model", value: "MODEL", help: "Thread-specific chat model override", completes: "models" };

export const THREADS: CommandSpec = {
  name: "thread",
  about: "List, switch, create, or update threads",
  options: [{ long: "json", help: "Output raw JSON", inherited: true }],
  commands: [
    { name: "use", about: "Set the active thread", args: [THREAD], run: choose },
    {
      name: "new",
      about: "Create an empty thread",
      examples: ["shore thread new garden --label 'The garden' --project garden"],
      args: [{ name: "NAME", help: NEW_NAME }],
      options: [LABEL, PROJECT, MODEL],
      run: changing("create_thread", created),
    },
    {
      name: "set",
      about: "Update a thread's label, project, model, pin, hidden, or archive status",
      more: "Multiple options can be combined.",
      examples: ["shore thread set side --label 'Side quests' --pin", "shore thread set side --auto-label", "shore thread set garden --project garden", "shore thread set old --archive"],
      args: [THREAD],
      options: [
        ...clearable(LABEL, "Clear label"),
        { long: "auto-label", help: "Generate a label from recent messages using the thread's chat model" },
        ...clearable(PROJECT, "Remove from project"),
        ...toggle("pin", "Pin thread to top of list", "Unpin thread"),
        ...toggle("hide", "Hide thread from the web sidebar", "Show thread in the web sidebar again"),
        ...clearable(MODEL, "Reset to character default model"),
        ...toggle("archive", "Archive thread (read-only, remains searchable)", "Unarchive thread, and its project if that is archived"),
      ],
      run: setThread,
    },
    {
      name: "prompt",
      about: "Show the system prompt for a thread",
      more: "Displays each prompt section followed by attached project file statuses.",
      args: [THREAD],
      options: [{ long: "refresh", help: "Reload prompt files and re-run commands first (invalidates prompt cache)" }],
      run: prompt,
    },
    {
      name: "fork",
      about: "Fork a new thread from an existing thread",
      more: "Creates an independent copy; subsequent changes do not affect the source thread.",
      args: [{ name: "NAME", help: NEW_NAME }],
      options: [
        { long: "from", value: "THREAD", help: "Source thread to fork (default: active thread)", completes: "threads" },
        { long: "turns", value: "N", help: "Copy only the last N turns including tool calls (default: full active context)", check: wholeNumber(U32_MAX) },
      ],
      run: changing("fork_thread", forked),
    },
  ],
  run: listing,
};
