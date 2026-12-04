import type { PinShown, ThreadForkResult, ThreadListing, ThreadPinStatus, ThreadPromptView, ThreadView } from "../protocol/operations.ts";
import type { OperationInput, OperationName, OperationResult } from "../operations/types.ts";
import { helloDeadline } from "./connection.ts";
import { screenOf, textLines, type Screen } from "./drawing.ts";
import { connect } from "./session.ts";
import { flag, list, text, U32_MAX, wholeNumber, type ArgSpec, type CommandSpec, type Invocation } from "./spec.ts";
import { clearActiveThread, readActiveThread, writeActiveThread } from "./state.ts";
import { printError, printJson, type Terminal } from "./terminal.ts";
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
    thread.warm === true ? ["warm"] : [],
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
  return `${fork.thread} is a snapshot of ${fork.source}: ${scope}. Each side is edited and compacted on its own from here`;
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
    "a wake runs in home, unless its trigger names another thread",
    ...(threads.some((thread) => thread.warm === true) ? ["warm is the thread holding the cache slot; a turn anywhere else pays to rebuild it"] : []),
    ...(threads.some((thread) => thread.locked === true) ? ["a locked thread's label, purpose and prompt files change only when you change them"] : []),
    ...(threads.some((thread) => thread.on_hold === true) ? ["the character doesn't see a thread on hold; writing in it, or `shore thread resume`, brings it back"] : []),
    ...(threads.some((thread) => typeof thread.archived === "string") ? ["an archived thread can be read but not written in; `shore thread unarchive` brings it back"] : []),
  ];
  return `${heading}${rows.drawn(screen)}\n${notes.map((line) => note(screen, line)).join("")}`;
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
    else terminal.out(`\n${threadList(screenOf(terminal), data)}`);
    after?.(invocation, character);
  };
}

async function choose(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const name = named(invocation);
  const { connection, character } = await connect(invocation);
  const hello = await connection.hello(character, name, helloDeadline());
  if (hello.selected_thread !== name) throw new Error(`no thread named ${JSON.stringify(name)} for ${character}; run \`shore thread\` to list them`);
  writeActiveThread(terminal.env, character, name);
  terminal.out(`Talking in thread: ${name}\nTo override per-terminal: export SHORE_THREAD=${name}\n`);
}

