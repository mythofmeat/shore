import { expect, test } from "bun:test";
import { relative } from "node:path";

import type { PermissionOutcome, PermissionRequest } from "../src/llm/acp/types.ts";
import {
  AGY_CALL_ABANDONED, AGY_CALL_REFUSED, AGY_COMMAND_TOOL, AGY_READ_TOOL, AGY_READS_ONLY_ITS_OWN, AGY_TOOLS, AGY_TURN_MEDIA_BYTES, AgyCall, agyAsk, agyMediaRefusal, agyOutcome, agyOutcomeOf, agyReadsItsOwn, agyResult, agyToolNote,
} from "../src/llm/providers/agy_tools.ts";

const ASK: PermissionRequest = {
  sessionId: "s",
  toolCall: { sessionUpdate: "tool_call", toolCallId: "call_1", name: "call_mcp_tool" },
  options: [
    { optionId: "always", name: "Always", kind: "allow_always" }, { optionId: "deny", name: "Deny", kind: "reject_once" },
    { optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "never", name: "Never", kind: "reject_always" },
  ],
};
const ALLOWED: PermissionOutcome = { outcome: "selected", optionId: "allow" };
const REFUSED: PermissionOutcome = { outcome: "selected", optionId: "deny" };
const CANCELLED: PermissionOutcome = { outcome: "cancelled" };

async function soon<T>(value: Promise<T>): Promise<T | "waiting"> {
  return await Promise.race([value, Bun.sleep(15).then(() => "waiting" as const)]);
}

test("agy's question about a call is answered only once Shore decides: allowed for this one time, refused for this one time, or cancelled when the call is given up", async () => {
  const allowed = new AgyCall();
  const asked = allowed.asked(ASK);
  expect(await soon(asked)).toBe("waiting");
  allowed.allow();
  expect(await asked).toEqual(ALLOWED);

  const refused = new AgyCall();
  const turned = refused.asked(ASK);
  refused.refuse();
  expect(await turned).toEqual(REFUSED);

  const dropped = new AgyCall();
  const left = dropped.asked(ASK);
  dropped.abandon();
  expect(await left).toEqual(CANCELLED);
});

test("a decision made before agy asks is the answer as soon as it does, and the first decision stands whatever comes after", async () => {
  const allowed = new AgyCall();
  allowed.allow();
  allowed.refuse();
  allowed.abandon();
  expect(await allowed.asked(ASK)).toEqual(ALLOWED);
  expect(await allowed.asked(ASK)).toEqual(ALLOWED);

  const refused = new AgyCall();
  refused.refuse();
  refused.allow();
  expect(await refused.asked(ASK)).toEqual(REFUSED);

  const dropped = new AgyCall();
  dropped.abandon();
  dropped.allow();
  expect(await dropped.asked(ASK)).toEqual(CANCELLED);

  const late = new AgyCall();
  const asked = late.asked(ASK);
  late.refuse();
  late.allow();
  expect(await asked).toEqual(REFUSED);
});

test("when agy offers no way to give Shore's answer for this one time, the question is answered as cancelled", async () => {
  const always: PermissionRequest = { ...ASK, options: [{ optionId: "always", name: "Always", kind: "allow_always" }, { optionId: "never", name: "Never", kind: "reject_always" }] };
  const allowed = new AgyCall();
  allowed.allow();
  expect(await allowed.asked(always)).toEqual(CANCELLED);
  const refused = new AgyCall();
  refused.refuse();
  expect(await refused.asked({ ...ASK, options: [] })).toEqual(CANCELLED);
});

test("a call is over once agy says it finished or Shore gives it up, and not when it is only allowed or refused", async () => {
  const finished = new AgyCall();
  finished.allow();
  expect([finished.over, await soon(finished.done)]).toEqual([false, "waiting"]);
  finished.finished();
  expect(finished.over).toBe(true);
  expect(await soon(finished.done)).toBeUndefined();
  finished.finished();
  expect(finished.over).toBe(true);

  const refused = new AgyCall();
  refused.refuse();
  expect([refused.over, await soon(refused.done)]).toEqual([false, "waiting"]);

  const dropped = new AgyCall();
  expect(dropped.over).toBe(false);
  dropped.abandon();
  expect(dropped.over).toBe(true);
  expect(await soon(dropped.done)).toBeUndefined();
});

