import { expect, spyOn, test } from "bun:test";
import { join } from "node:path";

import { shoreLog } from "../src/log.ts";
import type { SessionUpdate } from "../src/llm/acp/types.ts";
import {
  AGY_NO_RESULT, AGY_NO_TURN, AGY_RESULT_CEILING_BYTES, AgyToolDesk, agyAnswerOf, agyMcpCall, agyMcpConfig, agyPromptWith, agyToolGuide, agyToolHandler, agyToolServer, serveAgyTools,
  type AgyServe, type AgyToolAnswer, type AgyToolHandler,
} from "../src/llm/providers/agy_mcp.ts";
import { AGY_NO_TURN_FOR_CALL, AgyHookDesk } from "../src/llm/providers/agy_hooks.ts";
import type { ToolDefinition } from "../src/llm/types.ts";
import { rejectionOf } from "./support/outcome.ts";

const WATER: ToolDefinition = {
  name: "mcp__garden__water_plant",
  description: "Water one plant in the walled garden.",
  input_schema: { type: "object", properties: { plant: { type: "string" } }, required: ["plant"] },
};
const PRUNE: ToolDefinition = { name: "mcp__garden__prune", description: "Cut a plant back.", input_schema: { type: "object", properties: {} } };

const HOW = "You have the tools below. To use one, call `call_mcp_tool` with `ServerName` set to `shore`, `ToolName` set to the tool's name as it is written here, and `Arguments` set to a JSON object of its arguments, `{}` when it takes none. `shore` has no resources, so `list_resources` and `read_resource` find nothing there.";
const GUIDE = [
  "# Tools",
  "",
  HOW,
  "",
  "## mcp__garden__water_plant",
  "",
  "Water one plant in the walled garden.",
  "",
  'Arguments, as a JSON Schema: {"type":"object","properties":{"plant":{"type":"string"}},"required":["plant"]}',
  "",
  "## mcp__garden__prune",
  "",
  "Cut a plant back.",
  "",
  'Arguments, as a JSON Schema: {"type":"object","properties":{}}',
].join("\n");

function telling(text: string, failed = false): AgyToolAnswer {
  return { content: [{ type: "text", text }], failed };
}

async function soon<T>(value: Promise<T>): Promise<T | "waiting"> {
  return await Promise.race([value, Bun.sleep(15).then(() => "waiting" as const)]);
}

function called(name: string | undefined, rawInput?: unknown): SessionUpdate {
  return { sessionUpdate: "tool_call", toolCallId: "call_1", ...(name === undefined ? {} : { name }), ...(rawInput === undefined ? {} : { rawInput }) };
}

async function post(handler: AgyToolHandler, url: string, body: string): Promise<[number, unknown]> {
  const response = await handler(new Request(url, { method: "POST", body }));
  const text = await response.text();
  return [response.status, text === "" ? "" : JSON.parse(text)];
}

