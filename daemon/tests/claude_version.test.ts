import { expect, test } from "bun:test";

import { claudeIsAtLeast, claudeVersion, summarizesTextBeforeTools } from "../src/llm/claude_version.ts";

test("a Claude model's family and version are read from either way of naming it, under any provider's prefix, and a date is not a version", () => {
  expect(claudeVersion("claude-opus-5-5")).toEqual({ family: "opus", major: 5, minor: 5 });
  expect(claudeVersion("anthropic/Claude-Sonnet-5.5")).toEqual({ family: "sonnet", major: 5, minor: 5 });
  expect(claudeVersion("claude-opus-4-20250514")).toEqual({ family: "opus", major: 4, minor: 0 });
  expect(claudeVersion("claude-fable-5")).toEqual({ family: "fable", major: 5, minor: 0 });
  expect(claudeVersion("claude-3-7-sonnet-20250219")).toEqual({ family: "sonnet", major: 3, minor: 7 });
  expect(claudeVersion("claude-4-opus")).toEqual({ family: "opus", major: 4, minor: 0 });
  expect(claudeVersion("gpt-5")).toBeUndefined();
});

test("a version is compared by its major number first", () => {
  const version = { family: "opus", major: 5, minor: 2 };
  expect([[4, 9], [5, 1], [5, 2]].map(([major = 0, minor = 0]) => claudeIsAtLeast(version, [major, minor]))).toEqual([true, true, true]);
  expect([[5, 3], [6, 0]].map(([major = 0, minor = 0]) => claudeIsAtLeast(version, [major, minor]))).toEqual([false, false]);
});

test("the models that summarize text before a tool call are Fable from 5, Mythos from 5.1, and Opus and Sonnet from 5.5", () => {
  const summarize = ["claude-fable-5", "claude-fable-5-2", "claude-mythos-5-1", "claude-opus-5-5", "anthropic/claude-opus-5.5", "claude-sonnet-5-5", "claude-opus-6"];
  const verbatim = ["claude-mythos-5", "claude-opus-5", "claude-opus-4-8", "claude-sonnet-5", "claude-haiku-5-5", "gpt-5", "gemini-4"];
  expect(summarize.filter((model) => !summarizesTextBeforeTools(model))).toEqual([]);
  expect(verbatim.filter((model) => summarizesTextBeforeTools(model))).toEqual([]);
});
