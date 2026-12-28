import { describe, expect, test } from "bun:test";
import { McpRegistry, type McpToolDef } from "../src/tools/mcp_registry.ts";
import { childEnvironment } from "../src/mcp/client.ts";
import { outcomeOf } from "./support/outcome.ts";
import { Texts } from "../src/texts/texts.ts";

function toolDef(server: string, tool: string): McpToolDef {
  return {
    full_name: `mcp__${server}__${tool}`,
    description: `${tool} tool`,
    input_schema: { type: "object" },
    server,
    tool,
    repeatable: false,
  };
}

const registry = McpRegistry.fromTools([
  toolDef("hue", "set_light"),
  toolDef("hue", "get_light"),
  toolDef("alpha", "z"),
  toolDef("alpha", "a"),
  toolDef("multi__part", "tool__name"),
  toolDef("\u{1F3B5}drum", "play"),
  toolDef("\u{FB00}ute", "play"),
  toolDef("hue", "set"),
]);

describe("call routing", () => {
  test("an unknown name is reported, not dispatched", async () => {
    expect(await outcomeOf(registry.call("mcp__nope__x", {}, new Texts()))).toThrow("invalid args: mcp__nope__x: not yet implemented");
  });
});

describe("childEnvironment", () => {
  test("only what MCP servers are commonly given is inherited, never a key", () => {
    const common = { HOME: "/root", LOGNAME: "root", PATH: "/bin", SHELL: "/bin/sh", TERM: "xterm", USER: "root" };
    expect(childEnvironment({}, { ...common, ANTHROPIC_API_KEY: "sk-secret", TAVILY_KEY: "t", LANG: "C" })).toStrictEqual(common);
  });

  test("configured env is added, and wins over what is inherited", () => {
    const env = childEnvironment({ TOKEN: "x", PATH: "/custom" }, { PATH: "/bin", HOME: "/root" });
    expect(env).toEqual({ PATH: "/custom", HOME: "/root", TOKEN: "x" });
  });

  test("an absent PATH or HOME is simply not set", () => {
    expect(childEnvironment({}, {})).toEqual({});
  });
});