function rpc(method: string, params?: unknown, id: unknown = 7): string {
  return JSON.stringify({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
}

function from(sessionId: string, name: string): unknown {
  return { name, arguments: {}, _meta: { "antigravity.google/conversation_id": sessionId } };
}

test("the prompt tells the model how to call each tool Shore gives it, in Shore's order, and says nothing of tools when there are none", () => {
  expect(agyToolGuide([WATER, PRUNE])).toBe(GUIDE);
  expect(agyPromptWith("You are Ada.", [WATER, PRUNE])).toBe(`You are Ada.\n\n${GUIDE}`);
  expect(agyPromptWith("You are Ada.", [PRUNE])).toBe(`You are Ada.\n\n# Tools\n\n${HOW}\n\n## mcp__garden__prune\n\nCut a plant back.\n\nArguments, as a JSON Schema: {"type":"object","properties":{}}`);
  expect(agyPromptWith("You are Ada.", [])).toBe("You are Ada.");
});

test("Shore's note on agy's own tools comes after the system prompt and before the guide to the tools Shore serves, and each of the two is there only when there is something to say", () => {
  expect(agyPromptWith("You are Ada.", [PRUNE], "About your shell.")).toBe(`You are Ada.\n\nAbout your shell.\n\n# Tools\n\n${HOW}\n\n## mcp__garden__prune\n\nCut a plant back.\n\nArguments, as a JSON Schema: {"type":"object","properties":{}}`);
  expect(agyPromptWith("You are Ada.", [], "About your shell.")).toBe("You are Ada.\n\nAbout your shell.");
  expect(agyPromptWith("You are Ada.", [], undefined)).toBe("You are Ada.");
  const read: ToolDefinition = { name: "read", description: "Read a file.", input_schema: { type: "object", properties: {} } };
  expect(agyToolGuide([read])).toBe(`# Tools\n\n${HOW}\n\n## read\n\nRead a file.\n\nArguments, as a JSON Schema: {"type":"object","properties":{}}`);
});

test("a call agy makes through its MCP tool to Shore's server is read as a call of the tool it names, and any other call is left as agy's own", () => {
  expect(agyMcpCall(called("call_mcp_tool", { ServerName: "shore", ToolName: "mcp__garden__water_plant", Arguments: { plant: "fern" } }))).toEqual({
    name: "mcp__garden__water_plant", input: { plant: "fern" },
  });
  expect(agyMcpCall(called("call_mcp_tool", { ServerName: "shore", ToolName: "mcp__garden__prune" }))).toEqual({ name: "mcp__garden__prune", input: {} });
  expect(agyMcpCall(called("run_command", { ServerName: "shore", ToolName: "mcp__garden__prune", Arguments: {} }))).toBeUndefined();
  expect(agyMcpCall(called("call_mcp_tool", { ServerName: "other", ToolName: "mcp__garden__prune", Arguments: {} }))).toBeUndefined();
  expect(agyMcpCall(called("call_mcp_tool", { ServerName: "shore", ToolName: 7, Arguments: {} }))).toBeUndefined();
  expect(agyMcpCall(called("call_mcp_tool"))).toBeUndefined();
  expect(agyMcpCall(called(undefined, { ServerName: "shore", ToolName: "mcp__garden__prune" }))).toBeUndefined();
});

test("what Shore's run of a tool came to is handed to agy piece by piece, its text and its pictures in order, failed when Shore's result is an error", () => {
  expect(agyAnswerOf({ type: "tool_result", tool_use_id: "c1", content: "watered" })).toEqual(telling("watered"));
  expect(agyAnswerOf({ type: "tool_result", tool_use_id: "c1", content: "watered", is_error: false })).toEqual(telling("watered"));
  expect(agyAnswerOf({ type: "tool_result", tool_use_id: "c1", content: "no such plant", is_error: true })).toEqual(telling("no such plant", true));
  expect(agyAnswerOf({
    type: "tool_result", tool_use_id: "c1", is_error: true,
    content: [
      { type: "text", text: "no such plant" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "AA==" } },
      { type: "thinking", thinking: "left out" }, { type: "text", text: "try a tag" },
    ],
  })).toEqual({
    content: [{ type: "text", text: "no such plant" }, { type: "image", data: "AA==", mimeType: "image/png" }, { type: "text", text: "try a tag" }],
    failed: true,
  });
  expect(agyAnswerOf({ type: "tool_result", tool_use_id: "c1", content: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: "/9j/" } }] })).toEqual({
    content: [{ type: "image", data: "/9j/", mimeType: "image/jpeg" }], failed: false,
  });
  expect(agyAnswerOf({ type: "text", text: "not a result" })).toEqual(telling("", true));
});

test("a result Shore left for a call is collected once, by the conversation and tool it was left for, in the order the calls were made", async () => {
  const desk = new AgyToolDesk();
  desk.open("s1", [WATER, PRUNE]);
  desk.open("s2", [WATER]);
  desk.expect("s1", "c1", WATER.name);
  desk.expect("s1", "c2", PRUNE.name);
  desk.expect("s1", "c3", WATER.name);
  desk.expect("s1", "c4", WATER.name);
  desk.leave("s1", "c4", telling("third"));
  desk.leave("s1", "c2", telling("pruned", true));
  desk.leave("s1", "c1", telling("first"));
  desk.leave("s1", "c3", telling("second"));
  expect(await desk.collect("s2", WATER.name)).toEqual(telling(AGY_NO_RESULT, true));
  expect(await desk.collect("s1", WATER.name)).toEqual(telling("first"));
  expect(await desk.collect("s1", WATER.name)).toEqual(telling("second"));
  expect(await desk.collect("s1", PRUNE.name)).toEqual(telling("pruned", true));
  expect(await desk.collect("s1", PRUNE.name)).toEqual(telling(AGY_NO_RESULT, true));
  expect(await desk.collect("s1", WATER.name)).toEqual(telling("third"));
  expect(await desk.collect("s1", WATER.name)).toEqual(telling(AGY_NO_RESULT, true));
  expect(AGY_NO_RESULT).toBe("Shore has no result for this call. It answers a call here only once it has run it.");
});

