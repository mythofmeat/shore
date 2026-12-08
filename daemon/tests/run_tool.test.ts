import { expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { runTool, toolRunImages, type RunToolContext } from "../src/commands/run_tool.ts";
import { loadConfig } from "../src/config/loader.ts";
import type { ToolContextDeps } from "../src/handler/tool_context.ts";
import type { ServerMessage } from "../src/protocol/server.ts";
import { outcomeOf, rejectionOf } from "./support/outcome.ts";
import { transparentPng } from "./support/test_images.ts";
import { testTmp } from "./support/tmp.ts";

const ECHO = { tool: "bash", input: { command: "echo lit" } };

async function world(tools: RunToolContext["tools"] = () => ({})): Promise<{ ctx: RunToolContext; emitted: ServerMessage[] }> {
  const root = await mkdtemp(testTmp("shore-run-tool-"));
  await writeFile(join(root, "config.toml"), "");
  const loaded = loadConfig(join(root, "config.toml"), { env: { SHORE_CONFIG_DIR: root }, onWarn: () => {} });
  const config = { ...loaded, dirs: { ...loaded.dirs, data: join(root, "data"), cache: join(root, "cache") } };
  const emitted: ServerMessage[] = [];
  return {
    ctx: { config, dataDir: config.dirs.data, tools, mcpTools: () => [], emit: (message) => { emitted.push(message); } },
    emitted,
  };
}

test("a tool run reports what the tool said, whether it worked, and the raw output only when asked, with no pictures when it sent none", async () => {
  const { ctx, emitted } = await world();
  const report = await runTool("ada", ctx, ECHO);
  expect(report).toStrictEqual({
    tool: "bash", character: "ada", kind: "builtin", enabled: false, input: ECHO.input, ok: true, rejected: false,
    duration_ms: report.duration_ms, output: report.output, truncated: false, result_chars: Array.from(report.output).length, raw: null,
  });
  expect(report.output).toEndWith("\nlit");
  expect(emitted.map((frame) => frame.type)).toEqual(["tool_call", "tool_result"]);
  expect((await runTool("ada", ctx, { ...ECHO, raw: true })).raw).toBe(report.output);
});

test("a call its tool's schema refuses is reported as refused, not run, and not cut", async () => {
  const { ctx } = await world();
  const report = await runTool("ada", ctx, { tool: "read" });
  expect([report.ok, report.rejected, report.truncated, report.result_chars]).toEqual([false, true, false, Array.from(report.output).length]);
  expect(report.output).toContain("`file_path`");
});

test("the pictures sent while a tool runs are reported with it, and every frame is passed on", async () => {
  const { ctx, emitted } = await world((_character, turn): ToolContextDeps => {
    turn.send({ type: "send_image", path: "/media/lamp.png", caption: "the lamp", data: "QUJD" });
    turn.send({ type: "stream_end", text: "" } as unknown as ServerMessage);
    return {};
  });
  const report = await runTool("ada", ctx, ECHO);
  expect([report.kind, report.ok]).toEqual(["builtin", true]);
  expect(report.images).toEqual([{ path: "/media/lamp.png", caption: "the lamp", data: "QUJD" }]);
  expect(emitted.map((frame) => frame.type)).toEqual(["send_image", "stream_end", "tool_call", "tool_result"]);
});

test("a picture the tool returns is reported with it", async () => {
  const { ctx } = await world();
  const workspace = join(ctx.config.dirs.config, "characters", "ada", "workspace");
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, "lamp.png"), transparentPng(4, 4));
  const report = await runTool("ada", ctx, { tool: "read", input: { file_path: "lamp.png" } });
  expect(report.images?.map((image) => [image.path, image.data])).toEqual([[join(workspace, "lamp.png"), transparentPng(4, 4).toString("base64")]]);
});

test("a run whose turn is cancelled before it starts, or while its tools are set up, never calls the tool", async () => {
  let setUp = 0;
  const before = await world(() => { setUp += 1; return {}; });
  const cancelled = new AbortController();
  cancelled.abort();
  expect(await outcomeOf(runTool("ada", { ...before.ctx, signal: cancelled.signal }, ECHO))).toThrow();
  expect([setUp, before.emitted.length]).toEqual([0, 0]);

  const during = new AbortController();
  const midway = await world(() => { during.abort(); return {}; });
  expect(await outcomeOf(runTool("ada", { ...midway.ctx, signal: during.signal }, ECHO))).toThrow();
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
    expect(await refused(runTool("ada", ctx, { tool: "bash", input: input as unknown as Record<string, unknown> }))).toBe("run_tool `input` must be a JSON object");
  }
  expect(await refused(runTool("ada", ctx, { ...ECHO, pairs: "x" as unknown as Record<string, string> }))).toBe("run_tool `pairs` must be an object of strings");
  expect(await refused(runTool("ada", ctx, { ...ECHO, pairs: { n: 5 } as unknown as Record<string, string> }))).toBe("run_tool `pairs.n` must be a string");
});

test("a tool that doesn't exist is refused, naming the built-in or MCP tools there are, or saying no MCP tool is connected", async () => {
  const { ctx } = await world();
  expect(await refused(runTool("ada", ctx, { tool: "nope" }))).toStartWith("There is no tool named 'nope'. Built-in tools: ");
  expect(await refused(runTool("ada", ctx, { tool: "ask_scout" }))).toEndWith(". MCP tools are called as mcp__<server>__<tool>.");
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

test("a picture a tool returns keeps the caption and the data it was sent with, and one that was never sent has neither", () => {
  expect(toolRunImages([
    { type: "send_image", path: "/media/lamp.png", caption: "the lamp" },
    { type: "tool_call", tool_id: "n1", tool_name: "read", input: { file_path: "lamp.png" } },
    { type: "tool_result", tool_id: "n1", tool_name: "read", output: "", is_error: false, images: [{ path: "/media/lamp.png", data: "QUJD" }, { path: "/media/boat.png" }] },
  ])).toEqual([{ path: "/media/lamp.png", caption: "the lamp", data: "QUJD" }, { path: "/media/boat.png", caption: null, data: null }]);
});
