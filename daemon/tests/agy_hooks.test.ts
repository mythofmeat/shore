import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  AGY_HOOK_COMMAND, AGY_HOOK_PATH, AGY_HOOK_TIMEOUT_SECS, AGY_HOOKS_NAME, AGY_NO_TURN_FOR_CALL, AgyHookDesk, agyHookCommand, agyHookEvent, agyHooksFile, type AgyHookAnswer, type AgyHookEvent,
} from "../src/llm/providers/agy_hooks.ts";
import { testTmp } from "./support/tmp.ts";

const BEFORE = {
  conversationId: "s1", hookEventName: "PreToolUse", stepIdx: 3, cwd: "/w",
  toolCall: { id: "call_1", name: "run_command", args: { CommandLine: "ls", toolSummary: "List" } },
};
const AFTER = { ...BEFORE, hookEventName: "PostToolUse", result: "Command exited with code 0.\n\nCommand output:\nnote.txt\r\n", error: "" };

test("what agy's hook passes on is read as a question before a call or a report after it, for one call of one conversation", () => {
  expect(agyHookEvent(BEFORE)).toStrictEqual({ sessionId: "s1", event: { before: true, id: "call_1", name: "run_command", args: { CommandLine: "ls", toolSummary: "List" } } });
  expect(agyHookEvent(AFTER)).toStrictEqual({
    sessionId: "s1",
    event: { before: false, id: "call_1", name: "run_command", args: { CommandLine: "ls", toolSummary: "List" }, result: "Command exited with code 0.\n\nCommand output:\nnote.txt\r\n", error: "" },
  });
  expect(agyHookEvent({ ...BEFORE, toolCall: { id: "call_1", name: "read_file" } })?.event.args).toStrictEqual({});
  expect(agyHookEvent({ ...BEFORE, toolCall: { id: "call_1", name: "read_file", args: ["x"] } })?.event.args).toStrictEqual({});
  expect(agyHookEvent({ ...AFTER, result: 7, error: null })?.event).toStrictEqual({ before: false, id: "call_1", name: "run_command", args: { CommandLine: "ls", toolSummary: "List" } });
});

test("a payload that names no conversation, no call, or neither of the two moments Shore's hook is for is not a question Shore can take", () => {
  expect(agyHookEvent({ ...BEFORE, conversationId: undefined })).toBeUndefined();
  expect(agyHookEvent({ ...BEFORE, conversationId: 7 })).toBeUndefined();
  expect(agyHookEvent({ ...BEFORE, toolCall: { name: "run_command", args: {} } })).toBeUndefined();
  expect(agyHookEvent({ ...BEFORE, toolCall: { id: "call_1", args: {} } })).toBeUndefined();
  expect(agyHookEvent({ ...BEFORE, toolCall: undefined })).toBeUndefined();
  expect(agyHookEvent({ ...BEFORE, hookEventName: "Stop" })).toBeUndefined();
  expect(agyHookEvent({ ...BEFORE, hookEventName: undefined })).toBeUndefined();
  for (const payload of [undefined, null, "PreToolUse", 7, [BEFORE]]) expect(agyHookEvent(payload)).toBeUndefined();
});

test("a question goes to the turn Shore is running in that conversation, and what the turn says is the hook's answer", async () => {
  const desk = new AgyHookDesk();
  const asked: [string, AgyHookEvent][] = [];
  desk.open("s1", (event) => {
    asked.push(["s1", event]);
    return Promise.resolve(event.before ? { decision: "allow", overwrite: { CommandLine: "wrapped ls" } } : { overwriteResult: "note.txt\n\nPrompt reload queued: soul.md." });
  });
  desk.open("s2", (event) => {
    asked.push(["s2", event]);
    return Promise.resolve({ decision: "deny", reason: "no" });
  });
  expect(await desk.answer(BEFORE)).toStrictEqual({ decision: "allow", overwrite: { CommandLine: "wrapped ls" } });
  expect(await desk.answer(AFTER)).toStrictEqual({ overwriteResult: "note.txt\n\nPrompt reload queued: soul.md." });
  expect(await desk.answer({ ...BEFORE, conversationId: "s2" })).toStrictEqual({ decision: "deny", reason: "no" });
  expect(asked.map(([session, event]) => [session, event.before, event.id])).toEqual([["s1", true, "call_1"], ["s1", false, "call_1"], ["s2", true, "call_1"]]);
});

