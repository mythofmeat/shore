import { expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";

import { effectiveCacheTtl, keepaliveTtlWarning } from "../src/llm/cache_capability.ts";
import { shoreLog } from "../src/log.ts";

type CacheCapability = typeof import("../src/llm/cache_capability.ts");

async function freshCacheCapability(): Promise<CacheCapability> {
  return await import(`../src/llm/cache_capability.ts?${randomUUID()}`) as CacheCapability;
}

function warned<T>(run: () => T): [T, string[]] {
  const warn = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    return [run(), warn.mock.calls.map((call) => String(call[0]))];
  } finally {
    warn.mockRestore();
  }
}

const UNCACHED = (sdk: string): string =>
  `shore: no cache_ttl is set for sdk ${sdk}, which does support prompt caching; requests will carry no cache breakpoints and pay full input price on every turn. Set cache_ttl on the model or on the provider's defaults to turn caching on`;

test("a model that could cache but has no cache TTL sends none, and warns once per sdk that every turn pays full price", async () => {
  const fresh = await freshCacheCapability();

  expect(warned(() => [
    fresh.effectiveCacheTtl("anthropic", ""),
    fresh.effectiveCacheTtl("anthropic", ""),
    fresh.effectiveCacheTtl("gemini", ""),
    fresh.effectiveCacheTtl("nanogpt", "", "openai/gpt-5"),
    fresh.effectiveCacheTtl("nanogpt", "", "anthropic/claude-sonnet-4.5"),
  ])).toEqual([["", "", "", "", ""], [UNCACHED("anthropic"), UNCACHED("nanogpt")]]);
});

test("a cache TTL is sent only where the model can carry one, and one asked for elsewhere is dropped with a warning", () => {
  expect(warned(() => [
    effectiveCacheTtl("anthropic", "1h"),
    effectiveCacheTtl("nanogpt", "5m", "anthropic/claude-sonnet-4.5"),
    effectiveCacheTtl("nanogpt", "5m"),
    effectiveCacheTtl("nanogpt", "5m", "openai/gpt-5"),
    effectiveCacheTtl("gemini", "1h"),
  ])).toEqual([["1h", "5m", "5m", "", ""], [
    "shore: cache_ttl=5m was requested for sdk nanogpt model openai/gpt-5, which has no prompt-cache control to carry it; no cache hint is being sent",
    "shore: cache_ttl=1h was requested for sdk gemini, which has no prompt-cache control to carry it; no cache hint is being sent",
  ]]);
});

test("a keepalive no shorter than the model's cache TTL is warned about, and a shorter one or a model with no TTL is not", () => {
  const late = (tier: string): string => `cache_keepalive is not shorter than this model's ${tier} cache TTL, so each ping will land after the cache has already expired`;

  expect([
    keepaliveTtlWarning("anthropic", "claude-sonnet-4.5", "5m", 299_999),
    keepaliveTtlWarning("anthropic", "claude-sonnet-4.5", "5m", 300_000),
    keepaliveTtlWarning("claude_agent", "opus", "1h", 3_599_999),
    keepaliveTtlWarning("claude_agent", "opus", "1h", 3_600_000),
    keepaliveTtlWarning("anthropic", "claude-sonnet-4.5", undefined, 3_600_000),
    keepaliveTtlWarning("openai", "gpt-5", "5m", 3_600_000),
  ]).toStrictEqual([undefined, late("5m"), undefined, late("1h"), undefined, undefined]);
});
