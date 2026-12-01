import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";

import {
  BUNDLED_CLAUDE_CODE,
  ClaudeCodeLaunchFailed,
  claudeCodeExecutable,
  claudeCodeLaunchFailure,
  claudeCodeOptions,
  isCompiledDaemon,
} from "../src/llm/providers/claude_code.ts";
import { restoreTestEnv, setTestEnv, unsetTestEnv } from "./support/env.ts";

afterEach(() => {
  restoreTestEnv();
});

function failure(message: string, errorClass?: unknown): Error {
  return Object.assign(new Error(message), errorClass === undefined ? {} : { errorClass });
}

test("a compiled daemon is one whose code lives in Bun's own file system, on Unix or Windows", () => {
  expect(isCompiledDaemon("/$bunfs/root/shore-daemon")).toBe(true);
  expect(isCompiledDaemon("B:\\~BUN\\root\\shore-daemon.exe")).toBe(true);
  expect(isCompiledDaemon("/home/ada/shore/daemon/src/llm/providers/claude_code.ts")).toBe(false);
  expect(isCompiledDaemon("/srv/B:\\~BUN\\root")).toBe(false);
});

test("Claude Code runs from SHORE_CLAUDE_PATH when it is set, else from beside a compiled daemon, else from the SDK's own copy", () => {
  const daemon = "/opt/shore/bin/shore-daemon";
  expect(BUNDLED_CLAUDE_CODE).toBe(process.platform === "win32" ? "shore-claude.exe" : "shore-claude");
  expect(claudeCodeExecutable({}, daemon, true)).toBe(join("/opt/shore/bin", BUNDLED_CLAUDE_CODE));
  expect(claudeCodeExecutable({ SHORE_CLAUDE_PATH: "" }, daemon, true)).toBe(join("/opt/shore/bin", BUNDLED_CLAUDE_CODE));
  expect(claudeCodeExecutable({}, daemon, false)).toBeUndefined();
  expect(claudeCodeExecutable({ SHORE_CLAUDE_PATH: "/usr/local/bin/claude" }, daemon, true)).toBe("/usr/local/bin/claude");
  expect(claudeCodeExecutable({ SHORE_CLAUDE_PATH: "/usr/local/bin/claude" }, daemon, false)).toBe("/usr/local/bin/claude");
  expect(() => claudeCodeExecutable({ SHORE_CLAUDE_PATH: "bin/claude" }, daemon, false)).toThrow(
    new ClaudeCodeLaunchFailed("SHORE_CLAUDE_PATH must be an absolute path to a Claude Code executable, not \"bin/claude\""),
  );
});

test("the SDK is told where Claude Code is only when Shore has its own", () => {
  unsetTestEnv("SHORE_CLAUDE_PATH");
  expect(claudeCodeOptions()).toStrictEqual({});
  setTestEnv("SHORE_CLAUDE_PATH", "/usr/local/bin/claude");
  expect(claudeCodeOptions()).toStrictEqual({ pathToClaudeCodeExecutable: "/usr/local/bin/claude" });
});

test("a launch failure is an error of its own kind, named for it, carrying its cause", () => {
  const cause = new Error("spawn ENOENT");
  const failed = new ClaudeCodeLaunchFailed("Claude Code could not start", { cause });
  expect([failed instanceof Error, failed.name, failed.message, failed.kind, failed.cause]).toEqual([true, "ClaudeCodeLaunchFailed", "Claude Code could not start", "launch_failed", cause]);
});

test("an SDK error that says Claude Code couldn't start becomes a launch failure naming SHORE_CLAUDE_PATH, and others are left alone", () => {
  const missing = failure("Claude Code executable not found at /x. Is options.pathToClaudeCodeExecutable set?", "executable_not_found");
  const fromSource = claudeCodeLaunchFailure(missing, false);
  expect(fromSource).toBeInstanceOf(ClaudeCodeLaunchFailed);
  expect([fromSource?.message, fromSource?.cause]).toEqual(["Claude Code could not start: Claude Code executable not found at /x. Is SHORE_CLAUDE_PATH set?", missing]);
  expect(claudeCodeLaunchFailure(failure("spawn EACCES", "executable_launch_failed"), true)?.message)
    .toBe(`Claude Code could not start: spawn EACCES shore-daemon runs the ${BUNDLED_CLAUDE_CODE} beside it, which bun run build puts in dist/.`);
  expect(claudeCodeLaunchFailure(failure("Native CLI binary for linux-arm64 not found"), false)?.message)
    .toBe("Claude Code could not start: Native CLI binary for linux-arm64 not found");

  const already = new ClaudeCodeLaunchFailed("already");
  expect(claudeCodeLaunchFailure(already, true)).toBe(already);
  expect(claudeCodeLaunchFailure(failure("the model refused", "rate_limited"), false)).toBeUndefined();
  expect(claudeCodeLaunchFailure(failure("the model refused", 7), false)).toBeUndefined();
  expect(claudeCodeLaunchFailure(failure("the model refused"), false)).toBeUndefined();
  expect(claudeCodeLaunchFailure("Native CLI binary for linux", false)).toBeUndefined();
  expect(claudeCodeLaunchFailure({ message: "Native CLI binary for linux", errorClass: "executable_not_found" }, false)).toBeUndefined();
});
