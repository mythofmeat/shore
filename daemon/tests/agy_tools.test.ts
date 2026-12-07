import { expect, test } from "bun:test";
import { relative } from "node:path";

import type { PermissionOutcome, PermissionRequest } from "../src/llm/acp/types.ts";
import { AgyCall, agyReadsItsOwn } from "../src/llm/providers/agy_tools.ts";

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
