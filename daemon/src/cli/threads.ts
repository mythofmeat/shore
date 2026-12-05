import type { PinShown, ThreadForkResult, ThreadListing, ThreadPinStatus, ThreadPromptView, ThreadView } from "../protocol/operations.ts";
import type { OperationInput, OperationName, OperationResult } from "../operations/types.ts";
import { required } from "../util/required.ts";
import { helloDeadline, type Connection } from "./connection.ts";
import { screenOf, textLines, type Screen } from "./drawing.ts";
import { connect } from "./session.ts";
import { clearable, cleared, flag, list, switched, text, toggle, U32_MAX, wholeNumber, type ArgSpec, type CommandSpec, type Invocation, type OptionSpec } from "./spec.ts";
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
  const pins = thread.pins?.length ?? 0;
  const folder = filled(thread.folder);
  const model = filled(thread.chat_model);
  const source = filled(thread.forked_from?.source);
  const unread = thread.unread ?? 0;
  return [
    thread.home ? ["home"] : [],
    folder === "" ? [] : [`in ${folder}`],
    unread > 0 ? [`${String(unread)} new`] : [],
    thread.turns === undefined || thread.turns === null ? [] : [threadTurns(thread.turns, typeof thread.last_active === "string")],
    thread.warm === true ? ["cache warm"] : [],
    [thread.compaction ? "compacts at limits" : "compacts when full"],
    model === "" ? [] : [model],
    source === "" ? [] : [`forked from ${source}`],
    pins > 0 ? [`${String(pins)} prompt file${pins === 1 ? "" : "s"}`] : [],
    thread.locked === true ? ["locked"] : [],
    thread.on_hold === true ? ["on hold"] : [],
    typeof thread.archived === "string" ? ["archived"] : [],
  ].flat().join(DOT);
}

export function threadNote(thread: Pick<ThreadView, "label" | "purpose">): string {
  const label = filled(thread.label);
  const purpose = filled(thread.purpose);
  if (purpose === "") return label;
  return label === "" ? purpose : `${label} — ${purpose}`;
}

function forkNote(data: ThreadListing | ThreadForkResult): string | undefined {
  if (!("fork" in data)) return undefined;
  const { fork } = data;
  const copied = turns(fork.turns);
  const scope = fork.scope === "last_turns" ? `the last ${copied}` : `the whole active context, ${copied}`;
  return `${fork.thread} started as a copy of ${fork.source}: ${scope}. From here, each changes on its own`;
}

export function threadList(screen: Screen, data: ThreadListing | ThreadForkResult): string {
  const { threads } = data;
  const heading = section(screen, "threads", data.character === "" ? undefined : data.character);
  if (threads.length === 0) return `${heading}${empty(screen, "no threads")}`;
  const rows = new Rows();
  for (const thread of threads) rows.add(thread.id, threadFacts(thread), { mark: thread.current ? "active" : "none", note: threadNote(thread), tone: thread.current ? "active" : "plain" });
  const fork = forkNote(data);
  const emptyFolders = (data.folders ?? []).map((folder) => folder.name).filter((name) => !threads.some((thread) => thread.folder === name));
  const notes = [
    ...(fork === undefined ? [] : [fork]),
    ...(emptyFolders.length === 0 ? [] : [`empty folders: ${emptyFolders.join(", ")}`]),
  ];
  return `${heading}${rows.drawn(screen)}${notes.length === 0 ? "" : `\n${notes.map((line) => note(screen, line)).join("")}`}`;
}

function size(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  const tenths = Math.floor((bytes * 10) / 1024);
  const whole = String(Math.floor(tenths / 10));
  return tenths % 10 === 0 ? `${whole} KB` : `${whole}.${String(tenths % 10)} KB`;
}

const PAST_LIMIT = "past what a thread's prompt files can take together";
const CHANGED = "changed in the workspace since; --refresh shows the new version";

const PIN_STATES: Readonly<Record<Exclude<PinShown, "nothing">, { readonly words: string; readonly tone: Tint }>> = {
  whole: { words: "", tone: "plain" },
  cut: { words: `, cut: ${PAST_LIMIT}`, tone: "warn" },
  left_out: { words: `, left out: ${PAST_LIMIT}`, tone: "bad" },
};

