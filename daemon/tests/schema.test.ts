import { describe, expect, test } from "bun:test";

import { configSchema, findSchemaEntry } from "../src/config/schema.ts";

const entries = configSchema({ instancesAt: () => [] });
const row = (key: string) => entries.find((candidate) => candidate.key === key);

describe("the list of settings", () => {
  test("holds the settings under any name a section or a map takes, under each name in use that isn't a setting of its own, and under each place in a list of tables", () => {
    const keys = configSchema({ instancesAt: (key) => key === "tools" ? ["bash", "enabled"] : key === "mcp" ? ["search"] : [] }).map((entry) => entry.key);
    const listed = ['tools."<name>".timeout', "tools.bash.timeout", "tools.enabled.timeout", 'mcp."<name>".env."<name>"', "mcp.search.command", 'budgets."<index>".cost_usd', 'tools.enabled."<index>"', 'tools.enabled."<name>"'];
    expect(listed.map((key) => keys.includes(key))).toEqual([true, true, false, true, true, true, false, false]);
  });

  test("offers true and false for a yes-or-no setting and a few examples for a duration", () => {
    expect([row("compaction.enabled")?.values, row("chat.retry_backoff")?.values]).toEqual([["true", "false"], ["0s", "30s", "5m", "1h", "12h", "7d"]]);
  });

  test("says an image setting for one kind of image overrides the one for every image, apart from those only workspace images have", () => {
    const own = (leaf: string) => row(`images.${leaf}`)?.description ?? "";
    expect(["images.quality", "images.upload.quality", "images.mcp.format", "images.read.max_tokens", "images.read.tell_model", "images.read.allow_original"].map((key) => row(key)?.description)).toEqual([
      own("quality"),
      `${own("quality")} Overrides images.quality for images a user sends.`,
      `${own("format")} Overrides images.format for images in MCP tool results.`,
      `${own("max_tokens")} Overrides images.max_tokens for workspace images the model reads, including images in Markdown.`,
      "Tell the model when a workspace image it reads was reduced, with the original and sent size, format and token cost.",
      "Let the model read a workspace image with original: true, at the full resolution its model accepts. Not on agy, which gives the model no image over 9,000 bytes, so there the result doesn't offer it and such a read is reduced like any other.",
    ]);
  });

  test("gives a fraction's unit to a list of fractions and to a limit fraction", () => {
    expect(["plan_limits.five_hour.limit_fraction", "plan_limits.five_hour.warn_fractions", "plan_limits.five_hour.limit_action"].map((key) => row(key)?.units)).toEqual(["fraction", "fraction", undefined]);
  });
});

describe("finding a setting", () => {
  test("a place in a list is a whole number, a model is named provider:model_id, and any other part must match", () => {
    expect(["providers.x.keys.0.name", "providers.x.keys.a.name", 'chat."anthropic:claude-x".temperature', "chat.claude.temperature", "daemon.5", 'daemon."a:b"'].map((key) => findSchemaEntry(entries, key)?.type)).toEqual([
      "string", undefined, "number", undefined, undefined, undefined,
    ]);
  });
});