test("a call that reaches the desk while Shore is still running the tool waits for its result, each waiting call for its own, and is told there is none if the call ends first", async () => {
  const desk = new AgyToolDesk();
  desk.open("s1", [WATER, PRUNE]);
  desk.expect("s1", "c1", WATER.name);
  desk.expect("s1", "c2", WATER.name);
  desk.expect("s1", "c3", PRUNE.name);
  const first = desk.collect("s1", WATER.name);
  const second = desk.collect("s1", WATER.name);
  const pruned = desk.collect("s1", PRUNE.name);
  expect(await soon(first)).toBe("waiting");
  expect(await soon(desk.collect("s1", WATER.name))).toEqual(telling(AGY_NO_RESULT, true));
  desk.leave("s1", "c2", telling("second"));
  expect(await soon(second)).toEqual(telling("second"));
  expect(await soon(first)).toBe("waiting");
  desk.leave("s1", "c1", telling("first"));
  expect(await soon(first)).toEqual(telling("first"));
  expect(await soon(pruned)).toBe("waiting");
  desk.drop("s1", "c3");
  expect(await soon(pruned)).toEqual(telling(AGY_NO_RESULT, true));
  desk.leave("s1", "c3", telling("too late"));
  expect(await desk.collect("s1", PRUNE.name)).toEqual(telling(AGY_NO_RESULT, true));
});

test("closing a turn tells every call of it still waiting at the desk that there is no result, and leaves another conversation's calls waiting", async () => {
  const desk = new AgyToolDesk();
  desk.open("s1", [WATER, PRUNE]);
  desk.open("s2", [WATER]);
  desk.expect("s1", "c1", WATER.name);
  desk.expect("s1", "c2", PRUNE.name);
  desk.expect("s1", "c3", WATER.name);
  desk.expect("s2", "c1", WATER.name);
  desk.leave("s1", "c3", telling("left behind"));
  const watered = desk.collect("s1", WATER.name);
  const pruned = desk.collect("s1", PRUNE.name);
  const elsewhere = desk.collect("s2", WATER.name);
  expect(await soon(watered)).toBe("waiting");
  desk.close("s9");
  expect(await soon(watered)).toBe("waiting");
  desk.close("s1");
  expect(await soon(watered)).toEqual(telling(AGY_NO_RESULT, true));
  expect(await soon(pruned)).toEqual(telling(AGY_NO_RESULT, true));
  expect(await desk.collect("s1", WATER.name)).toEqual(telling(AGY_NO_TURN, true));
  desk.drop("s1", "c1");
  desk.leave("s1", "c2", telling("too late"));
  expect(await soon(elsewhere)).toBe("waiting");
  desk.leave("s2", "c1", telling("watered"));
  expect(await soon(elsewhere)).toEqual(telling("watered"));
});

test("asked for the list of tools when their guide would not fit in what agy hands the model whole, the desk names them and says where they are described", async () => {
  const spare = AGY_RESULT_CEILING_BYTES - Buffer.byteLength(agyToolGuide([{ ...PRUNE, description: "" }, WATER]));
  const listed = async (description: string): Promise<AgyToolAnswer> => {
    const desk = new AgyToolDesk();
    desk.open("s1", [{ ...PRUNE, description }, WATER]);
    return await desk.collect("s1", "list_tools");
  };
  const named = telling('The tools Shore gives this conversation are: mcp__garden__prune, mcp__garden__water_plant. Each one is described, with the arguments it takes, under "# Tools" in your instructions.');
  expect(AGY_RESULT_CEILING_BYTES).toBe(9_000);
  expect(await listed("x".repeat(spare))).toEqual(telling(agyToolGuide([{ ...PRUNE, description: "x".repeat(spare) }, WATER])));
  expect(await listed("x".repeat(spare + 1))).toEqual(named);
  expect(await listed(`é${"x".repeat(spare - 1)}`)).toEqual(named);
});

