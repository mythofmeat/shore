import { describe, expect, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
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
      `${head.slice(0, -1)}\n\n[tool_result truncated: this result was too long, so its middle is left out here: ` +
      `${n(missing.length)} of its ${n(raw.length)} characters, ${n(firstBack - lastShown - 1)} lines. Nothing else is missing: ` +
      `the first ${n(head.length)} characters are above this note and the last ${n(tail.length)} are below it. ` +
      `To see the rest, narrow the call to a more specific path, pattern or range, or write the output to a file and read it in parts.]\n\n${tail}`,
    );
    expect(result.window).toEqual({ output: result.output, truncated: true, originalChars: raw.length, headChars: head.length, tailChars: tail.length });
  });

  test("a result with no line break near the cut is cut inside a line and says so, and one that fits is left alone", () => {
    const note = (size: string, shown: string, part = "middle") =>
      `[tool_result truncated: this result was too long, so its ${part} is left out here: ${size}. Nothing else is missing: ${shown}. ` +
      `To see the rest, narrow the call to a more specific path, pattern or range, or write the output to a file and read it in parts.]`;
    const both = (head: number, tail: number) => `the first ${String(head)} characters are above this note and the last ${String(tail)} are below it`;
    const inside = (gone: number, all: number) => `${String(gone)} of its ${String(all)} characters; the cut falls inside a line`;
    const cut = (text: string, max = 10) => windowToolResult(new Texts(), text, max).output;

    expect(cut("x".repeat(100))).toBe(`xxxxxx\n\n${note(inside(90, 100), both(6, 4))}\n\nxxxx`);
    expect(cut(`abc\n${"x".repeat(96)}`)).toBe(`abc\n\n${note(inside(92, 100), both(4, 4))}\n\nxxxx`);
    expect(cut(`ab\n${"x".repeat(97)}`)).toBe(`ab\nxxx\n\n${note(inside(90, 100), both(6, 4))}\n\nxxxx`);
    expect(cut(`${"x".repeat(96)}\nabc`)).toBe(`xxxxxx\n\n${note(inside(90, 100), both(6, 4))}\n\nabc`.replace("last 4", "last 3").replace("90 of", "91 of"));
    expect(cut(`${"x".repeat(95)}\nabcd`)).toBe(`xxxxxx\n\n${note(inside(90, 100), both(6, 4))}\n\nabcd`);
    expect(cut(`${"x".repeat(97)}\nab`)).toBe(`xxxxxx\n\n${note(inside(90, 100), both(6, 4))}\n\nx\nab`);
    expect(cut("aaaaa\nbbbbb\nccccc\nddd")).toBe(`aaaaa\n\n${note("12 of its 21 characters, 2 lines", both(6, 3))}\n\nddd`);
    expect(cut("aaaaa\nbbbbb\ncc\ndd", 14)).toBe(`aaaaa\n\n${note("6 of its 17 characters, 1 line", both(6, 5))}\n\ncc\ndd`);
    expect(cut("ab\ncd\nef", 1)).toBe(`a\n\n${note("7 of its 8 characters; the cut falls inside a line", "only the first 1 characters are shown", "end")}`);
    expect(cut("a\nbbbbbbb", 2)).toBe(`a\n\n${note("7 of its 9 characters, 0 lines", "only the first 2 characters are shown", "end")}`);
    expect(cut(`abcd\n${"x".repeat(95)}`)).toBe(`abcd\n\n${note(inside(91, 100), both(5, 4))}\n\nxxxx`);
    expect(cut(`${"x".repeat(92)}\n${"y".repeat(7)}`, 30)).toBe(`${"x".repeat(18)}\n\n${note(inside(75, 100), both(18, 7))}\n\nyyyyyyy`);
    expect(cut(`${"x".repeat(93)}\n${"y".repeat(6)}`, 30)).toBe(`${"x".repeat(18)}\n\n${note(inside(70, 100), both(18, 12))}\n\nxxxxx\nyyyyyy`);
    expect(cut("a\nbbbbbbbb", 3)).toBe(`a\n\n${note(inside(7, 10), both(2, 1))}\n\nb`);
    expect(cut("😀".repeat(20))).toBe(`${"😀".repeat(6)}\n\n${note(inside(10, 20), both(6, 4))}\n\n${"😀".repeat(4)}`);

    expect(windowToolResult(new Texts(), "0123456789", 10)).toEqual({ output: "0123456789", truncated: false, originalChars: 10, headChars: 10, tailChars: 0 });
    expect(windowToolResult(new Texts(), "x".repeat(100), 0).output).toBe("x".repeat(100));
    expect(windowToolResult(new Texts(), "x".repeat(100), 10)).toMatchObject({ truncated: true, originalChars: 100, headChars: 6, tailChars: 4 });
  });

  test("measured in bytes, a result of many-byte characters is cut sooner, never inside a character, and its note still counts characters", () => {
    const note = (size: string, shown: string) =>
      `[tool_result truncated: this result was too long, so its middle is left out here: ${size}; the cut falls inside a line. Nothing else is missing: ${shown}. ` +
      `To see the rest, narrow the call to a more specific path, pattern or range, or write the output to a file and read it in parts.]`;
    const both = (head: number, tail: number) => `the first ${String(head)} characters are above this note and the last ${String(tail)} are below it`;
    const window = (text: string, max: number) => windowToolResult(new Texts(), text, max, "bytes");

    expect(window("é".repeat(5), 10)).toEqual({ output: "é".repeat(5), truncated: false, originalChars: 5, headChars: 5, tailChars: 0 });
    expect(windowToolResult(new Texts(), `${"é".repeat(5)}x`, 10).truncated).toBe(false);
    expect(window(`${"é".repeat(5)}x`, 10)).toEqual({ output: `ééé\n\n${note("1 of its 6 characters", both(3, 2))}\n\néx`, truncated: true, originalChars: 6, headChars: 3, tailChars: 2 });
    expect(window("😀".repeat(20), 40).output).toBe(`${"😀".repeat(6)}\n\n${note("10 of its 20 characters", both(6, 4))}\n\n${"😀".repeat(4)}`);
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
      const notes = result.output.match(/\[tool_result truncated/g) ?? [];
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
    expect(await stopped("echo one; echo two >&2")).toBe("timed out after 0s and was cancelled\nOutput before it was stopped:\none\nstderr:\ntwo");
    expect(await stopped("echo one; echo")).toBe("timed out after 0s and was cancelled\nOutput before it was stopped:\none\n");
    expect(await stopped("echo two >&2")).toBe("timed out after 0s and was cancelled\nOutput before it was stopped:\nstderr:\ntwo");
    expect(await stopped("true")).toBe("timed out after 0s and was cancelled\nIt printed nothing before it was stopped.");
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
    const coded = await rejectionOf(withPromptChanges(new Texts(), failingReads(ctx.workspaceDir, { message: "disk on fire", code: "EIO" }), write));
    expect(coded).toBeInstanceOf(Error);
    expect([(coded as Error).message, (coded as NodeJS.ErrnoException).code]).toEqual(["disk on fire", "EIO"]);
    const bare = await rejectionOf(withPromptChanges(new Texts(), failingReads(ctx.workspaceDir, { message: "no reason given" }), write));
    expect([(bare as Error).message, Object.hasOwn(bare as object, "code")]).toEqual(["no reason given", false]);
    expect(wrote).toBe(false);
    expect(await withPromptChanges(new Texts(), failingReads(ctx.workspaceDir, { message: "gone", code: "ENOENT" }), write)).toBe("done");
  });
});
