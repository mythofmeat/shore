import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import {
  cachePath,
  describeDiscoveryError,
  discoverAnthropic,
  discoverOpenAiCompatible,
  isStale,
  readCache,
  readCacheSync,
  truncateForLog,
  writeCache,
  type DiscoveredModel,
  type DiscoveryResult,
  type ProviderModelsCache,
} from "../src/llm/discovery.ts";
import { NANOGPT_BASE_URL, NANOGPT_PAID_MODELS_URL, NANOGPT_SUBSCRIPTION_MODELS_URL } from "../src/llm/providers/nanogpt_config.ts";
import { shoreLog } from "../src/log.ts";
import { outcomeOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

afterEach(() => {
  setSystemTime();
});

const AT = "2026-11-12T10:00:00Z";
const BASE = "https://on.example/v1";
const bare = { provider_key: "on", model_id: "m", sdk: "openai", discovered_at: AT };

function cacheHolding(text: string): string {
  const path = cachePath(testTmp(`discovery-${randomUUID()}`), "on");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}

function catalog(fields: Record<string, unknown>): string {
  return JSON.stringify({ version: 2, provider_key: "on", fetched_at: AT, models: [bare], ...fields });
}

function readCatalog(path: string): [ProviderModelsCache | undefined, string[]] {
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    return [readCacheSync(path), warned.mock.calls.map((call) => String(call[0]))];
  } finally {
    warned.mockRestore();
  }
}

function providerAnswering(answers: Record<string, () => Response>): { fetchImpl: typeof fetch; asked: string[] } {
  const asked: string[] = [];
  const fetchImpl = ((input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : input.toString();
    asked.push(url);
    const answer = answers[url];
    return answer === undefined ? Promise.resolve(new Response("no such list", { status: 404 })) : Promise.resolve().then(answer);
  }) as typeof fetch;
  return { fetchImpl, asked };
}

type Discover = (provider: string, baseUrl: string, apiKey: string, fetchImpl: typeof fetch) => Promise<DiscoveryResult<DiscoveredModel[]>>;

async function listing(body: () => Response, discover: Discover = discoverOpenAiCompatible, provider = "on"): Promise<DiscoveryResult<DiscoveredModel[]>> {
  const { fetchImpl } = providerAnswering({ [`${BASE}/models`]: body });
  return await discover(provider, BASE, "key", fetchImpl);
}

async function modelsListed(entries: unknown[], discover: Discover = discoverOpenAiCompatible, provider = "on"): Promise<DiscoveredModel[]> {
  const result = await listing(() => Response.json({ data: entries }), discover, provider);
  if ("err" in result) throw new Error(describeDiscoveryError(result.err));
  return result.ok;
}

function found(entry: { id: string }, fields: Partial<DiscoveredModel>, sdk = "openai"): DiscoveredModel {
  return { provider_key: "on", model_id: entry.id, sdk, base_url: BASE, ...fields, raw_provider_metadata: entry, discovered_at: "2026-11-12T10:00:00+00:00" };
}

test("an error page from a provider is kept to its first 512 bytes as sent, never splitting a character", async () => {
  const errorBody = async (body: string): Promise<unknown> => {
    const result = await listing(() => new Response(body, { status: 502 }));
    return "err" in result && result.err.kind === "http_status" ? result.err.body : result;
  };
  expect(await errorBody(`${"a".repeat(511)}éz`)).toBe(`${"a".repeat(511)}…`);
  expect(truncateForLog(`﻿${"a".repeat(600)}`)).toBe(`﻿${"a".repeat(509)}…`);
  expect(await errorBody(`b${"a".repeat(512)}`)).toBe(`b${"a".repeat(511)}…`);
  expect(await errorBody("a".repeat(512))).toBe("a".repeat(512));
  expect(await errorBody("Bad gateway")).toBe("Bad gateway");
});