test("agy's read_file is its own only for an absolute path inside the conversation's own folder, however the path is written", () => {
  const brain = "/data/.agy/home/.gemini/antigravity-cli/brain/b1";
  const read = (path: unknown, name = "read_file") => ({ sessionUpdate: "tool_call", toolCallId: "c1", name, rawInput: { Path: path } });
  expect(agyReadsItsOwn(read(`${brain}/.system_generated/steps/2/media_1.jpg`), brain)).toBe(true);
  expect(agyReadsItsOwn(read(`${brain}/../b2/.system_generated/steps/2/media_1.jpg`), brain)).toBe(false);
  expect(agyReadsItsOwn(read("/data/.agy/home/.gemini/antigravity-cli/brain/b10/media_0.jpg"), brain)).toBe(false);
  expect(agyReadsItsOwn(read(brain), brain)).toBe(false);
  expect(agyReadsItsOwn(read(relative(process.cwd(), `${brain}/.system_generated/steps/2/media_1.jpg`)), brain)).toBe(false);
  expect(agyReadsItsOwn(read(`${brain}/media_1.jpg`, "write_file"), brain)).toBe(false);
  expect(agyReadsItsOwn(read(`${brain}/media_1.jpg`), undefined)).toBe(false);
  expect(agyReadsItsOwn(read(7), brain)).toBe(false);
  expect(agyReadsItsOwn({ sessionUpdate: "tool_call", toolCallId: "c1", name: "read_file" }, brain)).toBe(false);
});

const BRAIN = "/data/.agy/home/.gemini/antigravity-cli/brain/b1";
const OWN = ["run_command", "read_file"];

function call(name: string, rawInput?: unknown): { sessionUpdate: string; toolCallId: string; name: string; rawInput?: unknown } {
  return { sessionUpdate: "tool_call", toolCallId: "c1", name, ...(rawInput === undefined ? {} : { rawInput }) };
}

test("agy's own tools for a character's shell and file reader are run_command and read_file", () => {
  expect([...AGY_TOOLS]).toEqual([["bash", "run_command"], ["read", "read_file"]]);
  expect([AGY_COMMAND_TOOL, AGY_READ_TOOL]).toEqual(["run_command", "read_file"]);
});

test("Shore's note on agy's own tools explains the hook line on each command's result, names the time limit in whole seconds when there is one, says read_file wants an absolute path and how much media a turn may open; a character with neither tool gets no note", () => {
  const hook = "Each result of `run_command` starts by saying that a pre-tool hook changed the arguments of the call. That is Shore giving the command your shell's environment: the command that ran is the one you wrote.";
  const read = "Give `read_file` an absolute path: it refuses a relative one. A picture, sound file, video or PDF that `read_file` shows you is sent along again with every later step of the turn and slows each one down, so a turn may open at most 10 MB of them: cut a long recording down to the part you need, or re-encode it smaller, before you open it. Your next turn starts without them, so open one again if you still need it.";
  expect(agyToolNote(OWN, undefined)).toBe(`${hook}\n\n${read}`);
  expect(agyToolNote(["run_command"], 20_000)).toBe(`${hook} Shore stops a command that is still running after 20 seconds, and it then exits with code 124.`);
  expect(agyToolNote(["run_command"], 1_001)).toContain("after 2 seconds");
  expect(agyToolNote(["read_file"], 20_000)).toBe(read);
  expect(agyToolNote([], 20_000)).toBeUndefined();
});

test("a turn on agy may open 10 MB of media, and a read past that is refused with the file's size, what the turn has opened already, and what to do instead", () => {
  expect(AGY_TURN_MEDIA_BYTES).toBe(10_000_000);
  const tail = ": a turn may open at most 10 MB of pictures, sound, video and PDFs, since each one is sent again with every later step of the turn. Cut it down to the part you need, or re-encode it smaller, and open that instead.";
  expect(agyMediaRefusal(12_345_678, 0)).toBe(`Shore did not open this 12.3 MB file${tail}`);
  expect(agyMediaRefusal(1_400_000, 9_960_000)).toBe(`Shore did not open this 1.4 MB file on top of the 10 MB this turn has opened already${tail}`);
  expect(agyMediaRefusal(1_250_000, 8_000_001)).toBe(`Shore did not open this 1.3 MB file on top of the 8 MB this turn has opened already${tail}`);
});

