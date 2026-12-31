import { describe, expect, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatchTool, dispatchWithinDeadline, windowToolResult, withResultCeiling, type ToolContext } from "../src/tools/dispatch.ts";
import { withPromptChanges } from "../src/tools/bash.ts";
import { rejectionOf } from "./support/outcome.ts";
import { runToolUse, type ToolExecution } from "../src/tools/execute.ts";
import { CharacterWorkspace } from "../src/tools/character_workspace.ts";
import { BUILTIN_TOOL_SCHEMAS } from "./support/builtin_tool_schemas.ts";
import type { ServerMessage } from "../src/protocol/server.ts";
import { Texts } from "../src/texts/texts.ts";
import { shoreLog } from "../src/log.ts";
import { closeSelfDesk, selfDesk } from "../src/tools/self_desk.ts";
import { required } from "../src/util/required.ts";

async function failure(work: Promise<unknown>): Promise<string> {
  try { await work; } catch (error) { return String(error); }
  throw new Error("expected the operation to fail");
}

async function world() {
  const root = await mkdtemp(join(tmpdir(), "shore-bash-"));
  const workspaceDir = join(root, "workspace");
  const ctx: ToolContext = {
    texts: new Texts(), userName: "eve",
    workspaceDir, characterName: "Juniper Vale", characterDataDir: root,
    conversationDir: root, historyDbPath: join(root, "history.db"), configDir: root,
  };
  const frames: ServerMessage[] = [];
  const exec: ToolExecution = {
    ctx, sendDirect: (frame) => frames.push(frame), schemas: BUILTIN_TOOL_SCHEMAS,
    limits: { max_result_chars: 50_000, timeout_ms: 5_000 },
    now: () => new Date().toISOString(), newMessageId: () => "unused",
  };
  const run = (command: string, workdir?: string) => runToolUse({
    id: "bash-call", name: "bash", input: { command, ...(workdir === undefined ? {} : { workdir }) },
  }, exec);
  return { root, ctx, exec, frames, run };
}