test("a call Shore did not run is answered by the desk itself: the list of tools, a tool the conversation does not have, or a conversation with no turn", async () => {
  const desk = new AgyToolDesk();
  desk.open("s1", [WATER, PRUNE]);
  expect(await desk.collect("s1", "list_tools")).toEqual(telling(GUIDE));
  expect(await desk.collect("s1", "mcp__garden__burn")).toEqual(
    telling("mcp__garden__burn is not a tool Shore gives this conversation. The tools it gives are: mcp__garden__water_plant, mcp__garden__prune", true),
  );
  desk.expect("s1", "c0", "mcp__garden__burn");
  desk.leave("s1", "c0", telling("Shore ran it and refused it", true));
  expect(await desk.collect("s1", "mcp__garden__burn")).toEqual(telling("Shore ran it and refused it", true));
  expect(await desk.collect("s9", WATER.name)).toEqual(telling(AGY_NO_TURN, true));
  expect(await desk.collect(undefined, WATER.name)).toEqual(telling(AGY_NO_TURN, true));
  expect(await desk.collect(7, "list_tools")).toEqual(telling(AGY_NO_TURN, true));
  expect(AGY_NO_TURN).toBe("Shore is not running a turn in this conversation, so it has no tools for it here.");
  desk.expect("s1", "c1", WATER.name);
  desk.leave("s1", "c1", telling("left"));
  desk.close("s1");
  expect(await desk.collect("s1", WATER.name)).toEqual(telling(AGY_NO_TURN, true));
  desk.open("s1", [WATER]);
  expect(await desk.collect("s1", WATER.name)).toEqual(telling(AGY_NO_RESULT, true));
  desk.expect("s9", "c1", WATER.name);
  desk.leave("s9", "c1", telling("nowhere"));
  desk.drop("s9", "c1");
  expect(await desk.collect("s9", WATER.name)).toEqual(telling(AGY_NO_TURN, true));
});

test("a result agy never collected is taken back when its call ends, with a warning, so that a later call of the same tool does not get it", async () => {
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    const desk = new AgyToolDesk();
    desk.open("s1", [WATER, PRUNE]);
    desk.expect("s1", "kept", WATER.name);
    desk.expect("s1", "stale", PRUNE.name);
    desk.expect("s1", "last", WATER.name);
    desk.leave("s1", "kept", telling("kept"));
    desk.leave("s1", "stale", telling("stale"));
    desk.leave("s1", "last", telling("last"));
    desk.leave("s1", "never-made", telling("nothing"));
    desk.drop("s1", "never-made");
    expect(warned.mock.calls).toEqual([]);
    desk.drop("s1", "stale");
    expect(warned.mock.calls).toEqual([["agy: agy did not collect what mcp__garden__prune returned, so the model did not see it"]]);
    desk.drop("s1", "stale");
    expect(await desk.collect("s1", PRUNE.name)).toEqual(telling(AGY_NO_RESULT, true));
    expect(await desk.collect("s1", WATER.name)).toEqual(telling("kept"));
    desk.drop("s1", "kept");
    expect(await desk.collect("s1", WATER.name)).toEqual(telling("last"));
    desk.drop("s1", "last");
    expect(warned.mock.calls).toHaveLength(1);

    desk.expect("s1", "unrun", WATER.name);
    desk.drop("s1", "unrun");
    desk.expect("s1", "awaited", WATER.name);
    const awaited = desk.collect("s1", WATER.name);
    desk.leave("s1", "awaited", telling("handed over"));
    desk.drop("s1", "awaited");
    expect(await awaited).toEqual(telling("handed over"));
    expect(warned.mock.calls).toHaveLength(1);
    desk.expect("s1", "only", WATER.name);
    desk.leave("s1", "only", telling("only"));
    desk.drop("s1", "only");
    expect(await desk.collect("s1", WATER.name)).toEqual(telling(AGY_NO_RESULT, true));
    expect(warned.mock.calls).toHaveLength(2);
  } finally {
    warned.mockRestore();
  }
});

