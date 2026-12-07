import { expect, test } from "bun:test";

import type { PermissionRequest, SessionUpdate } from "../src/llm/acp/types.ts";
import { AGY_CALL_ABANDONED, AgyCall, agyRunsItself, agyToolsFor, harnessRun, shoreCall } from "../src/llm/providers/agy_tools.ts";
import type { ToolDefinition } from "../src/llm/types.ts";

function tool(name: string): ToolDefinition {
  return { name, description: name, input_schema: { type: "object" } };
}

function call(name: string | undefined, rawInput?: unknown): SessionUpdate {
  return { sessionUpdate: "tool_call", toolCallId: "call_1", ...(name === undefined ? {} : { name }), ...(rawInput === undefined ? {} : { rawInput }) };
}

function ended(status: string, rawOutput?: unknown): SessionUpdate {
  return { sessionUpdate: "tool_call_update", toolCallId: "call_1", status, ...(rawOutput === undefined ? {} : { rawOutput }) };
}

const ASK: PermissionRequest = {
  sessionId: "s",
  toolCall: call("run_command"),
  options: [{ optionId: "deny", name: "Deny", kind: "reject_once" }, { optionId: "allow", name: "Allow", kind: "allow_once" }],
};

test("agy is given its shell for Shore's bash and its reader for Shore's read, in the order Shore lists them, and nothing for any other tool", () => {
  expect(agyToolsFor([tool("send_message"), tool("read"), tool("constructor"), tool("bash")])).toEqual(["read_file", "run_command"]);
  expect(agyToolsFor([tool("bash")])).toEqual(["run_command"]);
  expect(agyToolsFor([tool("edit"), tool("toString")])).toEqual([]);
  expect(agyToolsFor(undefined)).toEqual([]);
  expect(["bash", "read", "edit", "send_message", "run_command", "constructor", ""].map(agyRunsItself)).toEqual([true, true, false, false, false, false, false]);
});

test("a shell call is written down as Shore's bash and a read as Shore's read with its line bounds, and any other call under agy's own name", () => {
  expect(shoreCall(call("run_command", { CommandLine: "ls -la", WaitMsBeforeAsync: 5000, toolSummary: "List" }))).toEqual({ name: "bash", input: { command: "ls -la" } });
  expect(shoreCall(call("run_command"))).toEqual({ name: "bash", input: { command: "" } });
  expect(shoreCall(call("run_command", { CommandLine: ["ls"] }))).toEqual({ name: "bash", input: { command: "" } });
  expect(shoreCall(call("read_file", { Path: "/w/note.txt" }))).toEqual({ name: "read", input: { file_path: "/w/note.txt" } });
  expect(shoreCall(call("read_file", { Path: "/w/note.txt", StartLine: 5, EndLine: 9 }))).toEqual({ name: "read", input: { file_path: "/w/note.txt", offset: 5, limit: 5 } });
  expect(shoreCall(call("read_file", { Path: "/w/note.txt", EndLine: 9 }))).toEqual({ name: "read", input: { file_path: "/w/note.txt", limit: 9 } });
  expect(shoreCall(call("read_file", { Path: "/w/note.txt", StartLine: 7 }))).toEqual({ name: "read", input: { file_path: "/w/note.txt", offset: 7 } });
  expect(shoreCall(call("read_file", { StartLine: "5", EndLine: "9" }))).toEqual({ name: "read", input: { file_path: "" } });
  expect(shoreCall(call("manage_task", { Action: "list" }))).toEqual({ name: "manage_task", input: { Action: "list" } });
  expect(shoreCall(call(undefined))).toEqual({ name: "tool", input: {} });
});

test("what a call came to is agy's own text with plain line ends, and it failed when agy says so or the command's exit code is not zero", () => {
  expect(harnessRun(ended("completed", { output: "Command exited with code 0.\r\n\r\nCommand output:\r\nout\r\n", exit_code: 0 }))).toEqual({
    output: "Command exited with code 0.\n\nCommand output:\nout\n", failed: false,
  });
  expect(harnessRun(ended("completed", { output: "Command exited with code 3.", exit_code: 3 }))).toEqual({ output: "Command exited with code 3.", failed: true });
  expect(harnessRun(ended("completed", { output: "Command exited with code 1.", exit_code: 1 }))).toEqual({ output: "Command exited with code 1.", failed: true });
  expect(harnessRun(ended("completed", "Showing lines 1-1 of 1\n1: heron"))).toEqual({ output: "Showing lines 1-1 of 1\n1: heron", failed: false });
  expect(harnessRun(ended("failed", "note.txt must be an absolute path"))).toEqual({ output: "note.txt must be an absolute path", failed: true });
  expect(harnessRun(ended("failed", { output: "killed", exit_code: 0 }))).toEqual({ output: "killed", failed: true });
  expect(harnessRun(ended("completed", { exit_code: "0", lines: 2 }))).toEqual({ output: '{"exit_code":"0","lines":2}', failed: false });
  expect(harnessRun(ended("completed", { output: 7 }))).toEqual({ output: '{"output":7}', failed: false });
  expect(harnessRun(ended("completed"))).toEqual({ output: "null", failed: false });
});

test("a call agy asks about is allowed once Shore runs it, whichever comes first, with agy's own allowing option", async () => {
  const early = new AgyCall();
  const asked = early.asked(ASK);
  let answered = false;
  void asked.then(() => {
    answered = true;
  });
  await Bun.sleep(5);
  expect(answered).toBe(false);
  const running = early.run();
  expect(await asked).toEqual({ outcome: "selected", optionId: "allow" });
  early.finished({ output: "done", failed: false });
  expect(await running).toEqual({ output: "done", failed: false });

  const late = new AgyCall();
  void late.run();
  expect(await late.asked(ASK)).toEqual({ outcome: "selected", optionId: "allow" });
  expect(await late.asked({ ...ASK, options: [{ optionId: "deny", name: "Deny", kind: "reject_once" }] })).toEqual({ outcome: "cancelled" });
});

test("a call that is given up is answered as cancelled and comes to a failure that says agy stopped, unless it had finished or been allowed already", async () => {
  const waiting = new AgyCall();
  const asked = waiting.asked(ASK);
  waiting.abandon();
  expect(await asked).toEqual({ outcome: "cancelled" });
  expect(await waiting.asked(ASK)).toEqual({ outcome: "cancelled" });
  expect(await waiting.run()).toEqual({ output: AGY_CALL_ABANDONED, failed: true });
  expect(AGY_CALL_ABANDONED).toBe("agy stopped before this call finished, so Shore has no result for it.");

  const finished = new AgyCall();
  finished.finished({ output: "read", failed: false });
  finished.abandon();
  expect(await finished.run()).toEqual({ output: "read", failed: false });

  const allowed = new AgyCall();
  const running = allowed.run();
  allowed.abandon();
  expect(await allowed.asked(ASK)).toEqual({ outcome: "selected", optionId: "allow" });
  expect(await running).toEqual({ output: AGY_CALL_ABANDONED, failed: true });
});