test("a version 2 catalog in the cache is read back with everything it says about each model", async () => {
  const full = {
    provider_key: "on", model_id: "vendor/full", display_name: "Full", sdk: "openai", base_url: BASE,
    created_at: 1700000000, owned_by: "vendor", description: "Does it all", context_length: 200000, max_output_tokens: 64000,
    supports_tools: true, supports_images: false, supports_reasoning: true, supports_prompt_cache: false,
    support: { supported_parameters: ["tools"], effort: { supported: true, levels: ["low", "high"] }, thinking: { adaptive: true, enabled: false, disabled: false, between_tools: true } },
    subscription_included: false, subscription_input_multiplier: 2,
    raw_provider_metadata: { id: "vendor/full", subscription: { included: true, inputTokenMultiplier: 0.5 } },
    discovered_at: AT,
  };
  const path = cacheHolding(JSON.stringify({ version: 2, provider_key: "on", fetched_at: AT, base_url: BASE, models: [full, bare] }));
  const expected = { version: 2, provider_key: "on", fetched_at: AT, base_url: BASE, models: [full, bare] };

  expect(readCatalog(path)).toStrictEqual([expected, []]);
  expect(await readCache(path)).toStrictEqual(expected);
  expect(readCatalog(join(dirname(path), "nothing.json"))).toStrictEqual([undefined, []]);
});

test("where a cached model doesn't say whether the subscription covers it, what its provider reported stands in", () => {
  const reported = (raw: unknown): Record<string, unknown> => ({ ...bare, raw_provider_metadata: raw });
  const raws = [
    { subscription: { included: true, inputTokenMultiplier: 0.5 } },
    { subscription: { included: "yes", inputTokenMultiplier: 0 } },
    { subscription: { inputTokenMultiplier: "5" } },
    { subscription: { inputTokenMultiplier: -1 } },
    { subscription: null },
    { id: "m" },
  ];
  const [cache, warnings] = readCatalog(cacheHolding(catalog({ models: [...raws.map(reported), reported(null)] })));

  expect(warnings).toEqual([]);
  expect<unknown>(cache?.models).toStrictEqual([
    { ...reported(raws[0]), subscription_included: true, subscription_input_multiplier: 0.5 },
    ...raws.slice(1).map(reported),
    bare,
  ]);
});

test("what a cached model says it supports is kept only where it is well formed", () => {
  const cases: [unknown, unknown][] = [
    [null, undefined],
    [{}, undefined],
    [{ effort: { supported: true }, thinking: {} }, undefined],
    [{ thinking: null }, undefined],
    [{ thinking: "adaptive" }, undefined],
    [{ supported_parameters: ["tools", 5] }, { supported_parameters: ["tools"] }],
    [{ effort: { supported: true, levels: ["low", "high"] } }, { effort: { supported: true, levels: ["low", "high"] } }],
    [{ effort: { supported: "yes", levels: ["low"] }, thinking: { adaptive: true } }, { thinking: { adaptive: true } }],
    [{ effort: [], thinking: { enabled: false, adaptive: "no" } }, { thinking: { enabled: false } }],
  ];
  const [cache] = readCatalog(cacheHolding(catalog({ models: cases.map(([support]) => ({ ...bare, support })) })));

  expect<unknown>(cache?.models).toStrictEqual(cases.map(([, support]) => (support === undefined ? bare : { ...bare, support })));
});

test("a cache that doesn't hold a catalog this build reads is treated as missing, with one warning saying why", () => {
  const malformed = [
    "{not json", "null", "42", "[]",
    catalog({ version: "2" }), catalog({ version: 1.5 }), catalog({ version: -1 }), catalog({ version: null }),
    catalog({ provider_key: 7 }), catalog({ fetched_at: undefined }), catalog({ models: {} }), catalog({ models: [null] }),
    ...["provider_key", "model_id", "sdk", "discovered_at"].map((field) => catalog({ models: [{ ...bare, [field]: undefined }] })),
  ];
  for (const text of malformed) {
    const path = cacheHolding(text);
    expect(readCatalog(path)).toStrictEqual([undefined, [`Provider cache failed to parse — treating as missing: ${path}`]]);
  }
  for (const version of [0, 3]) {
    const path = cacheHolding(catalog({ version }));
    expect(readCatalog(path)).toStrictEqual([undefined, [`Provider cache version ${String(version)} does not match this build (2) — treating as missing: ${path}`]]);
  }
});