test("with no turn running in the conversation a call is denied with the reason, a report after a call is answered with nothing, and a payload Shore cannot read is treated the same", async () => {
  const desk = new AgyHookDesk();
  const denied: AgyHookAnswer = { decision: "deny", reason: AGY_NO_TURN_FOR_CALL };
  expect(await desk.answer(BEFORE)).toStrictEqual(denied);
  expect(await desk.answer(AFTER)).toStrictEqual({});
  desk.open("s2", () => Promise.resolve({ decision: "allow" }));
  expect(await desk.answer(BEFORE)).toStrictEqual(denied);
  expect(await desk.answer({ ...BEFORE, toolCall: undefined })).toStrictEqual(denied);
  expect(await desk.answer({ hookEventName: "PostToolUse" })).toStrictEqual({});
  expect(await desk.answer("PreToolUse")).toStrictEqual(denied);
  expect(await desk.answer(undefined)).toStrictEqual(denied);
  expect(AGY_NO_TURN_FOR_CALL).toBe("Shore is not running a turn in this conversation, so it lets no call run here.");
});

test("a turn's questions stop reaching it once it closes, and closing an earlier turn leaves the one that took the conversation over in place", async () => {
  const desk = new AgyHookDesk();
  const first = desk.open("s1", () => Promise.resolve({ decision: "allow", overwrite: { CommandLine: "first" } }));
  const second = desk.open("s1", () => Promise.resolve({ decision: "allow", overwrite: { CommandLine: "second" } }));
  first();
  expect(await desk.answer(BEFORE)).toStrictEqual({ decision: "allow", overwrite: { CommandLine: "second" } });
  second();
  expect(await desk.answer(BEFORE)).toStrictEqual({ decision: "deny", reason: AGY_NO_TURN_FOR_CALL });
  second();
  expect(await desk.answer(AFTER)).toStrictEqual({});
});

test("the hooks file has agy run Shore's command before and after each of the character's own calls, and wait ten minutes for it", () => {
  expect([AGY_HOOKS_NAME, AGY_HOOK_COMMAND, AGY_HOOK_PATH, AGY_HOOK_TIMEOUT_SECS]).toEqual(["shore", "agy-hook", "hook", 600]);
  const asked = [{ matcher: "run_command|read_file", hooks: [{ type: "command", command: "exec shore agy-hook url", timeout: 600 }] }];
  const file = agyHooksFile("exec shore agy-hook url", ["run_command", "read_file"]);
  expect(JSON.parse(file)).toStrictEqual({ shore: { PreToolUse: asked, PostToolUse: asked } });
  expect(file.endsWith("}\n")).toBe(true);
  expect(file).toContain('\n  "shore": {\n');
  expect((JSON.parse(agyHooksFile("x", ["read_file"])) as { shore: { PreToolUse: { matcher: string }[] } }).shore.PreToolUse[0]?.matcher).toBe("read_file");
});

test("the hook's command starts Shore's own launcher with the daemon's address, quoted so a shell hands both on whole", async () => {
  expect(agyHookCommand("/cache/bin/shore", "http://127.0.0.1:4821/t/hook")).toBe("exec '/cache/bin/shore' agy-hook 'http://127.0.0.1:4821/t/hook'");
  const dir = testTmp("agy-hook-command");
  mkdirSync(dir, { recursive: true });
  const launcher = join(dir, "it's a shore");
  writeFileSync(launcher, "#!/bin/sh\nprintf '%s\\n' \"$@\"\n");
  chmodSync(launcher, 0o755);
  const ran = Bun.spawn(["sh", "-c", agyHookCommand(launcher, "http://127.0.0.1:1/a'b c/hook")], { stdout: "pipe", stderr: "pipe" });
  expect([await new Response(ran.stdout).text(), await ran.exited]).toEqual(["agy-hook\nhttp://127.0.0.1:1/a'b c/hook\n", 0]);
});
