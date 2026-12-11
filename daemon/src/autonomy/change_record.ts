// Shore's own record of a character's schedules: a git repository in the character's data that only Shore writes.
// Every state of a schedule file that Shore reads becomes an entry here before Shore does anything with it, so the record
// has what ran even when the file's own repository never did. What is in no file, like a wake she asked for or the
// user's pause, is an entry that changes no file. With a remote that refuses rewritten history, what was pushed can't be changed.
//
// An entry is written straight from what Shore read. There is no copy of the files beside the repository and no index, so
// nothing on disk can drift from the record or be slipped into the next entry.
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join, sep } from "node:path";

import { shoreLog } from "../log.ts";
import { runProcess } from "../tools/process.ts";
import { GIT_SAFETY_FLAGS } from "../tools/workspace.ts";
import { within } from "./schedule_scan.ts";

const REPO = "schedule-changes.git";
const BRANCH = "main";
const PUSH_AGAIN_MS = 60_000;
// A run of git on the record's own folder takes milliseconds, and a look waits for it. A push waits for the remote, and nothing waits for a push.
const GIT_LIMIT_MS = 5_000;
const PUSH_LIMIT_MS = 20_000;

export interface SeenFile {
  /** As the schedule list shows it: from the workspace, or the whole path of a file in a folder the user added. */
  file: string;
  content: string;
}

/** What a look could not say for sure. */
export interface SeenMore {
  /** Why nothing can be said of what was running as the files changed: the look was the first in a while. */
  found?: string | undefined;
  /** Files Shore couldn't read at this look. The record keeps what it has of each: not read is not removed. */
  unread?: readonly string[];
  /** Whether Shore couldn't read a file at the look before. A change in such a file is put down to nobody. */
  unseen?(file: string): boolean;
}

/** What of hers was running when Shore saw a change: the threads of the replies being written, and the wake, in words. */
export interface Running {
  replies: readonly string[];
  wake?: string | undefined;
}

/** Something that is in no file. It holds no words of hers: what a wake was asked to do stays with the wake, where deleting the wake removes it. */
export type RecordEvent =
  | { what: "asked"; number: number; thread?: string | undefined; due?: number | undefined; schedule?: string | undefined }
  | { what: "called off"; number: number; by: "her" | "the user" }
  | { what: "paused"; schedule: string; until?: number | undefined }
  | { what: "resumed"; schedule: string };

export interface Change {
  id: string;
  at: number;
  what: string;
  /** What of hers was running then. Empty when nothing was. */
  during: string[];
  /** Set when nothing says what was running as the change was made: Shore found it later. */
  found?: string;
  files: { path: string; how: "added" | "changed" | "removed" }[];
  /** For an entry that changes no file: the thread a wake was asked for, when it is due, until when a pause holds. */
  facts: Record<string, string>;
  /** A stretch before this entry in which Shore could not write the record. */
  gap?: string;
}

export interface RecordState {
  /** Why nothing can be recorded right now, and since when. */
  failing?: { since: number; why: string };
  /** Shore noticed that something else had changed the record while Shore ran. */
  touched?: { at: number; was: string; is: string; rewritten: boolean };
  /** Entries that are not on the remote, and why the last push failed. */
  unpushed?: { since: number; why: string };
  remote: boolean;
}

export interface ChangeRecordDeps {
  /** The character's data folder. */
  dir: string;
  now(): number;
  /** Where to push every entry, if the user named a remote. */
  remote?(): string | undefined;
  /** For tests: the git to run, and how long a run of it may take. */
  git?: string;
  gitLimitMs?: number;
}

const iso = (ms: number): string => new Date(ms).toISOString();

// Where a schedule file is kept in the record: under `workspace/` as the list shows it, or under `outside/` with its whole path.
export function keptAt(file: string): string | undefined {
  const parts = (sep === "/" ? file : file.replaceAll(sep, "/")).split("/").filter((part) => part !== "" && part !== ".");
  if (parts.length === 0 || parts.includes("..")) return undefined;
  return [file.startsWith("/") ? "outside" : "workspace", ...parts].join("/");
}

const shown = (kept: string): string => kept.startsWith("workspace/") ? kept.slice("workspace/".length) : kept.startsWith("outside/") ? kept.slice("outside".length) : kept;