test("Shore's MCP endpoint answers agy's hello, its ping and its request for the list of tools, and takes its notices", async () => {
  const desk = new AgyToolDesk();
  const handler = agyToolHandler(desk, "tok");
  const url = "http://127.0.0.1:9/tok";
  expect(await post(handler, url, rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {} }))).toEqual([200, {
    jsonrpc: "2.0", id: 7, result: { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "shore", version: "1" } },
  }]);
  expect(await post(handler, url, rpc("initialize", undefined, "a"))).toEqual([200, {
    jsonrpc: "2.0", id: "a", result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "shore", version: "1" } },
  }]);
  expect(await post(handler, url, rpc("ping"))).toEqual([200, { jsonrpc: "2.0", id: 7, result: {} }]);
  expect(await post(handler, url, rpc("tools/list", {}, 0))).toEqual([200, {
    jsonrpc: "2.0", id: 0,
    result: { tools: [{ name: "list_tools", description: "List the tools Shore gives this conversation, with the arguments each one takes.", inputSchema: { type: "object", properties: {} } }] },
  }]);
  expect(await post(handler, url, rpc("server/discover", {}))).toEqual([200, { jsonrpc: "2.0", id: 7, error: { code: -32601, message: "Method not found: server/discover" } }]);
  expect(await post(handler, url, JSON.stringify({ jsonrpc: "2.0", id: 3 }))).toEqual([200, { jsonrpc: "2.0", id: 3, error: { code: -32601, message: "Method not found: undefined" } }]);
  expect(await post(handler, url, JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }))).toEqual([202, ""]);
});

test("a tool call that reaches the endpoint is answered with what Shore left for that conversation, pictures included, and a call from no conversation is an error result", async () => {
  const desk = new AgyToolDesk();
  const handler = agyToolHandler(desk, "tok");
  const url = "http://127.0.0.1:9/tok";
  desk.open("s1", [WATER]);
  desk.expect("s1", "c1", WATER.name);
  desk.expect("s1", "c2", WATER.name);
  desk.leave("s1", "c1", { content: [{ type: "text", text: "watered the fern" }, { type: "image", data: "AA==", mimeType: "image/png" }], failed: false });
  desk.leave("s1", "c2", telling("no such plant", true));
  expect(await post(handler, url, rpc("tools/call", from("s1", WATER.name)))).toEqual([200, {
    jsonrpc: "2.0", id: 7, result: { content: [{ type: "text", text: "watered the fern" }, { type: "image", data: "AA==", mimeType: "image/png" }], isError: false },
  }]);
  expect(await post(handler, url, rpc("tools/call", from("s1", WATER.name)))).toEqual([200, {
    jsonrpc: "2.0", id: 7, result: { content: [{ type: "text", text: "no such plant" }], isError: true },
  }]);
  expect(await post(handler, url, rpc("tools/call", { name: WATER.name, arguments: {} }))).toEqual([200, {
    jsonrpc: "2.0", id: 7, result: { content: [{ type: "text", text: AGY_NO_TURN }], isError: true },
  }]);
  expect(await post(handler, url, rpc("tools/call"))).toEqual([200, { jsonrpc: "2.0", id: 7, result: { content: [{ type: "text", text: AGY_NO_TURN }], isError: true } }]);
  expect(await post(handler, url, rpc("tools/call", { _meta: { "antigravity.google/conversation_id": "s1" } }))).toEqual([200, {
    jsonrpc: "2.0", id: 7,
    result: { content: [{ type: "text", text: "undefined is not a tool Shore gives this conversation. The tools it gives are: mcp__garden__water_plant" }], isError: true },
  }]);
});

test("a tool call that reaches the endpoint before Shore has finished running the tool is answered once the result is there", async () => {
  const desk = new AgyToolDesk();
  const handler = agyToolHandler(desk, "tok");
  desk.open("s1", [WATER]);
  desk.expect("s1", "c1", WATER.name);
  const answered = post(handler, "http://127.0.0.1:9/tok", rpc("tools/call", from("s1", WATER.name)));
  expect(await soon(answered)).toBe("waiting");
  desk.leave("s1", "c1", telling("watered at last"));
  expect(await answered).toEqual([200, { jsonrpc: "2.0", id: 7, result: { content: [{ type: "text", text: "watered at last" }], isError: false } }]);
});