describe("bash on Shore's tool surface", () => {

  test.each([{}, { command: 42 }, { command: "" }, { command: "pwd", workdir: 3 }, { command: "pwd", surprise: true }])(
    "rejects malformed input before touching the workspace: %j", async (input) => {
      const { exec, ctx } = await world();
      const result = await runToolUse({ id: "bad", name: "bash", input }, exec);
      expect(result.rejected).toBe(true);
      expect(result.isError).toBe(true);
      expect(await Bun.file(join(ctx.workspaceDir, "marker")).exists()).toBe(false);
    },
  );

  test("returns nonzero exit status and both output streams to the model", async () => {
    const { run } = await world();
    const result = await run("printf out; printf err >&2; exit 7");
    expect(result.isError).toBe(true);
    expect(result.raw).toMatch(/^bash: exit 7\nworkdir: [^\n]+\nout\nstderr:\nerr$/);
    expect(result.block).toMatchObject({ is_error: true });
    expect((await run("false | cat")).isError).toBe(true);
  });

  test("runs in the folder it names, inside the workspace or by its whole path, and in the workspace when it names none", async () => {
    const { root, ctx, run } = await world();
    const [notes, elsewhere] = [join(ctx.workspaceDir, "notes"), join(root, "elsewhere")];
    await Promise.all([notes, elsewhere].map((folder) => mkdir(folder, { recursive: true })));
    const ran = async (workdir?: string): Promise<string[]> => (await run("pwd -P", workdir)).raw.split("\n").slice(-2);
    expect(await ran("notes")).toEqual([`workdir: ${notes}`, await realpath(notes)]);
    expect(await ran(elsewhere)).toEqual([`workdir: ${elsewhere}`, await realpath(elsewhere)]);
    expect(await ran()).toEqual([`workdir: ${ctx.workspaceDir}`, await realpath(ctx.workspaceDir)]);
  });

  test("starts afresh each time, with nothing of the folder or the variables that the one before it set", async () => {
    const { ctx, run } = await world();
    await mkdir(join(ctx.workspaceDir, "notes"), { recursive: true });
    const set = await run("cd notes; export BED=3; pwd -P; echo \"bed $BED\"");
    expect(set.raw.split("\n").slice(-2)).toEqual([await realpath(join(ctx.workspaceDir, "notes")), "bed 3"]);
    const next = await run("pwd -P; echo \"bed $BED\"");
    expect(next.raw.split("\n").slice(-2)).toEqual([await realpath(ctx.workspaceDir), "bed "]);
  });

  test("stdin is closed instead of waiting for user input", async () => {
    const { run } = await world();
    expect((await run("if read -r value; then exit 9; fi; printf closed")).raw).toContain("closed");
  });

  test("bounds captured output while continuing to drain stdout and stderr", async () => {
    const { run, exec } = await world();
    exec.limits.max_result_chars = 200;
    const result = await run("head -c 1100000 /dev/zero | tr '\\0' x; head -c 1100000 /dev/zero | tr '\\0' y >&2; printf done > done.txt");
    expect(result.isError).toBe(false);
    expect(result.raw.length).toBeLessThan(2 * 1024 * 1024 + 1000);
    expect(result.raw).toContain("[process output truncated]");
    expect(result.window?.truncated).toBe(true);
    expect((await run("cat done.txt")).raw).toContain("done");
  });

  test("output cut at the limit ends with the user's wording of output_cut, on each stream, when their config points it at a file", async () => {
    const { run, ctx, root } = await world();
    await writeFile(join(root, "cut.md"), "(more was printed than Shore keeps)\n");
    ctx.workspace = new CharacterWorkspace(ctx.workspaceDir, undefined, [], { app: { texts: { output_cut: "cut.md" } }, dirs: { config: root } });
    const result = await run("head -c 1100000 /dev/zero | tr '\\0' x; head -c 1100000 /dev/zero | tr '\\0' y >&2");
    expect(result.raw.split("(more was printed than Shore keeps)").length).toBe(3);
    expect(result.raw).not.toContain("[process output truncated]");
  });

  test("dry-run blocks Bash before creating any files", async () => {
    const { ctx } = await world();
    ctx.dryRun = true;
    expect(await failure(dispatchTool("bash", { command: "touch marker" }, ctx))).toContain("dry-run");
    expect(await Bun.file(join(ctx.workspaceDir, "marker")).exists()).toBe(false);
  });

  test("timeout kills descendants and queues the edits to listed prompt files made before cancellation", async () => {
    const { ctx } = await world();
    ctx.workspace = new CharacterWorkspace(ctx.workspaceDir, undefined, ["notes/MAP.md"]);
    const queued: string[] = [];
    ctx.deferEdit = (path) => { queued.push(path); };
    expect(await failure(dispatchWithinDeadline("bash", {
      command: "mkdir notes; printf partial > notes/MAP.md; printf other > MEMORY.md; (trap '' TERM; sleep 1; printf leaked > leaked.txt) & wait",
    }, ctx, 150))).toContain("timed out");
    await Bun.sleep(1100);
    expect(await readFile(join(ctx.workspaceDir, "notes", "MAP.md"), "utf8")).toBe("partial");
    expect(queued).toEqual(["notes/MAP.md"]);
    expect(await Bun.file(join(ctx.workspaceDir, "leaked.txt")).exists()).toBe(false);
  });

  test("bash refuses a blank command, a NUL byte in the command or the workdir, and a character with no workspace", async () => {
    const { ctx } = await world();
    const form = "InvalidArgs: invalid args: command must be a non-empty string without NUL bytes";
    expect(await failure(dispatchTool("bash", { command: "   " }, ctx))).toBe(form);
    expect(await failure(dispatchTool("bash", { command: "ls\0" }, ctx))).toBe(form);
    expect(await failure(dispatchTool("bash", { command: "ls", workdir: "a\0b" }, ctx))).toBe("InvalidArgs: invalid args: workdir must be a string without NUL bytes");
    expect(await failure(dispatchTool("bash", { command: "ls" }, { ...ctx, workspaceDir: "" }))).toBe("InvalidArgs: invalid args: workspace not configured");
    expect(existsSync(ctx.workspaceDir)).toBe(false);
  });

  test("a stop before bash starts leaves the workspace as it was, and one while it runs comes back as that stop", async () => {
    const { ctx } = await world();
    const early = new Error("stopped early");
    expect(await rejectionOf(dispatchTool("bash", { command: "touch made" }, { ...ctx, signal: AbortSignal.abort(early) }))).toBe(early);
    expect(existsSync(ctx.workspaceDir)).toBe(false);
    const controller = new AbortController();
    const call = dispatchTool("bash", { command: "printf ready > ready; sleep 10" }, { ...ctx, signal: controller.signal });
    for (let attempts = 0; attempts < 100 && !await Bun.file(join(ctx.workspaceDir, "ready")).exists(); attempts += 1) await Bun.sleep(10);
    const late = new Error("stopped late");
    controller.abort(late);
    expect(await rejectionOf(call)).toBe(late);
  });

  test("bash is refused when the character's tools user can't be found, or bash can't be started, and says why", async () => {
    const { ctx } = await world();
    const elsewhere = new CharacterWorkspace(ctx.workspaceDir, { user: "no-such-user-shore-test", passEnv: [], noNewPrivs: true, checkLimitMs: 1000 });
    expect(await failure(dispatchTool("bash", { command: "ls" }, { ...ctx, workspace: elsewhere }))).toBe("ToolIoError: io: tools.user names no-such-user-shore-test, but this system has no user by that name");
    const lookedUp = new CharacterWorkspace(ctx.workspaceDir);
    const broken = new Error("passwd is unreadable");
    const user = spyOn(lookedUp, "user").mockRejectedValueOnce(broken);
    try {
      expect(await rejectionOf(dispatchTool("bash", { command: "ls" }, { ...ctx, workspace: lookedUp }))).toBe(broken);
    } finally {
      user.mockRestore();
    }
    const workspace = new CharacterWorkspace(ctx.workspaceDir);
    const run = spyOn(workspace, "run").mockRejectedValueOnce(new Error("spawn bash ENOENT"));
    try {
      expect(await failure(dispatchTool("bash", { command: "ls" }, { ...ctx, workspace }))).toBe(`ToolIoError: io: could not run bash in ${ctx.workspaceDir}: Error: spawn bash ENOENT. Bash must be installed on the daemon host.`);
    } finally {
      run.mockRestore();
    }
  });

  test("caller cancellation reaches the command and its child processes", async () => {
    const { ctx } = await world();
    const controller = new AbortController();
    ctx.signal = controller.signal;
    const call = dispatchTool("bash", { command: "printf ready > ready; sleep 10; touch leaked" }, ctx);
    for (let attempts = 0; attempts < 100 && !await Bun.file(join(ctx.workspaceDir, "ready")).exists(); attempts += 1) await Bun.sleep(10);
    controller.abort(new Error("user cancelled"));
    expect(await failure(call)).toContain("user cancelled");
    expect(await Bun.file(join(ctx.workspaceDir, "leaked")).exists()).toBe(false);
  });

  test("a long result is cut once, on line breaks, and its note counts exactly what is missing", async () => {
    const { run } = await world();
    const result = await run("seq 1 60000");
    const raw = result.raw;
    const head = raw.slice(0, raw.lastIndexOf("\n", 29_999) + 1);
    const tail = raw.slice(raw.indexOf("\n", raw.length - 20_001) + 1);
    const missing = raw.slice(head.length, raw.length - tail.length);
    const n = (value: number) => value.toLocaleString("en-US");
    const [lastShown, firstBack] = [Number(head.trimEnd().split("\n").at(-1)), Number(tail.split("\n")[0])];
    expect(lastShown).toBeGreaterThan(5_900);
    expect(firstBack).toBeGreaterThan(56_600);
    expect(head.length).toBeGreaterThan(29_990);
    expect(tail.length).toBeGreaterThan(19_990);
    expect(result.output).toBe(
      `${head.slice(0, -1)}\n\n[truncated: ${n(missing.length)} of ${n(raw.length)} characters omitted from middle ` +
      `(${n(firstBack - lastShown - 1)} lines); showing first ${n(head.length)} and last ${n(tail.length)} characters]\n\n${tail}`,
    );
    expect(result.window).toEqual({ output: result.output, truncated: true, originalChars: raw.length, headChars: head.length, tailChars: tail.length });
  });

  test("a result with no line break near the cut is cut inside a line and says so, and one that fits is left alone", () => {
    const note = (gone: number, all: number, head: number, tail?: number, lines?: string) =>
      `[truncated: ${String(gone)} of ${String(all)} characters omitted from ${tail === undefined ? "end" : "middle"}${lines === undefined ? "" : ` (${lines})`}; ` +
      `showing ${tail === undefined ? `first ${String(head)}` : `first ${String(head)} and last ${String(tail)}`} characters]`;
    const cut = (text: string, max = 10) => windowToolResult(new Texts(), text, max).output;

    expect(cut("x".repeat(100))).toBe(`xxxxxx\n\n${note(90, 100, 6, 4)}\n\nxxxx`);
    expect(cut(`abc\n${"x".repeat(96)}`)).toBe(`abc\n\n${note(92, 100, 4, 4)}\n\nxxxx`);
    expect(cut(`ab\n${"x".repeat(97)}`)).toBe(`ab\nxxx\n\n${note(90, 100, 6, 4)}\n\nxxxx`);
    expect(cut(`${"x".repeat(96)}\nabc`)).toBe(`xxxxxx\n\n${note(91, 100, 6, 3)}\n\nabc`);
    expect(cut(`${"x".repeat(95)}\nabcd`)).toBe(`xxxxxx\n\n${note(90, 100, 6, 4)}\n\nabcd`);
    expect(cut(`${"x".repeat(97)}\nab`)).toBe(`xxxxxx\n\n${note(90, 100, 6, 4)}\n\nx\nab`);
    expect(cut("aaaaa\nbbbbb\nccccc\nddd")).toBe(`aaaaa\n\n${note(12, 21, 6, 3, "2 lines")}\n\nddd`);
    expect(cut("aaaaa\nbbbbb\ncc\ndd", 14)).toBe(`aaaaa\n\n${note(6, 17, 6, 5, "1 line")}\n\ncc\ndd`);
    expect(cut("ab\ncd\nef", 1)).toBe(`a\n\n${note(7, 8, 1)}`);
    expect(cut("a\nbbbbbbb", 2)).toBe(`a\n\n${note(7, 9, 2, undefined, "0 lines")}`);
    expect(cut(`abcd\n${"x".repeat(95)}`)).toBe(`abcd\n\n${note(91, 100, 5, 4)}\n\nxxxx`);
    expect(cut(`${"x".repeat(92)}\n${"y".repeat(7)}`, 30)).toBe(`${"x".repeat(18)}\n\n${note(75, 100, 18, 7)}\n\nyyyyyyy`);
    expect(cut(`${"x".repeat(93)}\n${"y".repeat(6)}`, 30)).toBe(`${"x".repeat(18)}\n\n${note(70, 100, 18, 12)}\n\nxxxxx\nyyyyyy`);
    expect(cut("a\nbbbbbbbb", 3)).toBe(`a\n\n${note(7, 10, 2, 1)}\n\nb`);
    expect(cut("😀".repeat(20))).toBe(`${"😀".repeat(6)}\n\n${note(10, 20, 6, 4)}\n\n${"😀".repeat(4)}`);

    expect(windowToolResult(new Texts(), "0123456789", 10)).toEqual({ output: "0123456789", truncated: false, originalChars: 10, headChars: 10, tailChars: 0 });
    expect(windowToolResult(new Texts(), "x".repeat(100), 0).output).toBe("x".repeat(100));
    expect(windowToolResult(new Texts(), "x".repeat(100), 10)).toMatchObject({ truncated: true, originalChars: 100, headChars: 6, tailChars: 4 });
  });

  test("measured in bytes, a result of many-byte characters is cut sooner, never inside a character, and its note still counts characters", () => {
    const note = (gone: number, all: number, head: number, tail: number) =>
      `[truncated: ${String(gone)} of ${String(all)} characters omitted from middle; showing first ${String(head)} and last ${String(tail)} characters]`;
    const window = (text: string, max: number) => windowToolResult(new Texts(), text, max, "bytes");

    expect(window("é".repeat(5), 10)).toEqual({ output: "é".repeat(5), truncated: false, originalChars: 5, headChars: 5, tailChars: 0 });
    expect(windowToolResult(new Texts(), `${"é".repeat(5)}x`, 10).truncated).toBe(false);
    expect(window(`${"é".repeat(5)}x`, 10)).toEqual({ output: `ééé\n\n${note(1, 6, 3, 2)}\n\néx`, truncated: true, originalChars: 6, headChars: 3, tailChars: 2 });
    expect(window("😀".repeat(20), 40).output).toBe(`${"😀".repeat(6)}\n\n${note(10, 20, 6, 4)}\n\n${"😀".repeat(4)}`);
    expect(window(`aaaaa😀${"b".repeat(20)}`, 10)).toMatchObject({ truncated: true, headChars: 5, tailChars: 4 });
    expect(window(`${"b".repeat(20)}😀aaa`, 10)).toMatchObject({ truncated: true, headChars: 6, tailChars: 3 });
    expect(window("x".repeat(100), 10)).toEqual(windowToolResult(new Texts(), "x".repeat(100), 10));
  });

  test("a ceiling in bytes cuts a command's many-byte output where a ceiling in characters would not, and pages the read tool by bytes", async () => {
    const { run, exec, ctx } = await world();
    const wide = "printf 'é%.0s' $(seq 1 600)";
    const kept = (raw: string, head: number, tail: number) => {
      const chars = Array.from(raw);
      return Buffer.byteLength(chars.slice(0, head).join("")) + Buffer.byteLength(chars.slice(chars.length - tail).join(""));
    };
    expect((await run(wide)).window?.truncated).toBe(false);
    expect((await withResultCeiling(1_000, () => run(wide))).window?.truncated).toBe(false);
    const capped = await withResultCeiling(1_000, () => run(wide), "bytes");
    const window = required(capped.window);
    expect(window.truncated).toBe(true);
    expect(kept(capped.raw, window.headChars, window.tailChars)).toBeLessThanOrEqual(1_000);
    expect(kept(capped.raw, window.headChars, window.tailChars)).toBeGreaterThan(990);

    await mkdir(ctx.workspaceDir, { recursive: true });
    await writeFile(join(ctx.workspaceDir, "wide.txt"), `${Array.from({ length: 20 }, () => "é".repeat(10)).join("\n")}\n`);
    const read = async (measure?: "bytes") => {
      const go = () => runToolUse({ id: "read-call", name: "read", input: { file_path: "wide.txt" } }, exec);
      return (await withResultCeiling(700, go, measure)).output.split("\n");
    };
    expect((await read()).at(-1)).toBe("Partial view. Continue with offset=15 and limit=2000.");
    expect((await read("bytes")).at(-1)).toBe("Partial view. Continue with offset=9 and limit=2000.");
  });

  test("a provider's own ceiling replaces a larger or absent limit, so the result is cut once", async () => {
    const { run, exec } = await world();
    const shown = async (ceiling?: number) => {
      const result = await (ceiling === undefined ? run("seq 1 1000") : withResultCeiling(ceiling, () => run("seq 1 1000")));
      const notes = result.output.match(/\[truncated:/g) ?? [];
      return { notes: notes.length, kept: (result.window?.headChars ?? 0) + (result.window?.tailChars ?? 0) };
    };
    const whole = (await run("seq 1 1000")).raw.length;
    const capped = await shown(1_000);
    expect(capped.notes).toBe(1);
    expect(capped.kept).toBeLessThanOrEqual(1_000);
    expect(capped.kept).toBeGreaterThan(990);
    exec.limits.max_result_chars = 0;
    expect(await shown(1_000)).toEqual(capped);
    expect(await shown()).toEqual({ notes: 0, kept: whole });
    exec.limits.max_result_chars = 500;
    expect((await shown(1_000)).kept).toBeLessThanOrEqual(500);
    expect((await shown(1_000)).kept).toBeGreaterThan(450);
    exec.limits.max_result_chars = 1_000;
    exec.limits.config = { bash: { max_result_chars: 2_000 } };
    expect((await shown()).kept).toBeGreaterThan(1_900);
    expect(await shown(1_000)).toEqual(capped);
  });

  test("a command that times out returns what it printed before it was stopped", async () => {
    const { run, exec } = await world();
    exec.limits.timeout_ms = 400;
    const stopped = async (command: string) => {
      const result = await run(`${command}; sleep 10`);
      expect(result.isError).toBe(true);
      return result.output;
    };
    expect(await stopped("echo one; echo two >&2")).toBe("Timed out after 0s.\nPartial output:\none\nstderr:\ntwo");
    expect(await stopped("echo one; echo")).toBe("Timed out after 0s.\nPartial output:\none\n");
    expect(await stopped("echo two >&2")).toBe("Timed out after 0s.\nPartial output:\nstderr:\ntwo");
    expect(await stopped("true")).toBe("Timed out after 0s.\nNo output before timeout.");
  });
});

describe("the shell a command runs in", () => {
  test("carries the command's turn, which is closed once it ends, and puts the shore launcher first on the PATH when there is a cache to keep it in", async () => {
    const { ctx, run, root } = await world();
    const warn = spyOn(shoreLog, "warn");
    try {
      const line = async (): Promise<string[]> => (await run("printf '%s\\n' \"${SHORE_TURN-none}\" \"${PATH%%:*}\"")).raw.split("\n").slice(-2);
      const [turn, first] = await line();
      expect(turn).toStartWith("http://127.0.0.1:");
      expect(first).not.toBe("bin");
      expect(selfDesk().openTurns).toBe(0);
      ctx.cacheDir = "";
      expect((await line())[1]).not.toBe("bin");
      ctx.cacheDir = join(root, "cache");
      expect((await line())[1]).toBe(join(root, "cache", "bin"));
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      closeSelfDesk();
    }
  });
});

test("a command run in another folder finds the workspace, and what it commits is the character's, by name and address", async () => {
  const { ctx, run } = await world();
  await mkdir(join(ctx.workspaceDir, "notes"), { recursive: true });
  expect((await run("echo \"$SHORE_WORKSPACE_DIR\"", "notes")).raw.split("\n").at(-1)).toBe(ctx.workspaceDir);
  const committed = await run("git init --quiet && echo beans > beds.md && git add beds.md && git commit --quiet -m beds && git log -1 --format='%an|%ae|%cn|%ce'", "notes");
  expect(committed.raw.split("\n").at(-1)).toBe("Juniper Vale|juniper-vale@shore.local|Juniper Vale|juniper-vale@shore.local");
});

describe("a command that changes a workspace file the prompt lists", () => {
  test("queues the prompt reload and says so, for a listed file under any name and for no other", async () => {
    const { ctx } = await world();
    ctx.workspace = new CharacterWorkspace(ctx.workspaceDir, undefined, ["notes/MAP.md"]);
    await mkdir(join(ctx.workspaceDir, "notes"), { recursive: true });
    await writeFile(join(ctx.workspaceDir, "notes", "MAP.md"), "old map\n");
    await writeFile(join(ctx.workspaceDir, "MEMORY.md"), "old memory\n");
    const queued: string[] = [];
    ctx.deferEdit = (path) => { queued.push(path); };

    expect(await dispatchTool("bash", { command: "sed -i s/old/new/ notes/MAP.md" }, ctx)).toMatchObject({ exit_code: 0, prompt_files_changed: ["notes/MAP.md"] });
    expect(await dispatchTool("bash", { command: "sed -i s/old/new/ MEMORY.md" }, ctx)).toMatchObject({ exit_code: 0, prompt_files_changed: [] });
    expect(await dispatchTool("bash", { command: "cd notes && printf 'newer map\\n' > ./MAP.md" }, ctx)).toMatchObject({ exit_code: 0, prompt_files_changed: ["notes/MAP.md"] });
    expect(await dispatchTool("bash", { command: "printf 'still newer\\n' > notes/MAP.md; exit 3" }, ctx)).toMatchObject({ exit_code: 3, prompt_files_changed: ["notes/MAP.md"] });
    expect(queued).toEqual(["notes/MAP.md", "notes/MAP.md", "notes/MAP.md"]);
  });
});

describe("reading the listed prompt files around a write", () => {
  function failingReads(dir: string, error: { message: string; code?: string }): CharacterWorkspace {
    const workspace = new CharacterWorkspace(dir, undefined, ["MAP.md"]);
    const call = workspace.call.bind(workspace);
    const failing = async (op: string, args: unknown, signal?: AbortSignal): Promise<unknown> =>
      op === "readFiles" ? [{ error }] : await call(op as never, args as never, signal);
    return Object.assign(workspace, { call: failing as CharacterWorkspace["call"] });
  }

  test("a read that fails for any reason but the file being missing or unreadable stops the write, with its code when it has one", async () => {
    const { ctx } = await world();
    let wrote = false;
    const write = async () => { wrote = true; return "done"; };
    const coded = await rejectionOf(withPromptChanges(failingReads(ctx.workspaceDir, { message: "disk on fire", code: "EIO" }), write));
    expect(coded).toBeInstanceOf(Error);
    expect([(coded as Error).message, (coded as NodeJS.ErrnoException).code]).toEqual(["disk on fire", "EIO"]);
    const bare = await rejectionOf(withPromptChanges(failingReads(ctx.workspaceDir, { message: "no reason given" }), write));
    expect([(bare as Error).message, Object.hasOwn(bare as object, "code")]).toEqual(["no reason given", false]);
    expect(wrote).toBe(false);
    expect(await withPromptChanges(failingReads(ctx.workspaceDir, { message: "gone", code: "ENOENT" }), write)).toBe("done");
  });
});