function forgetArchived(terminal: Terminal, character: string, archived: string): void {
  if (readActiveThread(terminal.env, character) === archived) {
    try {
      clearActiveThread(terminal.env, character);
      terminal.out(`${archived} was your saved thread; back to the home thread\n`);
    } catch (error) {
      printError(terminal, `could not forget thread ${archived}: ${(error as Error).message}`);
    }
  }
  if (terminal.env["SHORE_THREAD"] === archived) terminal.err(`SHORE_THREAD still names ${archived} in this shell — unset it\n`);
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

const THREAD: ArgSpec = { name: "NAME", help: "Thread id", completes: "threads" };
const FOLDER: ArgSpec = { name: "NAME", help: "Folder name", completes: "folders" };
const NEW_NAME = "Thread id: letters, digits, dot, dash or underscore";
const SORT: ArgSpec = { name: "MODE", help: "", choices: ["activity", "manual"] };
const byName = (invocation: Invocation): { name: string } => ({ name: named(invocation) });

function onThread(name: string, about: string, run: (invocation: Invocation) => Promise<void>, more: Partial<CommandSpec> = {}): CommandSpec {
  return { name, about, args: [THREAD], run, ...more };
}

const FOLDERS: CommandSpec = {
  name: "folder",
  about: "Named groups of threads",
  commands: [
    { name: "new", about: "Make a folder. It starts empty, at the end of the list", args: [{ name: "NAME", help: "Folder name" }], run: changing("thread_folder_create", byName) },
    { name: "rename", about: "Rename a folder", args: [FOLDER, { name: "TO", help: "New name" }], run: changing("thread_folder_rename", (invocation) => ({ name: named(invocation), to: text(invocation, "to") ?? "" })) },
    { name: "delete", about: "Delete a folder. Its threads go back to the list outside folders; none is archived", args: [FOLDER], run: changing("thread_folder_delete", byName) },
    {
      name: "move",
      about: "Move a folder to another place among the folders",
      args: [FOLDER],
      options: [{ long: "before", value: "BEFORE", help: "Folder to place it above; omit for the end", completes: "folders" }],
      run: changing("thread_folder_move", (invocation) => ({ name: named(invocation), before: text(invocation, "before") ?? null })),
    },
    { name: "sort", about: "Choose how a folder lists its threads: by last activity, or in the order you put them", args: [FOLDER, SORT], run: changing("thread_folder_sort", (invocation) => ({ name: named(invocation), by_activity: text(invocation, "mode") === "activity" })) },
  ],
};

export const THREADS: CommandSpec = {
  name: "thread",
  about: "List conversation threads, or switch to another one",
  options: [{ long: "json", help: "Output raw JSON", inherited: true }],
  commands: [
    onThread("use", "Talk in another thread", choose),
    {
      name: "new",
      about: "Start a new, empty thread",
      args: [{ name: "NAME", help: NEW_NAME }],
      options: [
        { long: "label", value: "LABEL", help: "Human-readable label" },
        { long: "purpose", value: "PURPOSE", help: "What the thread is for, in a line or two; the character sees it in this thread's prompt" },
        { long: "file", aliases: ["--pin"], value: "FILE", repeats: true, help: "A prompt file for this thread: a workspace path or [[link]], or a command starting with !, whose output is kept instead; repeat for more", completes: "workspace-files" },
        { long: "model", value: "MODEL", help: "Chat model for this thread alone", completes: "models" },
        { long: "compaction", help: "Compact at the compaction limits, as home does, not only when the context fills up (see `shore thread compaction`)" },
      ],
      run: changing("create_thread", created),
    },
    onThread("label", "Set or clear a thread's label", changing("thread_label", (invocation) => ({ name: named(invocation), label: text(invocation, "label") ?? null })), { args: [THREAD, { name: "LABEL", help: "New label; omit to clear it", optional: true }] }),
    onThread("purpose", "Set or clear what a thread is for. The character sees it in that thread's prompt", changing("thread_purpose", (invocation) => ({ name: named(invocation), purpose: text(invocation, "purpose") ?? null })), { args: [THREAD, { name: "PURPOSE", help: "A line or two; omit to clear it", optional: true }] }),
    onThread("files", "Set a thread's prompt files: workspace files, and commands whose output is kept", changing("thread_pins", (invocation) => ({ name: named(invocation), pins: [...list(invocation, "file")] })), {
      aliases: ["pins"],
      args: [THREAD, { name: "FILE", help: "Paths in the workspace, [[links]] like [[notes]] or [[lighthouse/]], or commands starting with !, like '!git log --oneline -5'; give none to clear the list", optional: true, many: true, completes: "workspace-files" }],
    }),
    onThread("prompt", "Show the system prompt a thread's next message sends, part by part, and what each of its prompt files shows", prompt, {
      options: [{ long: "refresh", help: "Read its prompt files and run its commands again first; the next message then misses the prompt cache" }],
    }),
    onThread("lock", "Lock a thread's label, purpose and prompt files, so only you change them. The character can still edit the files themselves", changing("thread_lock", (invocation) => ({ name: named(invocation), locked: true }))),
    onThread("unlock", "Unlock a thread, so the character can change its label, purpose and prompt files again", changing("thread_lock", (invocation) => ({ name: named(invocation), locked: false }))),
    onThread("hold", "Put a thread on hold: the character no longer sees it, and no wake runs in it. Writing in it resumes it", changing("thread_hold", (invocation) => ({ name: named(invocation), on_hold: true }))),
    onThread("resume", "Resume a thread on hold, so the character sees it again", changing("thread_hold", (invocation) => ({ name: named(invocation), on_hold: false }))),
    onThread("compaction", "Choose when a thread compacts", changing("thread_compaction", (invocation) => ({ name: named(invocation), compaction: text(invocation, "mode") === "on" })), {
      more: "`on` compacts at the [compaction] limits, as the home thread does. `off` compacts only when the thread nearly fills the model's context. `shore compact` compacts now either way.",
      args: [THREAD, { name: "MODE", help: "on or off", choices: ["on", "off"] }],
    }),
    onThread("move", "Move a thread to another place in the list, or into or out of a folder. The home thread stays at the top", changing("thread_move", moved), {
      options: [
        { long: "folder", value: "FOLDER", help: "Folder to put it in", conflicts: ["no-folder"], completes: "folders" },
        { long: "no-folder", help: "Take it out of its folder" },
        { long: "before", value: "BEFORE", help: "Thread to place it above; omit for the end of the list", completes: "threads" },
      ],
    }),
    { name: "sort", about: "Choose how threads outside folders are listed: by last activity, or in the order you put them", args: [SORT], run: changing("thread_sort", (invocation) => ({ by_activity: text(invocation, "mode") === "activity" })) },
    FOLDERS,
    onThread("model", "Give a thread its own chat model, or clear it so the thread uses the character's", changing("thread_model", (invocation) => ({ name: named(invocation), model: text(invocation, "model") ?? null })), {
      hidden: true,
      args: [THREAD, { name: "MODEL", help: "Model as provider:model_id; omit to clear it", optional: true, completes: "models" }],
    }),
    onThread("home", "Make a thread home. This is where a wake runs when its trigger names no thread", changing("thread_home", byName)),
    onThread("archive", "Archive a thread: it stays listed, to read or unarchive, and the character can still search its messages", changing("archive_thread", byName, (invocation, character) => {
      forgetArchived(invocation.terminal, character, named(invocation));
    })),
    onThread("unarchive", "Bring an archived thread back, to write in again", changing("unarchive_thread", byName)),
    {
      name: "fork",
      about: "Fork a thread: the new one starts with a copy of its conversation",
      more: "After that the two are separate: a change in one leaves the other alone.",
      args: [{ name: "NAME", help: "Thread id for the new thread: letters, digits, dot, dash or underscore" }],
      options: [
        { long: "from", value: "FROM", help: "Thread to copy from; defaults to the one you are talking in", completes: "threads" },
        { long: "turns", value: "TURNS", help: "Copy only the last N of your turns, with their whole tool exchanges. Omit to copy the complete active context", check: wholeNumber(U32_MAX) },
      ],
      run: changing("fork_thread", forked),
    },
  ],
  run: listing,
};