test("a cache that can't be read for any reason but being absent is an error, not a missing catalog", async () => {
  const path = join(testTmp(`discovery-${randomUUID()}`), "models.json");
  mkdirSync(path, { recursive: true });

  expect(() => readCacheSync(path)).toThrow("EISDIR");
  expect(await outcomeOf(readCache(path))).toThrow("EISDIR");
});

test("a catalog is written as two-space indented JSON with its version first, and reads back as written", async () => {
  const path = cachePath(testTmp(`discovery-${randomUUID()}`), "on");
  const cache = { version: 2, provider_key: "on", fetched_at: AT, base_url: BASE, models: [{ ...bare, raw_provider_metadata: { id: "m" } }] };

  await writeCache(path, cache);

  expect((await readFile(path, "utf8")).split("\n").slice(0, 3)).toEqual(["{", '  "version": 2,', '  "provider_key": "on",']);
  expect(readCacheSync(path)).toStrictEqual(cache);
});

test("a catalog goes stale a full day after it was fetched, and one whose fetch time can't be read is always stale", () => {
  const fetched = Date.parse(AT);
  const stale = (fetchedAt: string, now: number): boolean => isStale({ version: 2, provider_key: "on", fetched_at: fetchedAt, models: [] }, now);

  expect([
    stale(AT, fetched),
    stale(AT, fetched + 86_399_999),
    stale(AT, fetched + 86_400_000),
    stale("2026-11-12T12:00:00+02:00", fetched + 1),
    stale(AT, fetched - 1),
    stale("2026-11-12", fetched + 1),
    stale("soon", fetched),
  ]).toEqual([false, false, true, false, true, true, true]);
});

test("a models list that isn't a JSON object holding a data array is refused as unreadable, and one with no data has no models", async () => {
  const refusal = async (body: string): Promise<unknown> => {
    const result = await listing(() => new Response(body));
    return "err" in result ? [result.err, describeDiscoveryError(result.err)] : result;
  };

  expect(await refusal("<html>")).toMatchObject([{ kind: "parse", provider: "on" }, expect.stringMatching(/^provider on: failed to parse models response: SyntaxError: /)]);
  for (const body of ["null", "[]", "42"]) {
    expect(await refusal(body)).toStrictEqual([{ kind: "parse", provider: "on", message: "expected a JSON object" }, "provider on: failed to parse models response: expected a JSON object"]);
  }
  expect(await refusal('{"data":{}}')).toStrictEqual([{ kind: "parse", provider: "on", message: "`data` is not an array" }, "provider on: failed to parse models response: `data` is not an array"]);
  expect(await refusal("{}")).toStrictEqual({ ok: [] });
});

test("a provider that can't be reached or answers with an error says so", async () => {
  const refused = await listing(() => {
    throw new Error("connection refused");
  });
  const failed = await listing(() => new Response("down", { status: 503 }));

  expect([refused, failed]).toStrictEqual([
    { err: { kind: "network", provider: "on", message: "Error: connection refused" } },
    { err: { kind: "http_status", provider: "on", status: 503, body: "down" } },
  ]);
  expect(["err" in refused && describeDiscoveryError(refused.err), "err" in failed && describeDiscoveryError(failed.err)])
    .toEqual(["provider on: network error: Error: connection refused", "provider on: discovery HTTP 503"]);
});