test("a tool call still waiting at the endpoint when Shore closes the turn is answered that there is no result, instead of hanging", async () => {
  const desk = new AgyToolDesk();
  const handler = agyToolHandler(desk, "tok");
  desk.open("s1", [WATER]);
  desk.expect("s1", "c1", WATER.name);
  const answered = post(handler, "http://127.0.0.1:9/tok", rpc("tools/call", from("s1", WATER.name)));
  expect(await soon(answered)).toBe("waiting");
  desk.close("s1");
  expect(await soon(answered)).toEqual([200, { jsonrpc: "2.0", id: 7, result: { content: [{ type: "text", text: AGY_NO_RESULT }], isError: true } }]);
});

test("the endpoint answers only at its own address and only what is posted to it as one JSON message", async () => {
  const handler = agyToolHandler(new AgyToolDesk(), "tok");
  expect(await post(handler, "http://127.0.0.1:9/other", rpc("ping"))).toEqual([404, ""]);
  expect(await post(handler, "http://127.0.0.1:9/tok/more", rpc("ping"))).toEqual([404, ""]);
  expect(await post(handler, "http://127.0.0.1:9/", rpc("ping"))).toEqual([404, ""]);
  const read = await handler(new Request("http://127.0.0.1:9/tok"));
  expect([read.status, read.headers.get("allow"), await read.text()]).toEqual([405, "POST", ""]);
  const stream = await handler(new Request("http://127.0.0.1:9/other"));
  expect(stream.status).toBe(404);
  expect(await post(handler, "http://127.0.0.1:9/tok", "not json")).toEqual([400, ""]);
  expect(await post(handler, "http://127.0.0.1:9/tok", "null")).toEqual([400, ""]);
  expect(await post(handler, "http://127.0.0.1:9/tok", "7")).toEqual([400, ""]);
  expect(await post(handler, "http://127.0.0.1:9/tok?x=1", rpc("ping"))).toEqual([200, { jsonrpc: "2.0", id: 7, result: {} }]);
});

test("a question from agy's hook, posted under the endpoint's own address, is answered by the turn Shore runs in that conversation, and nowhere else", async () => {
  const hooks = new AgyHookDesk();
  const asked: unknown[] = [];
  hooks.open("s1", (event) => {
    asked.push(event);
    return Promise.resolve({ decision: "allow", overwrite: { CommandLine: "wrapped ls" } });
  });
  const handler = agyToolHandler(new AgyToolDesk(), "tok", hooks);
  const before = JSON.stringify({ conversationId: "s1", hookEventName: "PreToolUse", toolCall: { id: "c1", name: "run_command", args: { CommandLine: "ls" } } });
  expect(await post(handler, "http://127.0.0.1:9/tok/hook", before)).toEqual([200, { decision: "allow", overwrite: { CommandLine: "wrapped ls" } }]);
  expect(asked).toEqual([{ before: true, id: "c1", name: "run_command", args: { CommandLine: "ls" } }]);
  expect(await post(handler, "http://127.0.0.1:9/tok/hook", JSON.stringify({ conversationId: "s2", hookEventName: "PreToolUse", toolCall: { id: "c1", name: "run_command" } }))).toEqual([200, { decision: "deny", reason: AGY_NO_TURN_FOR_CALL }]);
  expect(await post(handler, "http://127.0.0.1:9/other/hook", before)).toEqual([404, ""]);
  expect(await post(handler, "http://127.0.0.1:9/tok/hook/more", before)).toEqual([404, ""]);
  expect(await post(handler, "http://127.0.0.1:9/tok/hook", "not json")).toEqual([400, ""]);
  const read = await handler(new Request("http://127.0.0.1:9/tok/hook"));
  expect([read.status, read.headers.get("allow")]).toEqual([405, "POST"]);
  expect(await post(handler, "http://127.0.0.1:9/tok", before)).toEqual([202, ""]);
  expect(asked).toHaveLength(1);
  const alone = agyToolHandler(new AgyToolDesk(), "tok");
  expect(await post(alone, "http://127.0.0.1:9/tok/hook", before)).toEqual([200, { decision: "deny", reason: AGY_NO_TURN_FOR_CALL }]);
});