test("a call for one of Shore's tools through agy's MCP tool is Shore's to run, and one for the list of tools is free", () => {
  const mcp = (tool: string, args?: unknown) => call("call_mcp_tool", { ServerName: "shore", ToolName: tool, ...(args === undefined ? {} : { Arguments: args }) });
  expect(agyAsk(mcp("mcp__garden__water", { plant: "fern" }), OWN, BRAIN)).toEqual({ kind: "shore", name: "mcp__garden__water", input: { plant: "fern" } });
  expect(agyAsk(mcp("mcp__garden__water"), [], undefined)).toEqual({ kind: "shore", name: "mcp__garden__water", input: {} });
  expect(agyAsk(mcp("list_tools"), OWN, BRAIN)).toEqual({ kind: "free" });
});

test("a command agy is asked to run is the character's bash call, with the folder it names when it names one", () => {
  expect(agyAsk(call("run_command", { CommandLine: "ls -la", Cwd: "/w/notes", WaitMsBeforeAsync: 500, toolSummary: "List" }), OWN, BRAIN)).toEqual({ kind: "own", name: "bash", input: { command: "ls -la", workdir: "/w/notes" } });
  expect(agyAsk(call("run_command", { CommandLine: "ls", Cwd: "" }), OWN, BRAIN)).toEqual({ kind: "own", name: "bash", input: { command: "ls" } });
  expect(agyAsk(call("run_command", { CommandLine: 7, Cwd: 7 }), OWN, BRAIN)).toEqual({ kind: "own", name: "bash", input: { command: "" } });
  expect(agyAsk(call("run_command"), OWN, BRAIN)).toEqual({ kind: "own", name: "bash", input: { command: "" } });
});

test("a file agy is asked to read is the character's read call, with the lines it asks for as an offset and a count", () => {
  expect(agyAsk(call("read_file", { Path: "/w/note.txt" }), OWN, BRAIN)).toEqual({ kind: "own", name: "read", input: { file_path: "/w/note.txt" } });
  expect(agyAsk(call("read_file", { Path: "/w/note.txt", StartLine: 5, EndLine: 9 }), OWN, BRAIN)).toEqual({ kind: "own", name: "read", input: { file_path: "/w/note.txt", offset: 5, limit: 5 } });
  expect(agyAsk(call("read_file", { Path: "/w/note.txt", StartLine: 5 }), OWN, BRAIN)).toEqual({ kind: "own", name: "read", input: { file_path: "/w/note.txt", offset: 5 } });
  expect(agyAsk(call("read_file", { Path: "/w/note.txt", EndLine: 9 }), OWN, BRAIN)).toEqual({ kind: "own", name: "read", input: { file_path: "/w/note.txt", limit: 9 } });
  expect(agyAsk(call("read_file", { Path: "", StartLine: "5", EndLine: "9" }), OWN, BRAIN)).toEqual({ kind: "own", name: "read", input: { file_path: "" } });
  expect(agyAsk(call("read_file"), OWN, BRAIN)).toEqual({ kind: "own", name: "read", input: { file_path: "" } });
});

test("a read in the conversation's own folder is free whether or not read_file is the character's, and any other call agy makes is refused: a read with the reason that it opens only what a result names, the rest plainly", () => {
  expect(agyAsk(call("read_file", { Path: `${BRAIN}/media_1.jpg` }), OWN, BRAIN)).toEqual({ kind: "free" });
  expect(agyAsk(call("read_file", { Path: `${BRAIN}/media_1.jpg` }), [], BRAIN)).toEqual({ kind: "free" });
  expect(agyAsk(call("read_file", { Path: "/w/note.txt" }), ["run_command"], BRAIN)).toEqual({ kind: "refused", reason: AGY_READS_ONLY_ITS_OWN });
  expect(agyAsk(call("run_command", { CommandLine: "ls" }), ["read_file"], BRAIN)).toEqual({ kind: "refused", reason: AGY_CALL_REFUSED });
  expect(agyAsk(call("search_web", { query: "herons" }), OWN, BRAIN)).toEqual({ kind: "refused", reason: AGY_CALL_REFUSED });
  expect(agyAsk({ sessionUpdate: "tool_call", toolCallId: "c1" }, OWN, BRAIN)).toEqual({ kind: "refused", reason: AGY_CALL_REFUSED });
  expect(agyAsk(call("call_mcp_tool", { ServerName: "other", ToolName: "water" }), OWN, BRAIN)).toEqual({ kind: "refused", reason: AGY_CALL_REFUSED });
  expect(AGY_READS_ONLY_ITS_OWN).toBe("Here `read_file` opens only the files a tool result names for it.");
});

