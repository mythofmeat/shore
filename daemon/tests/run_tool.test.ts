import { expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { runTool, type RunToolContext } from "../src/commands/run_tool.ts";
import { loadConfig } from "../src/config/loader.ts";
import type { ToolContextDeps } from "../src/handler/tool_context.ts";
import type { ServerMessage } from "../src/protocol/ServerMessage.ts";
import { outcomeOf, rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

async function world(tools: RunToolContext["tools"] = () => ({})): Promise<{ ctx: RunToolContext; emitted: ServerMessage[] }> {
  const root = await mkdtemp(testTmp("shore-run-tool-"));
  await writeFile(join(root, "config.toml"), '[subagents.scout]\ndescription = "looks"\nprompt = "look"\n');
  const loaded = loadConfig(join(root, "config.toml"), { env: { SHORE_CONFIG_DIR: root }, onWarn: () => {} });
  const config = { ...loaded, dirs: { ...loaded.dirs, data: join(root, "data"), cache: join(root, "cache") } };
  const emitted: ServerMessage[] = [];
  return {
    ctx: { config, dataDir: config.dirs.data, conversation: [], tools, mcpTools: () => [], toolUseId: () => "root", emit: (message) => { emitted.push(message); } },
    emitted,
  };
}

test("a tool run reports what the tool said, whether it worked, and the raw output only when asked, with no pictures when it sent none", async () => {
  const { ctx, emitted } = await world();
  const report = await runTool("ada", ctx, { tool: "guide" });
  expect(report).toStrictEqual({
    tool: "guide", character: "ada", kind: "builtin", enabled: false, input: {}, ok: true, rejected: false,
    duration_ms: report.duration_ms, output: report.output, truncated: false, result_chars: Array.from(report.output).length, raw: null, calls: [],
  });
  expect(report.output).toContain("guide");
  expect(emitted.map((frame) => frame.type)).toEqual(["tool_call", "tool_result"]);
  expect((await runTool("ada", ctx, { tool: "guide", raw: true })).raw).toBe(report.output);
});

test("a call its tool's schema refuses is reported as refused, not run, and not cut", async () => {
  const { ctx } = await world();
  const report = await runTool("ada", ctx, { tool: "read" });
  expect([report.ok, report.rejected, report.truncated, report.result_chars]).toEqual([false, true, false, Array.from(report.output).length]);
  expect(report.output).toContain("`file_path`");
});

test("what a sub-agent does on the way is reported as its calls and the pictures it sent, and every frame is passed on", async () => {
  const asked: string[] = [];
  const { ctx, emitted } = await world((_character, turn): ToolContextDeps => ({
    runSubagent: () => async (name, query) => {
      asked.push(`${name}: ${query}`);
      turn.send({ type: "tool_call", tool_id: "n1", tool_name: "read", input: { file_path: "SOUL.md" }, subagent: "scout" });
      turn.send({ type: "tool_result", tool_id: "n1", tool_name: "read", output: "no such file", is_error: true, subagent: "scout" });
      turn.send({ type: "send_image", path: "/media/lamp.png", caption: "the lamp", data: "QUJD", subagent: "scout" });
      turn.send({ type: "stream_end", text: "" } as unknown as ServerMessage);
      return "found nothing";
    },
  }));
  const report = await runTool("ada", ctx, { tool: "ask_scout", input: { query: "where is the soul?" } });
  expect(asked).toEqual(["scout: where is the soul?"]);
  expect([report.kind, report.ok, report.output]).toEqual(["subagent", true, "found nothing"]);
  expect(report.calls).toEqual([{ tool: "read", subagent: "scout", ok: false, input: '{"file_path":"SOUL.md"}', output: "no such file" }]);
  expect(report.images).toEqual([{ path: "/media/lamp.png", caption: "the lamp", data: "QUJD" }]);
  expect(emitted.map((frame) => frame.type)).toEqual(["tool_call", "tool_call", "tool_result", "send_image", "stream_end", "tool_result"]);
});

test("a run whose turn is cancelled before it starts, or while its tools are set up, never calls the tool", async () => {
  let setUp = 0;
  const before = await world(() => { setUp += 1; return {}; });
  const cancelled = new AbortController();
  cancelled.abort();
  expect(await outcomeOf(runTool("ada", { ...before.ctx, signal: cancelled.signal }, { tool: "guide" }))).toThrow();
  expect([setUp, before.emitted.length]).toEqual([0, 0]);

  const during = new AbortController();
  const midway = await world(() => { during.abort(); return {}; });
  expect(await outcomeOf(runTool("ada", { ...midway.ctx, signal: during.signal }, { tool: "guide" }))).toThrow();
  expect(midway.emitted).toEqual([]);
});

const KIT = [
  { full_name: "mcp__kit__plain", input_schema: { type: "object", properties: {} } },
  {
    full_name: "mcp__kit__all",
    input_schema: {
      type: "object",
      properties: { n: { type: "number" }, i: { type: "integer" }, on: { type: "boolean" }, off: { type: "boolean" }, list: { type: "array" }, obj: { type: "object" }, s: { type: "string" }, loose: {} },
    },
  },
];

async function refused(run: Promise<unknown>): Promise<string> {
  const error = await rejectionOf(run);
  return error instanceof Error ? error.message : String(error);
}

test("a run needs a tool's name, an input that is an object, and pairs that are text", async () => {
  const { ctx } = await world();
  expect(await refused(runTool("ada", ctx, {} as { tool: string }))).toBe("run_tool needs a `tool` name");
  expect(await refused(runTool("ada", ctx, { tool: "  " }))).toBe("run_tool needs a `tool` name");
  for (const input of [[1], "x", null]) {
    expect(await refused(runTool("ada", ctx, { tool: "guide", input: input as unknown as Record<string, unknown> }))).toBe("run_tool `input` must be a JSON object");
  }
  expect(await refused(runTool("ada", ctx, { tool: "guide", pairs: "x" as unknown as Record<string, string> }))).toBe("run_tool `pairs` must be an object of strings");
  expect(await refused(runTool("ada", ctx, { tool: "guide", pairs: { n: 5 } as unknown as Record<string, string> }))).toBe("run_tool `pairs.n` must be a string");
});

test("a tool that doesn't exist is refused, naming the sub-agents or MCP tools there are, or saying there are none", async () => {
  const { ctx } = await world();
  expect(await refused(runTool("ada", ctx, { tool: "nope" }))).toStartWith("There is no tool named 'nope'. Built-in tools: ");
  expect(await refused(runTool("ada", ctx, { tool: "ask_ghost" }))).toBe("There is no subagent named 'ghost'. Configured: scout");
  expect(await refused(runTool("ada", ctx, { tool: "mcp__kit__gone" }))).toBe("No MCP tools are connected, so mcp__kit__gone does not exist");
  expect(await refused(runTool("ada", { ...ctx, mcpTools: () => KIT.slice(0, 1) }, { tool: "mcp__kit__gone" }))).toBe("There is no MCP tool named 'mcp__kit__gone'. Connected: mcp__kit__plain");
});

test("pairs are read as what the tool's schema says each field takes, on top of the input", async () => {
  const { ctx } = await world();
  const kit = { ...ctx, mcpTools: () => KIT };
  const report = await runTool("ada", kit, {
    tool: "mcp__kit__all",
    input: { kept: 1, s: "replaced" },
    pairs: { n: "2.5", i: " 3 ", on: "Yes", off: "OFF", list: "[1,2]", obj: '{"a":1}', s: "text", loose: "7", extra: "8" },
  });
  expect([report.kind, report.input]).toStrictEqual(["mcp", { kept: 1, s: "text", n: 2.5, i: 3, on: true, off: false, list: [1, 2], obj: { a: 1 }, loose: "7", extra: "8" }]);
  for (const on of ["true", "on", "1"]) expect((await runTool("ada", kit, { tool: "mcp__kit__all", pairs: { on } })).input).toStrictEqual({ on: true });
  for (const off of ["false", "no", "0"]) expect((await runTool("ada", kit, { tool: "mcp__kit__all", pairs: { off } })).input).toStrictEqual({ off: false });
});

test("a pair that doesn't read as its field's type is refused, saying what it takes", async () => {
  const { ctx } = await world();
  const kit = { ...ctx, mcpTools: () => KIT };
  const pair = async (key: string, value: string) => await refused(runTool("ada", kit, { tool: "mcp__kit__all", pairs: { [key]: value } }));
  for (const value of ["", " ", "abc"]) expect(await pair("n", value)).toBe(`\`n\` takes a number, and '${value}' is not one`);
  expect(await pair("on", "maybe")).toBe("`on` takes true or false, and 'maybe' is neither");
  expect(await pair("list", "[1,")).toBe("`list` takes a JSON array; '[1,' did not parse. Pass the whole payload with --json instead.");
});

test("a sub-agent's calls are cut to a short summary unless the raw output was asked for, a call with no result yet counts as working, and a picture its tools return keeps the caption it was sent with", async () => {
  const long = "a".repeat(700);
  const { ctx } = await world((_character, turn): ToolContextDeps => ({
    runSubagent: () => async () => {
      turn.send({ type: "send_image", path: "/media/lamp.png", caption: "the lamp", subagent: "scout" });
      turn.send({ type: "tool_call", tool_id: "n1", tool_name: "read", input: { file_path: long }, subagent: "scout" });
      turn.send({ type: "tool_result", tool_id: "n1", tool_name: "read", output: long, is_error: false, subagent: "scout", images: [{ path: "/media/lamp.png", data: "QUJD" }, { path: "/media/boat.png" }] });
      turn.send({ type: "tool_call", tool_id: "n2", tool_name: "bash", input: { command: "ls" }, subagent: "scout" });
      return "done";
    },
  }));
  const clipped = await runTool("ada", ctx, { tool: "ask_scout", input: { query: "look" } });
  expect(clipped.calls).toEqual([
    { tool: "read", subagent: "scout", ok: true, input: `${`{"file_path":"${long}"}`.slice(0, 600)}…`, output: `${"a".repeat(600)}…` },
    { tool: "bash", subagent: "scout", ok: true, input: '{"command":"ls"}', output: "" },
  ]);
  expect(clipped.images).toEqual([{ path: "/media/lamp.png", caption: "the lamp", data: "QUJD" }, { path: "/media/boat.png", caption: null, data: null }]);
  const raw = await runTool("ada", ctx, { tool: "ask_scout", input: { query: "look" }, raw: true });
  expect(raw.calls[0]?.output).toBe(long);
});