test("the endpoint is given the hook desk of the connection it serves, and holds a request for as long as its answer takes", async () => {
  const hooks = new AgyHookDesk();
  hooks.open("s1", () => Promise.resolve({ decision: "deny", reason: "dry run" }));
  const real = Bun.serve.bind(Bun);
  const given: Parameters<typeof Bun.serve>[0][] = [];
  const serve = spyOn(Bun, "serve").mockImplementation(((options: Parameters<typeof Bun.serve>[0]) => {
    given.push(options);
    return real(options);
  }) as typeof Bun.serve);
  try {
    const served = agyToolServer(new AgyToolDesk(), serveAgyTools, hooks);
    const answered = await fetch(`${served.url}/hook`, { method: "POST", body: JSON.stringify({ conversationId: "s1", hookEventName: "PreToolUse", toolCall: { id: "c1", name: "read_file" } }) });
    expect([answered.status, await answered.json()]).toEqual([200, { decision: "deny", reason: "dry run" }]);
    served.close();
    expect(given.map((options) => [(options as { hostname?: string }).hostname, (options as { port?: number }).port, (options as { idleTimeout?: number }).idleTimeout])).toEqual([["127.0.0.1", 0, 0]]);
  } finally {
    serve.mockRestore();
  }
});

test("the endpoint listens on this machine alone, at a port of its own and under an address nobody can guess, agy's configuration names it, and closing it stops the listening", async () => {
  const desk = new AgyToolDesk();
  const served = agyToolServer(desk, serveAgyTools);
  const url = served.url;
  expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  expect(Number(new URL(url).port)).toBeGreaterThan(1023);
  const answered = await fetch(url, { method: "POST", body: rpc("ping") });
  expect([answered.status, await answered.json()]).toEqual([200, { jsonrpc: "2.0", id: 7, result: {} }]);
  expect((await fetch(new URL("/", url), { method: "POST", body: rpc("ping") })).status).toBe(404);

  served.close();
  expect(await rejectionOf(fetch(url, { method: "POST", body: rpc("ping") }))).toBeInstanceOf(Error);

  const bases: AgyToolHandler[] = [];
  const closed: number[] = [];
  const serve: AgyServe = (handler) => {
    const made = bases.push(handler);
    return {
      url: "http://shore.test",
      close: () => {
        closed.push(made);
      },
    };
  };
  const { url: first } = agyToolServer(desk, serve);
  const later = agyToolServer(desk, serve);
  const second = later.url;
  expect(first.startsWith("http://shore.test/")).toBe(true);
  expect(second).not.toBe(first);
  later.close();
  expect(closed).toStrictEqual([2]);
  expect((await bases[0]?.(new Request(first, { method: "POST", body: rpc("ping") })))?.status).toBe(200);
  expect((await bases[0]?.(new Request(second, { method: "POST", body: rpc("ping") })))?.status).toBe(404);
  expect((await bases[1]?.(new Request(second, { method: "POST", body: rpc("ping") })))?.status).toBe(200);

  expect(agyMcpConfig("http://127.0.0.1:4821/abc")).toBe('{\n  "mcpServers": {\n    "shore": {\n      "url": "http://127.0.0.1:4821/abc"\n    }\n  }\n}\n');
});

test("closing the endpoint drops a request it is still answering", async () => {
  const served = serveAgyTools(() => new Promise<Response>(() => {}));
  const hanging = rejectionOf(fetch(served.url, { method: "POST", body: rpc("ping") }));
  await Bun.sleep(50);
  served.close();
  expect(await hanging).toBeInstanceOf(Error);
}, 5_000);

test("the endpoint's listener does not keep the daemon running once nothing else does", async () => {
  const module = join(import.meta.dir, "../src/llm/providers/agy_mcp.ts");
  const child = Bun.spawn([process.execPath, "-e", `import { serveAgyTools } from ${JSON.stringify(module)}; console.log(serveAgyTools(async () => new Response()).url);`], {
    stdout: "pipe", stderr: "ignore", timeout: 8000,
  });
  const [said, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  expect(said).toMatch(/^http:\/\/127\.0\.0\.1:\d{4,5}\n$/);
  expect(code).toBe(0);
}, 15_000);