test("what a command came to is read out of agy's report: its output alone when it exited with 0, the exit code first and a failed call when it did not, without agy's time stamps or carriage returns", () => {
  const stamped = "Created At: 2026-12-08T02:06:19Z\nCompleted At: 2026-12-08T02:06:19Z\n";
  expect(agyOutcome("run_command", `${stamped}Command exited with code 0.\n\nCommand output:\nnote.txt\r\nsoul.md\r\n`, "")).toEqual({ output: "note.txt\nsoul.md", isError: false });
  expect(agyOutcome("run_command", "Command exited with code 0.\n\nCommand output:\nslept\r\n", undefined)).toEqual({ output: "slept", isError: false });
  expect(agyOutcome("run_command", `${stamped}Command exited with code 2.\n\nCommand output:\nls: cannot access 'x'\r\n`, "")).toEqual({ output: "Command exited with code 2.\nls: cannot access 'x'", isError: true });
  expect(agyOutcome("run_command", `${stamped}Command exited with code 124.\n\nNo output from the command.`, "")).toEqual({ output: "Command exited with code 124.", isError: true });
  expect(agyOutcome("run_command", "Command exited with code 0.\n\nNo output from the command.", "")).toEqual({ output: "", isError: false });
  expect(agyOutcome("run_command", "Command exited with code 3.\n\nNo output from the command.\r\n\n", "")).toEqual({ output: "Command exited with code 3.", isError: true });
  expect(agyOutcome("run_command", "Command exited with code 0.\n\nCommand output:\n\n", "")).toEqual({ output: "", isError: false });
  expect(agyOutcome("run_command", "Command exited with code 0.\n\nCommand output:\n\n  indented\n", "")).toEqual({ output: "\n  indented", isError: false });
  expect(agyOutcome("run_command", "Command exited with code -1.\n\nCommand output:\nkilled\n", "")).toEqual({ output: "Command exited with code -1.\nkilled", isError: true });
  expect(agyOutcome("run_command", "Command exited with code 0.\n\nCommand output:\nNo output from the command. But more\n", "")).toEqual({ output: "No output from the command. But more", isError: false });
  expect(agyOutcome("run_command", "Command exited with code 0.\n\nNo output from the command. But more", "")).toEqual({ output: "Command exited with code 0.\n\nNo output from the command. But more", isError: false });
});

test("a report that is not a command's exit is kept as agy wrote it, and what agy calls an error is a failed call with the error as its text", () => {
  expect(agyOutcome("run_command", "Command was terminated by signal or canceled.\n\nNo output from the command.\n\n", "")).toEqual({ output: "Command was terminated by signal or canceled.\n\nNo output from the command.", isError: false });
  expect(agyOutcome("run_command", "said: Command exited with code 0.\n\nCommand output:\nx", "")).toEqual({ output: "said: Command exited with code 0.\n\nCommand output:\nx", isError: false });
  expect(agyOutcome("run_command", undefined, undefined)).toEqual({ output: "", isError: false });
  const cut = "The tool's output was truncated due to being too long. You can find the full output in a file at file:///brain/steps/2/output.txt.\n\nHere is a preview with the middle of the output truncated:\n";
  const preview = "1\n2\n<truncated 679092 of 688940 bytes from the middle of the output>\n99999\n100000";
  expect(agyOutcome("run_command", `Created At: 2026-12-08T02:06:19Z\nCompleted At: 2026-12-08T02:06:20Z\n${cut}Command exited with code 0.\n\nCommand output:\n${preview}\r\n`, "")).toEqual({ output: `${cut}${preview}`, isError: false });
  expect(agyOutcome("run_command", `${cut}Command exited with code 1.\n\nCommand output:\n${preview}\n`, "")).toEqual({ output: `Command exited with code 1.\n${cut}${preview}`, isError: true });
  expect(agyOutcome("run_command", "Command exited with code 0.\n\nCommand output:\nCommand exited with code 7.\n\nCommand output:\ninner\n", "")).toEqual({ output: "Command exited with code 7.\n\nCommand output:\ninner", isError: false });
  expect(agyOutcome("run_command", "Command exited with code 0.\n\nCommand output:\nfine\n", "it broke")).toEqual({ output: "it broke", isError: true });
  expect(agyOutcome("read_file", "half", "path is not absolute")).toEqual({ output: "path is not absolute", isError: true });
});