test("each model in a provider's list keeps its name, age, owner, description and limits, and entries without an id are passed over", async () => {
  setSystemTime(new Date(AT));
  const full = { id: "vendor/full", name: "Full", created: 1700000000, owned_by: "vendor", description: "Does it all", context_length: 0, top_provider: { max_completion_tokens: 1000 }, max_completion_tokens: 2000 };
  const dated = { id: "dated", display_name: "Dated", created: 1.5, created_at: "2026-11-12T10:00:00.900Z", context_length: -5, top_provider: {}, max_completion_tokens: 2000 };
  const odd = { id: "odd", name: 7, display_name: "Unused", created: "1700000000", created_at: "2026-11-12", context_length: 1.5, top_provider: null, max_output_tokens: 3000 };
  const plain = { id: "plain", context_length: "5" };

  expect(await modelsListed([null, "named", { id: 5 }, full, dated, odd, plain])).toStrictEqual([
    found(full, { display_name: "Full", created_at: 1700000000, owned_by: "vendor", description: "Does it all", context_length: 0, max_output_tokens: 1000 }),
    found(dated, { display_name: "Dated", created_at: 1794477600, max_output_tokens: 2000 }),
    found(odd, { max_output_tokens: 3000 }),
    found(plain, {}),
  ]);
});

test("what a listed model supports comes from its parameters, then its modalities, then its capabilities", async () => {
  setSystemTime(new Date(AT));
  const params = { id: "params", supported_parameters: ["tools", "include_reasoning", "cache_control", 7], architecture: { input_modalities: ["text", "image"] } };
  const none = { id: "none", supported_parameters: [], architecture: { input_modalities: ["text"] }, capabilities: { tool_calling: true, vision: true, reasoning: true } };
  const capable = { id: "capable", architecture: {}, capabilities: { tool_calling: true, vision: false, reasoning: false } };
  const vague = { id: "vague", architecture: null, capabilities: { tool_calling: "yes" } };
  const odd = { id: "odd", capabilities: "all" };

  expect(await modelsListed([params, none, capable, vague, odd])).toStrictEqual([
    found(params, { supports_tools: true, supports_images: true, supports_reasoning: true, supports_prompt_cache: true, support: { supported_parameters: ["tools", "include_reasoning", "cache_control"] } }),
    found(none, { supports_tools: false, supports_images: false, supports_reasoning: false, supports_prompt_cache: false, support: { supported_parameters: [] } }),
    found(capable, { supports_tools: true, supports_images: false, supports_reasoning: false, support: { effort: { supported: false, levels: [] } } }),
    found(vague, {}),
    found(odd, {}),
  ]);
});

test("the reasoning efforts a listed model offers are the ones it names, leaving out none", async () => {
  setSystemTime(new Date(AT));
  const named = { id: "named", reasoning_efforts: ["none", "low", "high", 3] };
  const one = { id: "one", reasoning_efforts: ["high"] };
  const unnamed = { id: "unnamed", reasoning_efforts: ["none"], capabilities: { reasoning: true } };

  expect(await modelsListed([named, one, unnamed])).toStrictEqual([
    found(named, { support: { effort: { supported: true, levels: ["low", "high"] } } }),
    found(one, { support: { effort: { supported: true, levels: ["high"] } } }),
    found(unnamed, { supports_reasoning: true }),
  ]);
});

test("the efforts and kinds of thinking an Anthropic model offers are the ones its capabilities mark supported", async () => {
  setSystemTime(new Date(AT));
  const mixed = { id: "claude-a", display_name: "Claude A", capabilities: {
    effort: { supported: true, low: { supported: true }, high: { supported: false }, medium: { supported: "yes" }, max: null, xhigh: [], minimal: true },
    thinking: { supported: true, types: { adaptive: { supported: true }, enabled: { supported: false }, disabled: { supported: false }, between_tools: { supported: true }, sometimes: { supported: true } } },
  } };
  const unthinking = { id: "claude-b", capabilities: { effort: { low: { supported: true } }, thinking: { supported: false } } };
  const effortless = { id: "claude-c", capabilities: { effort: { supported: false }, thinking: { types: null } } };
  const unsaid = { id: "claude-d", capabilities: { effort: null, thinking: null } };
  const adaptive = { id: "claude-e", capabilities: { effort: [], thinking: { types: { adaptive: { supported: true } } } } };
  const enabled = { id: "claude-f", capabilities: { thinking: { types: { enabled: { supported: true } } } } };
  const plain = { id: "claude-g" };

  expect(await modelsListed([mixed, unthinking, effortless, unsaid, adaptive, enabled, plain], discoverAnthropic)).toStrictEqual([
    found(mixed, { display_name: "Claude A", support: { effort: { supported: true, levels: ["low"] }, thinking: { adaptive: true, enabled: false, disabled: false, between_tools: true } } }, "anthropic"),
    found(unthinking, { support: { effort: { supported: true, levels: ["low"] }, thinking: { adaptive: false, enabled: false, disabled: false, between_tools: false } } }, "anthropic"),
    found(effortless, { support: { effort: { supported: false, levels: [] } } }, "anthropic"),
    found(unsaid, {}, "anthropic"),
    found(adaptive, { support: { thinking: { adaptive: true } } }, "anthropic"),
    found(enabled, { support: { thinking: { enabled: true } } }, "anthropic"),
    found(plain, {}, "anthropic"),
  ]);
});