function pinState(pin: ThreadPinStatus): { readonly words: string; readonly tone: Tint } {
  if (pin.shown !== "nothing") {
    const state = PIN_STATES[pin.shown];
    return { words: `${size(pin.bytes)}${state.words}`, tone: state.tone };
  }
  return pin.pin.startsWith("!") ? { words: "hasn't run yet; it runs with the next message", tone: "muted" } : { words: "empty, or not in the workspace", tone: "bad" };
}

export function threadPrompt(screen: Screen, view: ThreadPromptView): string {
  const parts = view.parts.map((part) => `${section(screen, part.label, part.changed ? CHANGED : undefined)}${textLines(part.text).map((line) => `${line === "" ? "" : indentTo(0)}${line}\n`).join("")}`);
  let shown = view.parts.length === 0 ? empty(screen, "no system prompt") : parts.join("\n");
  if (view.pins.length === 0) return shown;
  const rows = new Rows();
  for (const pin of view.pins) {
    const { words, tone } = pinState(pin);
    rows.add(pin.pin, words, pin.changed ? { note: CHANGED, tone } : { tone });
  }
  shown += `\n${section(screen, "prompt files")}${rows.drawn(screen)}`;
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

function changing<N extends Listed>(name: N, args: (invocation: Invocation) => OperationInput<N>, after?: (invocation: Invocation, character: string) => void): (invocation: Invocation) => Promise<void> {
  return async (invocation) => {
    const { terminal } = invocation;
    const { connection, character } = await connect(invocation);
    const data: ThreadListing = await connection.operation(name, args(invocation), terminal);
    if (flag(invocation, "json")) printJson(terminal, data);
    else terminal.out(threadList(screenOf(terminal), data));
    after?.(invocation, character);
  };
}

async function choose(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const name = named(invocation);
  const { connection, character } = await connect(invocation);
  const hello = await connection.hello(character, name, helloDeadline());
  if (hello.selected_thread !== name) throw new Error(`no thread named ${JSON.stringify(name)} for ${character}; \`shore thread\` lists them`);
  writeActiveThread(terminal.env, character, name);
  terminal.out(`Talking in thread ${name}\n`);
  const shell = terminal.env["SHORE_THREAD"];
  if (shell !== undefined && shell !== "" && shell !== name) printWarning(terminal, `SHORE_THREAD names ${shell} in this shell, so commands here still talk in ${shell}; unset it to use ${name}`);
}

function forgetArchived(terminal: Terminal, character: string, archived: string): void {
  if (readActiveThread(terminal.env, character) === archived) {
    try {
      clearActiveThread(terminal.env, character);
      terminal.err(`${archived} was the thread you talked in; back to the home thread\n`);
    } catch (error) {
      printError(terminal, `could not forget thread ${archived}: ${(error as Error).message}`);
    }
  }
  if (terminal.env["SHORE_THREAD"] === archived) printWarning(terminal, `SHORE_THREAD still names ${archived} in this shell; unset it`);
}

async function prompt(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const data = await connection.operation(flag(invocation, "refresh") ? "thread_prompt_refresh" : "thread_prompt", { name: named(invocation) }, terminal);
  if (flag(invocation, "json")) printJson(terminal, data);
  else terminal.out(threadPrompt(screenOf(terminal), data));
}

function created(invocation: Invocation): OperationInput<"create_thread"> {
  const purpose = text(invocation, "purpose");
  const pins = list(invocation, "file");
  return {
    name: named(invocation),
    label: text(invocation, "label") ?? null,
    model: text(invocation, "model") ?? null,
    compaction: flag(invocation, "compaction"),
    ...(purpose === undefined ? {} : { purpose }),
    ...(pins.length === 0 ? {} : { pins: [...pins] }),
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
  if (label !== undefined) changes.push(change("thread_label", { name, label }));
  const purpose = cleared(invocation, "purpose");
  if (purpose !== undefined) changes.push(change("thread_purpose", { name, purpose }));
  const files = list(invocation, "file");
  if (files.length > 0 || flag(invocation, "no-files")) changes.push(change("thread_pins", { name, pins: [...files] }));
  const model = cleared(invocation, "model");
  if (model !== undefined) changes.push(change("thread_model", { name, model }));
  const compaction = switched(invocation, "compaction");
  if (compaction !== undefined) changes.push(change("thread_compaction", { name, compaction }));
  const locked = switched(invocation, "lock");
  if (locked !== undefined) changes.push(change("thread_lock", { name, locked }));
  const held = switched(invocation, "hold");
  if (held !== undefined) changes.push(change("thread_hold", { name, on_hold: held }));
  if (flag(invocation, "home")) changes.push(change("thread_home", { name }));
  if (flag(invocation, "archive")) changes.push(change("archive_thread", { name }));
  return changes;
}

async function setThread(invocation: Invocation): Promise<void> {
  const changes = threadChanges(invocation);
  if (changes.length === 0) throw new Error("say what to change; `shore thread set --help` lists what can be");
  const { terminal } = invocation;
  const { connection, character } = await connect(invocation);
  let data: ThreadListing | undefined;
  for (const apply of changes) data = await apply(connection, terminal);
  const last = required(data);
  if (flag(invocation, "json")) printJson(terminal, last);
  else terminal.out(threadList(screenOf(terminal), last));
  if (flag(invocation, "archive")) forgetArchived(terminal, character, named(invocation));
}

function moved(invocation: Invocation): OperationInput<"thread_move"> {
  const folder = flag(invocation, "no-folder") ? "" : (text(invocation, "folder") ?? null);
  return { name: named(invocation), folder, before: text(invocation, "before") ?? null };
}

function forked(invocation: Invocation): OperationInput<"fork_thread"> {
  const count = text(invocation, "turns");
  return { name: named(invocation), from: text(invocation, "from") ?? null, turns: count === undefined ? null : Number(count) };
}

const THREAD: ArgSpec = { name: "NAME", help: "The thread's id, as `shore thread` lists it", completes: "threads" };
const FOLDER: ArgSpec = { name: "NAME", help: "The folder's name", completes: "folders" };
const NEW_NAME = "The new thread's id: letters, digits, dots, dashes or underscores";
const SORT: ArgSpec = { name: "MODE", help: "activity puts the latest activity first; manual keeps the order you put them in", choices: ["activity", "manual"] };
const byName = (invocation: Invocation): { name: string } => ({ name: named(invocation) });

const LABEL: OptionSpec = { long: "label", value: "LABEL", help: "The name the thread list shows" };
const PURPOSE: OptionSpec = { long: "purpose", value: "PURPOSE", help: "What the thread is for, in a line or two; the character sees it in the thread's prompt" };
const FILE: OptionSpec = { long: "file", value: "FILE", repeats: true, help: "A prompt file: a workspace path, a [[link]], or a command starting with !; repeat for more", completes: "workspace-files" };
const MODEL: OptionSpec = { long: "model", value: "MODEL", help: "A chat model for this thread alone", completes: "models" };
const COMPACTION = "Compact at the [compaction] limits, as the home thread does, not only when the context fills up";

const FOLDERS: CommandSpec = {
  name: "folder",
  about: "Make, rename, delete, move or sort folders of threads",
  commands: [
    { name: "new", about: "Make a folder", more: "It starts empty, at the end of the list.", args: [{ name: "NAME", help: "The folder's name" }], run: changing("thread_folder_create", byName) },
    { name: "rename", about: "Rename a folder", args: [FOLDER, { name: "TO", help: "The new name" }], run: changing("thread_folder_rename", (invocation) => ({ name: named(invocation), to: text(invocation, "to") ?? "" })) },
    { name: "delete", about: "Delete a folder", more: "Its threads go back to the list outside folders; none is archived.", args: [FOLDER], run: changing("thread_folder_delete", byName) },
    {
      name: "move",
      about: "Move a folder among the folders",
      args: [FOLDER],
      options: [{ long: "before", value: "FOLDER", help: "The folder to put it above; without it, it goes last", completes: "folders" }],
      run: changing("thread_folder_move", (invocation) => ({ name: named(invocation), before: text(invocation, "before") ?? null })),
    },
    { name: "sort", about: "Choose how a folder lists its threads", args: [FOLDER, SORT], run: changing("thread_folder_sort", (invocation) => ({ name: named(invocation), by_activity: text(invocation, "mode") === "activity" })) },
  ],
};

export const THREADS: CommandSpec = {
  name: "thread",
  about: "List threads, switch to one, or change one",
  options: [{ long: "json", help: "Output raw JSON", inherited: true }],
  commands: [
    { name: "use", about: "Talk in another thread", args: [THREAD], run: choose },
    {
      name: "new",
      about: "Start a new, empty thread",
      examples: ["shore thread new garden --label 'The garden' --file '[[garden/]]'"],
      args: [{ name: "NAME", help: NEW_NAME }],
      options: [LABEL, PURPOSE, FILE, MODEL, { long: "compaction", help: COMPACTION }],
      run: changing("create_thread", created),
    },
    {
      name: "set",
      about: "Change a thread's label, purpose, prompt files, model, or whether it is locked, on hold or archived",
      more: "Prompt files are workspace files, and the output of commands, kept in the thread's prompt. Give as many changes as you like.",
      examples: ["shore thread set side --label 'Side quests' --hold", "shore thread set main --file notes.md --file '!git log --oneline -5'", "shore thread set old --archive"],
      args: [THREAD],
      options: [
        ...clearable(LABEL, "Clear the label"),
        ...clearable(PURPOSE, "Clear the purpose"),
        ...clearable({ ...FILE, help: "A prompt file to replace the ones it has: a workspace path, a [[link]], or a command starting with !; repeat for more" }, "Clear the prompt files", "no-files"),
        ...clearable(MODEL, "Go back to the character's chat model"),
        ...toggle("compaction", COMPACTION, "Compact only when the context nearly fills up"),
        ...toggle("lock", "Stop the character changing the label, purpose and prompt files; it can still edit the files themselves", "Let the character change them again"),
        ...toggle("hold", "Put it on hold: the character no longer sees it, and no wake runs in it, until you write in it", "Take it off hold"),
        { long: "home", help: "Make it the home thread, where a wake runs unless its trigger names another" },
        ...toggle("archive", "Archive it: it stays listed and searchable, but can't be written in", "Bring it back from the archive"),
      ],
      run: setThread,
    },
    {
      name: "prompt",
      about: "Show the system prompt a thread's next message sends",
      more: "It is shown part by part, followed by what each prompt file shows.",
      args: [THREAD],
      options: [{ long: "refresh", help: "Read the prompt files and run their commands again first; the next message then misses the prompt cache" }],
      run: prompt,
    },
    {
      name: "move",
      about: "Move a thread in the list, or into or out of a folder",
      more: "The home thread stays at the top.",
      args: [THREAD],
      options: [
        { long: "folder", value: "FOLDER", help: "The folder to put it in", conflicts: ["no-folder"], completes: "folders" },
        { long: "no-folder", help: "Take it out of its folder" },
        { long: "before", value: "THREAD", help: "The thread to put it above; without it, it goes last", completes: "threads" },
      ],
      run: changing("thread_move", moved),
    },
    { name: "sort", about: "Choose how the threads outside folders are listed", args: [SORT], run: changing("thread_sort", (invocation) => ({ by_activity: text(invocation, "mode") === "activity" })) },
    FOLDERS,
    {
      name: "fork",
      about: "Start a new thread with a copy of another one's conversation",
      more: "After that the two are separate: a change in one leaves the other alone.",
      args: [{ name: "NAME", help: NEW_NAME }],
      options: [
        { long: "from", value: "THREAD", help: "The thread to copy; defaults to the one you are talking in", completes: "threads" },
        { long: "turns", value: "N", help: "Copy only your last N turns, with their tool calls; without it, the whole current context is copied", check: wholeNumber(U32_MAX) },
      ],
      run: changing("fork_thread", forked),
    },
  ],
  run: listing,
};