test("what a read came to is its text without agy's time stamps, and a file agy showed the model instead of printing says what kind of file it showed", () => {
  const stamped = "Created At: 2026-12-08T02:06:19Z\nCompleted At: 2026-12-08T02:06:19Z\n";
  expect(agyOutcome("read_file", `${stamped}1: heron 17\r\n2: egret 4\n\n`, "")).toEqual({ output: "1: heron 17\n2: egret 4", isError: false });
  expect(agyOutcome("read_file", `${stamped}Showing binary file of type image/png`, "")).toEqual({ output: "Showing binary file of type image/png", isError: false, shown: "image/png" });
  expect(agyOutcome("read_file", "Showing binary file of type audio/mpeg\n", "")).toEqual({ output: "Showing binary file of type audio/mpeg", isError: false, shown: "audio/mpeg" });
  expect(agyOutcome("read_file", "It says: Showing binary file of type image/png", "")).toEqual({ output: "It says: Showing binary file of type image/png", isError: false });
  expect(agyOutcome("read_file", "Showing binary file of type image/png\nand more", "")).toEqual({ output: "Showing binary file of type image/png\nand more", isError: false });
  expect(agyOutcome("read_file", "Command exited with code 3.\n\nCommand output:\nx", "")).toEqual({ output: "Command exited with code 3.\n\nCommand output:\nx", isError: false });
  expect(agyOutcome("run_command", "Showing binary file of type image/png", "")).toEqual({ output: "Showing binary file of type image/png", isError: false });
  expect(agyOutcome("read_file", "Created At: is how this file starts", "")).toEqual({ output: "Created At: is how this file starts", isError: false });
});

