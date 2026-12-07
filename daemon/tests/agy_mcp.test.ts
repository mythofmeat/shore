import { expect, spyOn, test } from "bun:test";
import { join } from "node:path";

import { shoreLog } from "../src/log.ts";
import type { SessionUpdate } from "../src/llm/acp/types.ts";
import {
  AGY_NO_RESULT, AGY_NO_TURN, AgyToolDesk, agyAnswerOf, agyMcpCall, agyMcpConfig, agyOffered, agyPromptWith, agyToolGuide, agyToolHandler, agyToolsUrl, serveAgyTools,
  type AgyToolHandler,
} from "../src/llm/providers/agy_mcp.ts";
import type { ToolDefinition } from "../src/llm/types.ts";

const WATER: ToolDefinition = {
  name: "mcp__garden__water_plant",
  description: "Water one plant in the walled garden.",
  input_schema: { type: "object", properties: { plant: { type: "string" } }, required: ["plant"] },
};
const PRUNE: ToolDefinition = { name: "mcp__garden__prune", description: "Cut a plant back.", input_schema: { type: "object", properties: {} } };

const HOW = "Besides the functions you can call directly, you have the tools below. To use one, call `call_mcp_tool` with `ServerName` set to `shore`, `ToolName` set to the tool's name as it is written here, and `Arguments` set to a JSON object of its arguments, `{}` when it takes none.";
const GUIDE = [
  "# More tools",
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

test("the tools agy is offered through Shore are all the ones agy does not run itself, Shore's own and those of MCP servers, in Shore's order, and the prompt tells the model how to call each", () => {
  const send = { ...WATER, name: "send_message" };
  const odd = { ...PRUNE, name: "constructor" };
  expect(agyOffered([send, WATER, { ...PRUNE, name: "bash" }, PRUNE, { ...WATER, name: "read" }, odd])).toEqual([send, WATER, PRUNE, odd]);
  expect(agyOffered([{ ...PRUNE, name: "bash" }, { ...WATER, name: "read" }])).toEqual([]);
  expect(agyOffered([])).toEqual([]);
  expect(agyOffered(undefined)).toEqual([]);
  expect(agyToolGuide([WATER, PRUNE])).toBe(GUIDE);
  expect(agyPromptWith("You are Ada.", [WATER, PRUNE])).toBe(`You are Ada.\n\n${GUIDE}`);
  expect(agyPromptWith("You are Ada.", [PRUNE])).toBe(`You are Ada.\n\n# More tools\n\n${HOW}\n\n## mcp__garden__prune\n\nCut a plant back.\n\nArguments, as a JSON Schema: {"type":"object","properties":{}}`);
  expect(agyPromptWith("You are Ada.", [])).toBe("You are Ada.");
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

test("what Shore's run of a tool came to is handed to agy as its text, failed when Shore's result is an error", () => {
  expect(agyAnswerOf({ type: "tool_result", tool_use_id: "c1", content: "watered" })).toEqual({ text: "watered", failed: false });
  expect(agyAnswerOf({ type: "tool_result", tool_use_id: "c1", content: "watered", is_error: false })).toEqual({ text: "watered", failed: false });
  expect(agyAnswerOf({
    type: "tool_result", tool_use_id: "c1", is_error: true,
    content: [{ type: "text", text: "no such plant" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "AA==" } }, { type: "text", text: "try a tag" }],
  })).toEqual({ text: "no such plant\n\ntry a tag", failed: true });
  expect(agyAnswerOf({ type: "text", text: "not a result" })).toEqual({ text: "", failed: true });
});

test("a result Shore left for a call is collected once, by the conversation and tool it was left for, oldest first", () => {
  const desk = new AgyToolDesk();
  desk.open("s1", [WATER, PRUNE]);
  desk.open("s2", [WATER]);
  desk.leave("s1", WATER.name, { text: "first", failed: false });
  desk.leave("s1", PRUNE.name, { text: "pruned", failed: true });
  desk.leave("s1", WATER.name, { text: "second", failed: false });
  desk.leave("s1", WATER.name, { text: "third", failed: false });
  expect(desk.collect("s2", WATER.name)).toEqual({ text: AGY_NO_RESULT, failed: true });
  expect(desk.collect("s1", WATER.name)).toEqual({ text: "first", failed: false });
  expect(desk.collect("s1", WATER.name)).toEqual({ text: "second", failed: false });
  expect(desk.collect("s1", PRUNE.name)).toEqual({ text: "pruned", failed: true });
  expect(desk.collect("s1", PRUNE.name)).toEqual({ text: AGY_NO_RESULT, failed: true });
  expect(desk.collect("s1", WATER.name)).toEqual({ text: "third", failed: false });
  expect(desk.collect("s1", WATER.name)).toEqual({ text: AGY_NO_RESULT, failed: true });
  expect(AGY_NO_RESULT).toBe("Shore has no result for this call. It answers a call here only once it has run it.");
});

test("a call Shore did not run is answered by the desk itself: the list of tools, a tool the conversation does not have, or a conversation with no turn", () => {
  const desk = new AgyToolDesk();
  desk.open("s1", [WATER, PRUNE]);
  expect(desk.collect("s1", "list_tools")).toEqual({ text: GUIDE, failed: false });
  expect(desk.collect("s1", "mcp__garden__burn")).toEqual({
    text: "mcp__garden__burn is not a tool Shore gives this conversation. The tools it gives are: mcp__garden__water_plant, mcp__garden__prune", failed: true,
  });
  expect(desk.collect("s9", WATER.name)).toEqual({ text: AGY_NO_TURN, failed: true });
  expect(desk.collect(undefined, WATER.name)).toEqual({ text: AGY_NO_TURN, failed: true });
  expect(desk.collect(7, "list_tools")).toEqual({ text: AGY_NO_TURN, failed: true });
  expect(AGY_NO_TURN).toBe("Shore is not running a turn in this conversation, so it has no tools for it here.");
  desk.leave("s1", WATER.name, { text: "left", failed: false });
  desk.close("s1");
  expect(desk.collect("s1", WATER.name)).toEqual({ text: AGY_NO_TURN, failed: true });
  desk.open("s1", [WATER]);
  expect(desk.collect("s1", WATER.name)).toEqual({ text: AGY_NO_RESULT, failed: true });
  desk.leave("s9", WATER.name, { text: "nowhere", failed: false })();
  expect(desk.collect("s9", WATER.name)).toEqual({ text: AGY_NO_TURN, failed: true });
});

test("a result agy never collected is taken back, with a warning, so that a later call of the same tool does not get it", () => {
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    const desk = new AgyToolDesk();
    desk.open("s1", [WATER]);
    const kept = desk.leave("s1", WATER.name, { text: "kept", failed: false });
    const stale = desk.leave("s1", WATER.name, { text: "stale", failed: false });
    const last = desk.leave("s1", WATER.name, { text: "last", failed: false });
    stale();
    expect(warned.mock.calls).toEqual([["agy: agy did not collect what mcp__garden__water_plant returned, so the model did not see it"]]);
    stale();
    expect(desk.collect("s1", WATER.name)).toEqual({ text: "kept", failed: false });
    kept();
    expect(warned.mock.calls).toHaveLength(1);
    expect(desk.collect("s1", WATER.name)).toEqual({ text: "last", failed: false });
    last();
    expect(warned.mock.calls).toHaveLength(1);
    const only = desk.leave("s1", WATER.name, { text: "only", failed: false });
    only();
    expect(desk.collect("s1", WATER.name)).toEqual({ text: AGY_NO_RESULT, failed: true });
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

test("a tool call that reaches the endpoint is answered with what Shore left for that conversation, and a call from no conversation is an error result", async () => {
  const desk = new AgyToolDesk();
  const handler = agyToolHandler(desk, "tok");
  const url = "http://127.0.0.1:9/tok";
  desk.open("s1", [WATER]);
  desk.leave("s1", WATER.name, { text: "watered the fern", failed: false });
  desk.leave("s1", WATER.name, { text: "no such plant", failed: true });
  expect(await post(handler, url, rpc("tools/call", from("s1", WATER.name)))).toEqual([200, {
    jsonrpc: "2.0", id: 7, result: { content: [{ type: "text", text: "watered the fern" }], isError: false },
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

test("the endpoint listens on this machine alone, at a port of its own and under an address nobody can guess, and agy's configuration names it", async () => {
  const desk = new AgyToolDesk();
  const url = agyToolsUrl(desk, serveAgyTools);
  expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  expect(Number(new URL(url).port)).toBeGreaterThan(1023);
  const answered = await fetch(url, { method: "POST", body: rpc("ping") });
  expect([answered.status, await answered.json()]).toEqual([200, { jsonrpc: "2.0", id: 7, result: {} }]);
  expect((await fetch(new URL("/", url), { method: "POST", body: rpc("ping") })).status).toBe(404);

  const bases: AgyToolHandler[] = [];
  const serve = (handler: AgyToolHandler): string => {
    bases.push(handler);
    return "http://shore.test";
  };
  const first = agyToolsUrl(desk, serve);
  const second = agyToolsUrl(desk, serve);
  expect(first.startsWith("http://shore.test/")).toBe(true);
  expect(second).not.toBe(first);
  expect((await bases[0]?.(new Request(first, { method: "POST", body: rpc("ping") })))?.status).toBe(200);
  expect((await bases[0]?.(new Request(second, { method: "POST", body: rpc("ping") })))?.status).toBe(404);
  expect((await bases[1]?.(new Request(second, { method: "POST", body: rpc("ping") })))?.status).toBe(200);

  expect(agyMcpConfig("http://127.0.0.1:4821/abc")).toBe('{\n  "mcpServers": {\n    "shore": {\n      "url": "http://127.0.0.1:4821/abc"\n    }\n  }\n}\n');
});

test("the endpoint's listener does not keep the daemon running once nothing else does", async () => {
  const module = join(import.meta.dir, "../src/llm/providers/agy_mcp.ts");
  const child = Bun.spawn([process.execPath, "-e", `import { serveAgyTools } from ${JSON.stringify(module)}; console.log(serveAgyTools(async () => new Response()));`], {
    stdout: "pipe", stderr: "ignore", timeout: 8000,
  });
  const [said, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  expect(said).toMatch(/^http:\/\/127\.0\.0\.1:\d{4,5}\n$/);
  expect(code).toBe(0);
}, 15_000);
