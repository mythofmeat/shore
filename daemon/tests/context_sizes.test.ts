import { expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";

import { catalogFromSections, type ResolvedModel } from "../src/config/models.ts";
import { learnedContextSizesPath, readLearnedContextSizes, recordContextSize, withLearnedContextSize } from "../src/llm/context_sizes.ts";
import { shoreLog } from "../src/log.ts";
import { required } from "../src/util/required.ts";
import { testTmp } from "./support/tmp.ts";

const freshCache = (): string => testTmp(`context-sizes-${randomUUID()}`);

function learned(cache: string, text: string): string {
  const path = learnedContextSizesPath(cache, "agy");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}

function said(spy: { mock: { calls: unknown[][] } }): string[] {
  return spy.mock.calls.map(([message]) => String(message));
}

test("the context sizes a provider's models reported are kept in the provider's cache folder and read back model by model, keeping only whole numbers above zero", () => {
  const cache = freshCache();
  expect(learnedContextSizesPath(cache, "agy")).toBe(join(cache, "providers", "agy", "context_sizes.json"));
  learned(cache, JSON.stringify({ version: 1, models: { neon: 1_048_576, one: 1, none: 0, less: -5, part: 1.5, text: "5", missing: null, opus: 1_000_000 } }));
  expect(readLearnedContextSizes(cache, "agy")).toStrictEqual({ neon: 1_048_576, one: 1, opus: 1_000_000 });
  expect(readLearnedContextSizes(cache, "another")).toStrictEqual({});
});

test("no context sizes are known when the file is missing, unreadable, or holds no models", () => {
  const cache = freshCache();
  expect(readLearnedContextSizes(cache, "agy")).toStrictEqual({});
  for (const text of ["{not json", "null", "5", '"models"', '{"version":1}', '{"models":null}', '{"models":7}', '{"models":"neon"}']) {
    learned(cache, text);
    expect(readLearnedContextSizes(cache, "agy")).toStrictEqual({});
  }
});

test("a reported context size is written as version 1 beside what the other models reported, in two-space JSON, and said once", () => {
  const cache = freshCache();
  const info = spyOn(shoreLog, "info").mockImplementation(() => {});
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    recordContextSize(cache, "agy", "neon", 1_048_576);
    const path = learnedContextSizesPath(cache, "agy");
    expect(readFileSync(path, "utf8")).toBe('{\n  "version": 1,\n  "models": {\n    "neon": 1048576\n  }\n}\n');
    recordContextSize(cache, "agy", "opus", 1);
    recordContextSize(cache, "agy", "neon", 1_048_576);
    recordContextSize(cache, "agy", "opus", 1);
    expect(readFileSync(path, "utf8")).toBe('{\n  "version": 1,\n  "models": {\n    "neon": 1048576,\n    "opus": 1\n  }\n}\n');
    recordContextSize(cache, "agy", "opus", 1_000_000);
    expect(readLearnedContextSizes(cache, "agy")).toStrictEqual({ neon: 1_048_576, opus: 1_000_000 });
    expect(said(info)).toEqual([
      "shore: agy/neon reported a context size of 1048576 tokens; Shore uses it from the next turn on",
      "shore: agy/opus reported a context size of 1 tokens; Shore uses it from the next turn on",
      "shore: agy/opus reported a context size of 1000000 tokens; Shore uses it from the next turn on",
    ]);
    expect(warned).not.toHaveBeenCalled();
  } finally {
    info.mockRestore();
    warned.mockRestore();
  }
});

test("what is not a whole number above zero is not written as a context size", () => {
  const cache = freshCache();
  const info = spyOn(shoreLog, "info").mockImplementation(() => {});
  try {
    for (const size of [undefined, null, 0, -1, 1.5, "1048576", Number.NaN, Number.POSITIVE_INFINITY]) recordContextSize(cache, "agy", "neon", size);
    expect(existsSync(learnedContextSizesPath(cache, "agy"))).toBe(false);
    expect(info).not.toHaveBeenCalled();
  } finally {
    info.mockRestore();
  }
});

test("a context size that can't be written is warned about and not said to be in use", () => {
  const cache = freshCache();
  mkdirSync(join(cache, "providers"), { recursive: true });
  writeFileSync(join(cache, "providers", "agy"), "a file where the provider's folder would be");
  const info = spyOn(shoreLog, "info").mockImplementation(() => {});
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    recordContextSize(cache, "agy", "neon", 1_048_576);
    expect(said(warned)).toHaveLength(1);
    expect(said(warned)[0]).toStartWith("shore: could not record the context size of agy/neon: ");
    expect(info).not.toHaveBeenCalled();
    expect(readLearnedContextSizes(cache, "agy")).toStrictEqual({});
  } finally {
    info.mockRestore();
    warned.mockRestore();
  }
});

function chatModel(key: string, settings: Record<string, unknown> = {}): ResolvedModel {
  return required(catalogFromSections({ [key]: settings }).chat.get(key));
}

test("a model given no context size takes the one its provider reported for it, and one given its own size, or with none reported, is left as it is", () => {
  const cache = freshCache();
  learned(cache, JSON.stringify({ version: 1, models: { carbon: 1_048_576, sized: 1_048_576 } }));
  const carbon = chatModel("agy:carbon");
  expect(carbon.maxContextTokens).toBeUndefined();
  expect(withLearnedContextSize(cache, carbon)).toEqual({ ...carbon, maxContextTokens: 1_048_576 });
  const sized = chatModel("agy:sized", { max_context_tokens: 200_000 });
  const neon = chatModel("agy:neon");
  const elsewhere = chatModel("relay:carbon");
  for (const model of [sized, neon, elsewhere]) expect(withLearnedContextSize(cache, model)).toBe(model);
});

test("a size Shore only guessed from a Claude model's name gives way to the one reported for it, and is no longer marked a guess", () => {
  const cache = freshCache();
  const path = learnedContextSizesPath(cache, "claude_agent");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ version: 1, models: { "claude-nova-1": 1_000_000 } }));
  const guessed = chatModel("claude_agent:claude-nova-1");
  expect([guessed.maxContextTokens, guessed.contextWindowGuessed]).toStrictEqual([200_000, true]);
  const { contextWindowGuessed: _guess, ...rest } = guessed;
  expect(withLearnedContextSize(cache, guessed)).toStrictEqual({ ...rest, maxContextTokens: 1_000_000 });
  const unreported = chatModel("claude_agent:claude-nova-2");
  expect(withLearnedContextSize(cache, unreported)).toBe(unreported);
});