test("an opencode-go model is spoken to the anthropic way when it is a Qwen or MiniMax one, and every other provider's models the way the provider speaks", async () => {
  const ids = ["qwen3-coder", "MiniMax-M2", "vendor/qwen-x", "glm-4.6", "minimax/kimi"].map((id) => ({ id }));
  const sdks = async (provider: string, discover: Discover = discoverOpenAiCompatible): Promise<string[]> => (await modelsListed(ids, discover, provider)).map((model) => model.sdk);

  expect(await sdks("opencode-go")).toEqual(["anthropic", "anthropic", "anthropic", "openai", "openai"]);
  expect(await sdks("on")).toEqual(["openai", "openai", "openai", "openai", "openai"]);
  expect(await sdks("on", discoverAnthropic)).toEqual(["anthropic", "anthropic", "anthropic", "anthropic", "anthropic"]);
});

test("NanoGPT's models are its subscription list joined with its paid list, and only the ones on the subscription list alone are covered by it", async () => {
  const { fetchImpl, asked } = providerAnswering({
    [NANOGPT_SUBSCRIPTION_MODELS_URL]: () => Response.json({ data: [{ id: "covered", subscription: { inputTokenMultiplier: 0.5 } }, { id: "both", name: "As covered" }] }),
    [NANOGPT_PAID_MODELS_URL]: () => Response.json({ data: [{ id: "both", name: "As paid" }, { id: "paid" }] }),
  });

  const result = await discoverOpenAiCompatible("nanogpt", NANOGPT_BASE_URL, "key", fetchImpl);

  expect(asked).toEqual([NANOGPT_SUBSCRIPTION_MODELS_URL, NANOGPT_PAID_MODELS_URL]);
  expect("ok" in result ? result.ok.map((model) => [model.model_id, model.display_name, model.subscription_included, model.subscription_input_multiplier]) : result).toStrictEqual([
    ["covered", undefined, true, 0.5],
    ["both", "As covered", false, undefined],
    ["paid", undefined, false, undefined],
  ]);
});

test("when either of NanoGPT's lists can't be fetched, its models can't be found and the failure says why", async () => {
  for (const [failing, expectedAsks] of [[NANOGPT_SUBSCRIPTION_MODELS_URL, 1], [NANOGPT_PAID_MODELS_URL, 2]] as const) {
    const { fetchImpl, asked } = providerAnswering({
      [NANOGPT_SUBSCRIPTION_MODELS_URL]: () => Response.json({ data: [{ id: "covered" }] }),
      [NANOGPT_PAID_MODELS_URL]: () => Response.json({ data: [{ id: "paid" }] }),
      [failing]: () => new Response("down", { status: 503 }),
    });

    expect(await discoverOpenAiCompatible("nanogpt", NANOGPT_BASE_URL, "key", fetchImpl)).toStrictEqual({ err: { kind: "http_status", provider: "nanogpt", status: 503, body: "down" } });
    expect(asked).toHaveLength(expectedAsks);
  }
});
