import { expect, test } from "bun:test";

import { HARNESS_TOOLS, harnessToolsOf, isHarness, servedByShore } from "../src/llm/harness.ts";
import { SDK_VARIANTS, type ToolDefinition } from "../src/llm/types.ts";

function tool(name: string): ToolDefinition {
  return { name, description: name, input_schema: { type: "object" } };
}

test("claude_agent and agy are the harnesses: each runs a character's shell and file reader with tools of its own, and no other provider does", () => {
  expect(SDK_VARIANTS.filter(isHarness)).toEqual(["claude_agent", "agy"]);
  expect([...(HARNESS_TOOLS.claude_agent ?? [])]).toEqual([["bash", "Bash"], ["read", "Read"]]);
  expect([...(HARNESS_TOOLS.agy ?? [])]).toEqual([["bash", "run_command"], ["read", "read_file"]]);
  expect(Object.keys(HARNESS_TOOLS)).toEqual(["claude_agent", "agy"]);
});

test("of the tools a character is offered, a harness runs the ones it has a tool of its own for, under its own names, and Shore serves the rest", () => {
  const own = new Map([["bash", "run_command"], ["read", "read_file"]]);
  const offered = [tool("mcp__garden__water"), tool("read"), tool("bash"), tool("mcp__garden__prune")];
  expect(harnessToolsOf(own, offered)).toEqual(["read_file", "run_command"]);
  expect(servedByShore(own, offered)).toEqual([tool("mcp__garden__water"), tool("mcp__garden__prune")]);
  expect(harnessToolsOf(own, [tool("read")])).toEqual(["read_file"]);
  expect(servedByShore(own, [tool("read")])).toEqual([]);
  const shores: ToolDefinition = { ...tool("bash"), shore_runs: true };
  expect(harnessToolsOf(own, [tool("read"), shores])).toEqual(["read_file"]);
  expect(servedByShore(own, [tool("read"), shores])).toEqual([shores]);
  expect(harnessToolsOf(new Map(), offered)).toEqual([]);
  expect(servedByShore(new Map(), offered)).toEqual(offered);
});
