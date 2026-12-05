import type { PinShown, ThreadForkResult, ThreadListing, ThreadPinStatus, ThreadPromptView, ThreadView } from "../protocol/operations.ts";
import type { OperationInput, OperationName, OperationResult } from "../operations/types.ts";
import { helloDeadline } from "./connection.ts";
import { screenOf, textLines, type Screen } from "./drawing.ts";
import { connect } from "./session.ts";
import { flag, list, text, U32_MAX, wholeNumber, type ArgSpec, type CommandSpec, type Invocation } from "./spec.ts";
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

function onThread(name: string, about: string, run: (invocation: Invocation) => Promise<void>, more: Partial<CommandSpec> = {}): CommandSpec {
  return { name, about, args: [THREAD], run, ...more };
}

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
    onThread("use", "Talk in another thread", choose),
    {
      name: "new",
      about: "Start a new, empty thread",
      examples: ["shore thread new garden --label 'The garden' --file '[[garden/]]'"],
      args: [{ name: "NAME", help: NEW_NAME }],
      options: [
        { long: "label", value: "LABEL", help: "The name the thread list shows" },
        { long: "purpose", value: "PURPOSE", help: "What the thread is for, in a line or two; the character sees it in the thread's prompt" },
        { long: "file", aliases: ["--pin"], value: "FILE", repeats: true, help: "A prompt file: a workspace path, a [[link]], or a command starting with !; repeat for more", completes: "workspace-files" },
        { long: "model", value: "MODEL", help: "A chat model for this thread alone", completes: "models" },
        { long: "compaction", help: "Compact at the [compaction] limits, as the home thread does, not only when the context fills up" },
      ],
      run: changing("create_thread", created),
    },
    onThread("label", "Set or clear a thread's label", changing("thread_label", (invocation) => ({ name: named(invocation), label: text(invocation, "label") ?? null })), { args: [THREAD, { name: "LABEL", help: "The new label; without it, the label is cleared", optional: true }] }),
    onThread("purpose", "Set or clear what a thread is for", changing("thread_purpose", (invocation) => ({ name: named(invocation), purpose: text(invocation, "purpose") ?? null })), {
      more: "The character sees the purpose in that thread's prompt.",
      args: [THREAD, { name: "PURPOSE", help: "A line or two; without it, the purpose is cleared", optional: true }],
    }),
    onThread("files", "Set a thread's prompt files", changing("thread_pins", (invocation) => ({ name: named(invocation), pins: [...list(invocation, "file")] })), {
      aliases: ["pins"],
      more: "Prompt files are workspace files, and the output of commands, kept in the thread's prompt. This replaces the list; give none to clear it.",
      examples: ["shore thread files main notes.md '[[lighthouse/]]' '!git log --oneline -5'"],
      args: [THREAD, { name: "FILE", help: "A workspace path, a [[link]], or a command starting with !", optional: true, many: true, completes: "workspace-files" }],
    }),
    onThread("prompt", "Show the system prompt a thread's next message sends", prompt, {
      more: "It is shown part by part, followed by what each prompt file shows.",
      options: [{ long: "refresh", help: "Read the prompt files and run their commands again first; the next message then misses the prompt cache" }],
    }),
    onThread("lock", "Stop the character changing a thread's label, purpose and prompt files", changing("thread_lock", (invocation) => ({ name: named(invocation), locked: true })), {
      more: "It can still edit the files themselves.",
    }),
    onThread("unlock", "Let the character change a thread's label, purpose and prompt files again", changing("thread_lock", (invocation) => ({ name: named(invocation), locked: false }))),
    onThread("hold", "Put a thread on hold", changing("thread_hold", (invocation) => ({ name: named(invocation), on_hold: true })), {
      more: "The character no longer sees a thread on hold, and no wake runs in it. Writing in it takes it off hold.",
    }),
    onThread("resume", "Take a thread off hold, so the character sees it again", changing("thread_hold", (invocation) => ({ name: named(invocation), on_hold: false }))),
    onThread("compaction", "Choose when a thread compacts", changing("thread_compaction", (invocation) => ({ name: named(invocation), compaction: text(invocation, "mode") === "on" })), {
      more: "`on` compacts at the [compaction] limits, as the home thread does. `off` compacts only when the thread nearly fills the model's context. `shore compact` compacts now either way.",
      args: [THREAD, { name: "MODE", help: "on or off", choices: ["on", "off"] }],
    }),
    onThread("move", "Move a thread in the list, or into or out of a folder", changing("thread_move", moved), {
      more: "The home thread stays at the top.",
      options: [
        { long: "folder", value: "FOLDER", help: "The folder to put it in", conflicts: ["no-folder"], completes: "folders" },
        { long: "no-folder", help: "Take it out of its folder" },
        { long: "before", value: "THREAD", help: "The thread to put it above; without it, it goes last", completes: "threads" },
      ],
    }),
    { name: "sort", about: "Choose how the threads outside folders are listed", args: [SORT], run: changing("thread_sort", (invocation) => ({ by_activity: text(invocation, "mode") === "activity" })) },
    FOLDERS,
    onThread("model", "Give a thread its own chat model, or clear it so the thread uses the character's", changing("thread_model", (invocation) => ({ name: named(invocation), model: text(invocation, "model") ?? null })), {
      hidden: true,
      args: [THREAD, { name: "MODEL", help: "The model, as provider:model_id; without it, the thread's own model is cleared", optional: true, completes: "models" }],
    }),
    onThread("home", "Make a thread the home thread", changing("thread_home", byName), {
      more: "A wake runs in the home thread unless its trigger names another.",
    }),
    onThread("archive", "Archive a thread", changing("archive_thread", byName, (invocation, character) => {
      forgetArchived(invocation.terminal, character, named(invocation));
    }), {
      more: "An archived thread stays listed and can be read, but not written in, and the character can still search it.",
    }),
    onThread("unarchive", "Bring an archived thread back, to write in again", changing("unarchive_thread", byName)),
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
