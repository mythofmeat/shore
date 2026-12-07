import { expect, test } from "bun:test";

import type { ServerMessage } from "../src/protocol/server.ts";
import { Texts } from "../src/texts/texts.ts";
import type { ToolContext } from "../src/tools/dispatch.ts";
import { runToolUse, type ToolExecution } from "../src/tools/execute.ts";
import { carryToolMedia } from "../src/tools/media.ts";
import { schemasFrom } from "../src/tools/validate.ts";
import { BUILTIN_TOOL_SCHEMAS } from "./support/builtin_tool_schemas.ts";

function execution(ctx: Partial<ToolContext>, frames: ServerMessage[] = [], times: number[] = []): ToolExecution {
  return {
    sendDirect: (frame) => frames.push(frame),
    ctx: { texts: new Texts(), userName: "eve", characterName: "ada", workspaceDir: "/nowhere", characterDataDir: "/nowhere", conversationDir: "/nowhere", historyDbPath: "/nowhere/h.db", configDir: "/nowhere", ...ctx },
    limits: { timeout_ms: 0, max_result_chars: 0 },
    now: () => "2026-11-24T00:00:00Z",
    newMessageId: () => "m_1",
    monotonicMs: () => times.shift() ?? 0,
    schemas: new Map([...BUILTIN_TOOL_SCHEMAS, ...schemasFrom([{ name: "mcp__lamp__look", input_schema: { type: "object" } }])]),
  };
}

test("a call refused for its arguments is marked refused and took as long as checking it, and one that ran took as long as running it and says what came back", async () => {
  const refused = await runToolUse({ id: "t1", name: "read", input: {} }, execution({}, [], [100, 130]));
  expect([refused.rejected, refused.isError, refused.durationMs]).toEqual([true, true, 30]);
  const frames: ServerMessage[] = [];
  const ran = await runToolUse({ id: "t2", name: "mcp__lamp__look", input: {} }, execution({ mcpCall: async () => "lit" }, frames, [200, 245]));
  expect([ran.rejected, ran.isError, ran.durationMs, ran.output]).toEqual([false, false, 45, "lit"]);
  expect(frames.map((frame) => [frame.type, "output" in frame ? frame.output : undefined])).toEqual([["tool_call", undefined], ["tool_result", "lit"]]);
});

test("a tool's picture that can't be sent to the model makes its result an error", async () => {
  const picture = carryToolMedia({ value: "look", media: [{ mime_type: "image/x-unknown", data: "AAAA", label: "a drawing" }], extra: [] });
  const run = await runToolUse({ id: "t1", name: "mcp__lamp__look", input: {} }, execution({ mcpCall: async () => picture }));
  expect([run.isError, run.output.includes("[a drawing not sent to the model: ")]).toEqual([true, true]);
});