test("when agy ends a call without asking Shore's hook again, what the call came to is read from agy's own last word on it, and a call agy says failed is a failed call", () => {
  const done = (over: Record<string, unknown>) => ({ sessionUpdate: "tool_call_update", toolCallId: "c1", name: "run_command", status: "completed", ...over });
  expect(agyOutcomeOf(done({ rawOutput: { output: "Command exited with code 0.\n\nCommand output:\nslept\r\n", exit_code: 0 } }))).toEqual({ output: "slept", isError: false });
  expect(agyOutcomeOf(done({ rawOutput: "Command exited with code 1.\n\nCommand output:\nno\n" }))).toEqual({ output: "Command exited with code 1.\nno", isError: true });
  const hooked = "A pre-tool hook changed the arguments of this tool call before it ran. Changed: CommandLine, Cwd.\n\n";
  expect(agyOutcomeOf(done({ rawOutput: { output: `${hooked}Created At: 2026-12-08T02:06:19Z\nCommand exited with code 124.\n\nNo output from the command.` } }))).toEqual({ output: "Command exited with code 124.", isError: true });
  expect(agyOutcomeOf(done({ rawOutput: `said: ${hooked}Command exited with code 0.\n\nCommand output:\nx` }))).toEqual({ output: `said: ${hooked}x`, isError: false });
  expect(agyOutcomeOf(done({ status: "failed", rawOutput: "tool call denied by pre-tool hook: no" }))).toEqual({ output: "tool call denied by pre-tool hook: no", isError: true });
  expect(agyOutcomeOf(done({ status: "failed", rawOutput: { output: "Command exited with code 0.\n\nCommand output:\nhalf\n" } }))).toEqual({ output: "half", isError: true });
  expect(agyOutcomeOf(done({ name: "read_file", rawOutput: "Showing binary file of type image/png" }))).toEqual({ output: "Showing binary file of type image/png", isError: false, shown: "image/png" });
  expect(agyOutcomeOf(done({ rawOutput: { output: 7 } }))).toEqual({ output: "", isError: false });
  expect(agyOutcomeOf(done({ rawOutput: null }))).toEqual({ output: "", isError: false });
  expect(agyOutcomeOf({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed", rawOutput: "Command exited with code 0.\n\nCommand output:\nx" })).toEqual({ output: "Command exited with code 0.\n\nCommand output:\nx", isError: false });
});

test("the result Shore records for one of agy's own calls is its text, with Shore's note after it when there is one, marked failed only when it failed", () => {
  expect(agyResult("c1", { output: "note.txt", isError: false })).toStrictEqual({ type: "tool_result", tool_use_id: "c1", content: "note.txt" });
  expect(agyResult("c1", { output: "note.txt", isError: false }, "Prompt reload queued: soul.md.")).toStrictEqual({ type: "tool_result", tool_use_id: "c1", content: "note.txt\nPrompt reload queued: soul.md." });
  expect(agyResult("c1", { output: "", isError: false }, "Prompt reload queued: soul.md.")).toStrictEqual({ type: "tool_result", tool_use_id: "c1", content: "Prompt reload queued: soul.md." });
  expect(agyResult("c2", { output: "no", isError: true })).toStrictEqual({ type: "tool_result", tool_use_id: "c2", content: "no", is_error: true });
  expect(agyResult("c2", { output: "", isError: false })).toStrictEqual({ type: "tool_result", tool_use_id: "c2", content: "" });
});

test("Shore's hook is told what Shore decided about a call: to let it run, with the arguments to run it with when Shore changes them, or not to, with the reason", async () => {
  const plain = new AgyCall(true);
  const heard = plain.verdict();
  expect(await soon(heard)).toBe("waiting");
  plain.allow();
  expect(await heard).toStrictEqual({ decision: "allow" });

  const wrapped = new AgyCall(true);
  wrapped.allow({ CommandLine: "env A=1 bash -c ls" });
  expect(await wrapped.verdict()).toStrictEqual({ decision: "allow", overwrite: { CommandLine: "env A=1 bash -c ls" } });

  const refused = new AgyCall(true);
  refused.refuse("dry run");
  refused.allow();
  expect(await refused.verdict()).toStrictEqual({ decision: "deny", reason: "dry run" });
  const plainly = new AgyCall();
  plainly.refuse();
  expect(await plainly.verdict()).toStrictEqual({ decision: "deny", reason: AGY_CALL_REFUSED });

  const dropped = new AgyCall(true);
  dropped.abandon();
  expect(await dropped.verdict()).toStrictEqual({ decision: "deny", reason: AGY_CALL_ABANDONED });
  expect([AGY_CALL_REFUSED, AGY_CALL_ABANDONED]).toEqual(["Shore does not let this conversation make that call.", "agy stopped before this call finished, so Shore has no result for it."]);
});

test("one of agy's own calls is let run only when Shore's hook was asked about it and Shore had allowed it by the time agy asks to run it", async () => {
  const warned: string[] = [];
  const hooked = (): AgyCall => new AgyCall(true, () => warned.push("unhooked"));

  const proper = hooked();
  void proper.verdict();
  proper.allow({ CommandLine: "wrapped" });
  expect(await proper.asked(ASK)).toEqual(ALLOWED);
  expect(warned).toEqual([]);

  const unasked = hooked();
  unasked.allow({ CommandLine: "wrapped" });
  expect(await unasked.asked(ASK)).toEqual(REFUSED);
  expect(await unasked.asked(ASK)).toEqual(REFUSED);
  expect(warned).toEqual(["unhooked"]);

  const pending = hooked();
  const verdict = pending.verdict();
  expect(await pending.asked(ASK)).toEqual(REFUSED);
  expect(warned).toEqual(["unhooked", "unhooked"]);
  pending.allow({ CommandLine: "wrapped" });
  expect(await verdict).toStrictEqual({ decision: "deny", reason: AGY_CALL_REFUSED });
  expect(await pending.asked(ASK)).toEqual(REFUSED);
  expect(warned).toEqual(["unhooked", "unhooked"]);

  const never = hooked();
  expect(await never.asked(ASK)).toEqual(REFUSED);
  expect(warned).toEqual(["unhooked", "unhooked", "unhooked"]);
});

test("a call of agy's own that Shore refused or gave up is answered so without a warning, and a call that is not agy's own waits for Shore as before", async () => {
  const warned: string[] = [];
  const refused = new AgyCall(true, () => warned.push("unhooked"));
  refused.refuse("no");
  expect(await refused.asked(ASK)).toEqual(REFUSED);
  const dropped = new AgyCall(true, () => warned.push("unhooked"));
  dropped.abandon();
  expect(await dropped.asked(ASK)).toEqual(CANCELLED);
  const served = new AgyCall(false, () => warned.push("unhooked"));
  const asked = served.asked(ASK);
  expect(await soon(asked)).toBe("waiting");
  served.allow();
  expect(await asked).toEqual(ALLOWED);
  expect(warned).toEqual([]);
});