const lastLine = (text: string): string => text.trim().split("\n").at(-1)?.trim() ?? "";

// What git calls a file's content, so that what Shore read can be compared with what the record holds without reading the record's files.
const blobOf = (content: string): string => createHash("sha1").update(`blob ${String(Buffer.byteLength(content))}\0`).update(content).digest("hex");

const quoted = (path: string): string => `"${path.replace(/[\\"]/gu, (each) => `\\${each}`).replace(/\n/gu, "\\n")}"`;

const data = (text: string): string => `data ${String(Buffer.byteLength(text))}\n${text}\n`;

function during(running: Running): string[] {
  return [...running.replies.map((thread) => `a reply in "${thread}"`), ...(running.wake === undefined ? [] : [running.wake])].map((each) => `During: ${each}`);
}

function inWords(event: RecordEvent): { what: string; facts: string[] } {
  switch (event.what) {
    case "asked": return {
      what: `asked for wake ${String(event.number)}${event.schedule === undefined ? "" : ` of "${event.schedule}"`}`,
      facts: [...(event.thread === undefined ? [] : [`Thread: ${event.thread}`]), ...(event.due === undefined ? [] : [`Due: ${iso(event.due)}`])],
    };
    case "called off": return { what: `${event.by === "her" ? "called off" : "the user called off"} wake ${String(event.number)}`, facts: [] };
    case "paused": return { what: `the user paused "${event.schedule}"`, facts: event.until === undefined ? [] : [`Until: ${iso(event.until)}`] };
    case "resumed": return { what: `the user resumed "${event.schedule}"`, facts: [] };
  }
}

type How = "added" | "changed" | "removed";

// What changed, in a line: each file by name, or counts when there are many.
function inLine(changed: readonly { path: string; how: How }[]): string {
  if (changed.length <= 3) return changed.map((each) => `${each.how} ${each.path}`).join(", ");
  return (["added", "changed", "removed"] as const).flatMap((how) => {
    const count = changed.filter((each) => each.how === how).length;
    return count === 0 ? [] : [`${how} ${String(count)}`];
  }).join(", ") + " schedule files";
}

function differing(before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): { path: string; how: How }[] {
  const paths = [...new Set([...before.keys(), ...after.keys()])].sort();
  return paths.flatMap((path) => {
    const was = before.get(path);
    const is = after.get(path);
    if (was === is) return [];
    return [{ path: shown(path), how: was === undefined ? "added" as const : is === undefined ? "removed" as const : "changed" as const }];
  });
}

const FACTS = ["Thread", "Due", "Until"];

export class ChangeRecord {
  readonly #deps: ChangeRecordDeps;
  readonly #repo: string;
  #queue: Promise<void> = Promise.resolve();
  /** The schedule files as the record's newest entry has them: git's name for each file's content, by its place in the record. Unknown until the first look after Shore starts. */
  #known: Map<string, string> | undefined;
  #head: string | undefined;
  #state: Omit<RecordState, "remote"> = {};
  #pushTriedAt = 0;
  #pushing: Promise<void> | undefined;
  #pushAgain = false;
  /** Set when the next entry about the files can't say what was running as they changed. */
  #found: string | undefined;

  constructor(deps: ChangeRecordDeps) {
    this.#deps = deps;
    this.#repo = join(deps.dir, REPO);
  }

  // The schedule files as Shore has just read them. An entry is made when they differ from the newest one. This never throws:
  // a record that can't be written says so in its state, and the schedules go on.
  async seen(files: readonly SeenFile[], running: Running, more: SeenMore = {}): Promise<void> {
    await this.#inTurn(async () => {
      const contents = new Map<string, string>();
      for (const each of files) {
        const at = keptAt(each.file);
        if (at !== undefined) contents.set(at, each.content);
      }
      const read = new Map([...contents].map(([path, content]) => [path, blobOf(content)]));
      // What couldn't be read stays in the record as the newest entry has it.
      const withUnread = (known: ReadonlyMap<string, string>): Map<string, string> => {
        const now = new Map<string, string>();
        for (const file of more.unread ?? []) {
          const at = keptAt(file);
          const blob = at === undefined ? undefined : known.get(at);
          if (at !== undefined && blob !== undefined) now.set(at, blob);
        }
        for (const [path, blob] of read) now.set(path, blob);
        return now;
      };
      const same = (known: ReadonlyMap<string, string>, now: ReadonlyMap<string, string>): boolean => known.size === now.size && [...now].every(([path, blob]) => known.get(path) === blob);
      if (this.#known !== undefined && same(this.#known, withUnread(this.#known))) {
        this.#pushLater();
        return;
      }
      // Nothing to record yet: no repository is made for a character without a schedule.
      if (this.#known === undefined && read.size === 0 && !await this.#exists()) {
        this.#known = read;
        return;
      }
      const started = this.#known === undefined;
      const fresh = await this.#begin();
      await this.#outside();
      if (started) this.#found ??= fresh ? "when the record began" : "when Shore started";
      this.#found ??= more.found;
      const known = this.#known ?? new Map<string, string>();
      const now = withUnread(known);
      const changed = differing(known, now);
      const found = this.#found ?? (changed.some((each) => more.unseen?.(each.path) === true) ? "after Shore could not read some of the schedule files" : undefined);
      this.#found = undefined;
      if (changed.length === 0) {
        this.#known = now;
        // Nothing differs, but the record could not be written for a while: it says so.
        if (this.#state.failing !== undefined) await this.#enter("the record can be written again", []);
        return;
      }
      const entry = new Map<string, { content: string } | { blob: string }>([...now].map(([path, blob]) => {
        const content = contents.get(path);
        return [path, content === undefined ? { blob } : { content }];
      }));
      await this.#enter(inLine(changed), found === undefined ? during(running) : [`Found: ${found}`], entry);
      this.#known = now;
    });
  }

  // Something that is in no file: a wake she asked for or called off, the user's pause.
  async note(event: RecordEvent, running: Running): Promise<void> {
    await this.#inTurn(async () => {
      await this.#begin();
      await this.#outside();
      const { what, facts } = inWords(event);
      await this.#enter(what, [...during(running), ...facts]);
    });
  }

  // The newest entries first.
  async entries(limit = 50): Promise<Change[]> {
    let out = "";
    await this.#inTurn(async () => {
      if (!await this.#exists()) return;
      const log = await this.#run(["log", `--max-count=${String(limit)}`, "--format=%x01%H%x00%ct%x00%s%x00%b%x00", "--name-status", "--no-renames", "--root", BRANCH]);
      if (log.code === 0) out = log.stdout;
    });
    const how: Record<string, How> = { A: "added", M: "changed", D: "removed" };
    return out.split("\x01").slice(1).map((entry): Change => {
      const [id = "", at = "0", what = "", body = "", rest = ""] = entry.split("\0");
      const lines = body.split("\n");
      const said = (label: string): string | undefined => lines.find((line) => line.startsWith(`${label}: `))?.slice(label.length + 2);
      const gap = said("Gap");
      const found = said("Found");
      return {
        id, at: Number(at) * 1000, what,
        during: lines.filter((line) => line.startsWith("During: ")).map((line) => line.slice(8)),
        ...(found === undefined ? {} : { found }),
        files: rest.split("\n").flatMap((line) => {
          const [kind = "", path = ""] = line.split("\t");
          const changed = how[kind];
          return changed === undefined ? [] : [{ path: shown(path), how: changed }];
        }),
        facts: Object.fromEntries(FACTS.flatMap((label) => {
          const value = said(label);
          return value === undefined ? [] : [[label.toLowerCase(), value]];
        })),
        ...(gap === undefined ? {} : { gap }),
      };
    });
  }

  // Whether an entry the user was shown before is still in the record. A record that was rewritten doesn't have it.
  async has(id: string): Promise<boolean> {
    if (!/^[0-9a-f]{40,64}$/u.test(id)) return false;
    let found = false;
    await this.#inTurn(async () => {
      if (!await this.#exists()) return;
      found = (await this.#run(["merge-base", "--is-ancestor", id, BRANCH])).code === 0;
    });
    return found;
  }

  // How the record stands: whether it can be written, whether anything but Shore changed it, and whether it is on its remote.
  async state(): Promise<RecordState> {
    await this.#inTurn(async () => {
      if (await this.#exists()) await this.#outside();
      this.#pushLater();
    });
    return { ...this.#state, remote: this.#deps.remote?.() !== undefined };
  }

  // Resolves once no push is under way. Entries don't wait for the remote, so that one that is slow or gone holds nothing up.
  async pushed(): Promise<void> {
    await this.#queue;
    while (this.#pushing !== undefined) await this.#pushing;
  }

  async #exists(): Promise<boolean> {
    return await Bun.file(join(this.#repo, "HEAD")).exists();
  }

  // The repository, made the first time there is something to record, with an entry that says the record began.
  // After a start, what the record holds is read from it once.
  async #begin(): Promise<boolean> {
    if (this.#head !== undefined && this.#known !== undefined) return false;
    if (!await this.#exists()) {
      await mkdir(this.#deps.dir, { recursive: true });
      const init = await this.#run(["init", "--quiet", "--bare", `--initial-branch=${BRANCH}`, this.#repo], false);
      if (init.code !== 0) throw new Error(`git init failed: ${lastLine(init.stderr)}`);
    }
    this.#head = await this.#tip();
    if (this.#head === undefined) {
      this.#known = new Map();
      await this.#enter("Shore began this record", []);
      return true;
    }
    this.#known = await this.#held(this.#head);
    // Entries are small loose files in the repository. Once per start git packs them if they have become many.
    await this.#run(["-c", "gc.autoDetach=false", "-c", "gc.auto=500", "gc", "--auto", "--quiet"]);
    return false;
  }

  async #tip(): Promise<string | undefined> {
    const tip = await this.#run(["rev-parse", "--verify", "--quiet", `refs/heads/${BRANCH}`]);
    // No such branch is an answer. Anything else is a repository git can't read, which is not the same as one that was rewritten.
    if (tip.code !== 0 && tip.code !== 1) throw new Error(`git rev-parse failed: ${lastLine(tip.stderr)}`);
    return tip.code === 0 ? tip.stdout.trim() : undefined;
  }

  // The files of an entry, each with git's name for its content.
  async #held(entry: string): Promise<Map<string, string>> {
    const listed = await this.#git(["ls-tree", "-r", "-z", entry]);
    return new Map(listed.split("\0").flatMap((line): [string, string][] => {
      const [about = "", path = ""] = line.split("\t");
      const blob = about.split(" ")[2];
      return blob === undefined || path === "" ? [] : [[path, blob]];
    }));
  }

  // While Shore runs, nothing else writes here. A newest entry that isn't the one Shore made last was put there, or the
  // entries were rewritten, by something else: the next entry says so, and so does the state.
  async #outside(): Promise<boolean> {
    const was = this.#head;
    if (was === undefined) return false;
    const is = await this.#tip();
    if (is === was) return false;
    const rewritten = is === undefined || (await this.#run(["merge-base", "--is-ancestor", was, is])).code !== 0;
    this.#state = { ...this.#state, touched: { at: this.#deps.now(), was, is: is ?? "", rewritten } };
    this.#head = is;
    // What the record has now is whatever was put there, so the next look compares against the record itself.
    this.#known = is === undefined ? new Map() : await this.#held(is);
    this.#found = "after the record was changed from outside";
    await this.#enter(rewritten ? "this record was rewritten by something other than Shore" : "this record was added to by something other than Shore", [`Was: ${was}`, `Is: ${is ?? "nothing"}`]);
    return true;
  }

  // One entry, on top of the newest. With files it holds exactly those and nothing else. Without, it changes no file.
  // A file comes as what Shore read, or as git's name for content the record has already: one that couldn't be read this time.
  async #enter(what: string, body: readonly string[], files?: ReadonlyMap<string, { content: string } | { blob: string }>): Promise<void> {
    const at = this.#deps.now();
    const failing = this.#state.failing;
    const lines = failing === undefined ? body : [...body, `Gap: Shore could not write this record from ${iso(failing.since)} to ${iso(at)}: ${failing.why}`];
    const who = `shore <shore@shore.local> ${String(Math.floor(at / 1000))} +0000`;
    const script = [
      `commit refs/heads/${BRANCH}\n`, "mark :1\n", `author ${who}\n`, `committer ${who}\n`,
      data([what, "", ...lines].join("\n").trimEnd() + "\n"),
      ...(this.#head === undefined ? [] : [`from ${this.#head}\n`]),
      ...(files === undefined ? [] : ["deleteall\n", ...[...files].sort(([a], [b]) => a < b ? -1 : 1).flatMap(([path, each]) => "content" in each ? [`M 100644 inline ${quoted(path)}\n`, data(each.content)] : [`M 100644 ${each.blob} ${quoted(path)}\n`])]),
      "\n", "get-mark :1\n",
    ].join("");
    const made = (await this.#git(["fast-import", "--quiet", "--date-format=raw"], script)).trim();
    if (!/^[0-9a-f]{40,64}$/u.test(made)) throw new Error("git made no entry");
    this.#head = made;
    const { failing: _mended, ...sound } = this.#state;
    this.#state = sound;
    this.#pushSoon();
  }

  #pushLater(): void {
    if (this.#state.unpushed !== undefined && this.#deps.now() - this.#pushTriedAt >= PUSH_AGAIN_MS) this.#pushSoon();
  }

  // Every entry goes to the remote as it is made, without the entry waiting for it. One push runs at a time.
  #pushSoon(): void {
    if (this.#deps.remote?.() === undefined) return;
    if (this.#pushing !== undefined) {
      this.#pushAgain = true;
      return;
    }
    this.#pushing = this.#push().catch(() => undefined).then(() => {
      this.#pushing = undefined;
      if (!this.#pushAgain) return;
      this.#pushAgain = false;
      this.#pushSoon();
    });
  }

  // A remote that has entries this record lacks refuses the push, which is how a rewritten record shows there:
  // nothing is forced, and the remote keeps what it had.
  async #push(): Promise<void> {
    const remote = this.#deps.remote?.();
    if (remote === undefined) return;
    this.#pushTriedAt = this.#deps.now();
    const pushed = await this.#run(["push", "--quiet", remote, `refs/heads/${BRANCH}:refs/heads/${BRANCH}`], true, undefined, PUSH_LIMIT_MS).catch((error: unknown) => ({ code: 1, stdout: "", stderr: String(error) }));
    if (pushed.code === 0) {
      const { unpushed: _sent, ...sound } = this.#state;
      this.#state = sound;
      return;
    }
    const refused = /non-fast-forward|fetch first|\[rejected\]/u.test(pushed.stderr);
    const why = refused ? "the remote has entries this record doesn't: the record here was rewritten, or something else pushed there" : lastLine(pushed.stderr);
    this.#state = { ...this.#state, unpushed: { since: this.#state.unpushed?.since ?? this.#deps.now(), why } };
  }

  async #git(args: readonly string[], stdin?: string): Promise<string> {
    const output = await this.#run(args, true, stdin);
    if (output.code !== 0) throw new Error(`git ${args[0] ?? ""} failed: ${lastLine(output.stderr)}`);
    return output.stdout;
  }

  async #run(args: readonly string[], inRepo = true, stdin?: string, limitMs = this.#deps.gitLimitMs ?? GIT_LIMIT_MS): Promise<{ code: number; stdout: string; stderr: string }> {
    const output = await within(limitMs, async (signal) => await runProcess(this.#deps.git ?? "git", [
      ...GIT_SAFETY_FLAGS, "-c", "safe.directory=*", "-c", "core.quotePath=false",
      ...(inRepo ? [`--git-dir=${this.#repo}`] : []),
      ...args,
    ], {
      cwd: this.#deps.dir,
      env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" },
      signal,
      ...(stdin === undefined ? {} : { stdin }),
    }));
    return { code: output.code ?? 1, stdout: output.stdout, stderr: output.stderr };
  }

  async #inTurn(work: () => Promise<void>): Promise<void> {
    const turn = this.#queue.then(work).catch((error: unknown) => {
      const said = error instanceof Error ? error.message : String(error);
      const why = /ENOENT|not found/u.test(said) ? "git isn't installed where Shore runs" : said;
      if (this.#state.failing === undefined) shoreLog.warn(`shore: the record of schedule changes at ${this.#deps.dir} can't be written: ${why}`);
      this.#state = { ...this.#state, failing: { since: this.#state.failing?.since ?? this.#deps.now(), why } };
      // What the record has is no longer known, so the next look compares against the record itself.
      this.#known = undefined;
      this.#head = undefined;
      this.#found = "after a time when the record could not be written";
    });
    this.#queue = turn;
    await turn;
  }
}
