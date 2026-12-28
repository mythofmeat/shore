import { afterAll, expect, jest, setSystemTime, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { CommandError } from "../src/commands/errors.ts";
import { listProviderModels, refreshAllProviderModels, refreshOne, refreshProviderModels, reportedNanoGptSubscription } from "../src/commands/providers.ts";
import { loadConfig, type LoadedConfig } from "../src/config/loader.ts";
import { refreshPass, startAutoDiscovery } from "../src/daemon/auto_discovery.ts";
import { configureClaudePlanLimits } from "../src/ledger/plan_limits.ts";
import { isSubscriptionCall, setNanoGptSubscription } from "../src/ledger/store.ts";
import { recordContextSize } from "../src/llm/context_sizes.ts";
import { CACHE_VERSION, cachePath, readCacheSync, writeCache } from "../src/llm/discovery.ts";
import { recordImageRejection } from "../src/llm/image_support.ts";
import { AgyConnection } from "../src/llm/providers/agy_connection.ts";
import type { ClaudeAgentModelQuery } from "../src/llm/providers/claude_agent_models.ts";
import { shoreLog } from "../src/log.ts";
import { fakeAcp, type FakeAcpScript } from "../src/testing/fake_acp_agent.ts";
import { agyOnPath, noAgyRuns, noAgyServe } from "./support/agy.ts";
import { restoreTestEnv, setTestEnv, unsetTestEnv } from "./support/env.ts";
import { outcomeOf, rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

afterAll(() => {
  restoreTestEnv();
  configureClaudePlanLimits();
  setNanoGptSubscription([], undefined);
});

const KEY_ENV = "SHORE_TEST_PROVIDER_MODELS_KEY";

type Answer = (url: URL) => Response | Promise<Response>;

const roster: Answer = () => Response.json({ data: [{ id: "fresh-a" }, { id: "fresh-b" }] });

async function world(toml: string[], answer: Answer = roster): Promise<{ config: LoadedConfig; fetchImpl: typeof fetch; asked: string[]; requests: string[]; found: (provider: string) => string[] | undefined }> {
  setTestEnv(KEY_ENV, "fixture-key");
  const root = await mkdtemp(testTmp("shore-provider-models-"));
  await writeFile(join(root, "config.toml"), `${toml.join("\n")}\n`);
  const config = loadConfig(join(root, "config.toml"), {
    env: { SHORE_CONFIG_DIR: root, XDG_DATA_HOME: join(root, "data"), XDG_CACHE_HOME: join(root, "cache"), XDG_RUNTIME_DIR: join(root, "run") },
    onWarn: () => {},
  });
  const asked: string[] = [];
  const requests: string[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    const headers = new Headers(init?.headers);
    asked.push(url.host);
    requests.push([url.toString(), ...["authorization", "x-api-key", "x-goog-api-key"].flatMap((name) => (headers.has(name) ? [`${name}: ${String(headers.get(name))}`] : []))].join(" "));
    return await answer(url);
  }) as typeof fetch;
  return { config, fetchImpl, asked, requests, found: (provider) => readCacheSync(cachePath(config.dirs.cache, provider))?.models.map((model) => model.model_id) };
}

function fakeAgy(script: FakeAcpScript = {}): AgyConnection {
  const fake = fakeAcp(script);
  const root = testTmp("shore-provider-models-agy-");
  return new AgyConnection({ agy: agyOnPath, run: noAgyRuns, serve: noAgyServe, start: fake.start, root: () => root, env: () => ({}) });
}

async function remembered(config: LoadedConfig, provider: string, ids: string[], fetchedAt: string): Promise<void> {
  await writeCache(cachePath(config.dirs.cache, provider), {
    version: CACHE_VERSION, provider_key: provider, fetched_at: fetchedAt,
    models: ids.map((id) => ({ provider_key: provider, model_id: id, sdk: "openai", discovered_at: fetchedAt })),
  });
}

const PROVIDERS = [
  "[providers.on]", 'base_url = "https://on.example/v1"', `api_key_env = "${KEY_ENV}"`, "discover = true", 'ignore_models = ["tucked-*"]',
  "[providers.off]", 'base_url = "https://off.example/v1"', `api_key_env = "${KEY_ENV}"`,
  "[providers.resting]", 'base_url = "https://resting.example/v1"', `api_key_env = "${KEY_ENV}"`, "discover = true", "enabled = false",
  '[chat."written:model-w"]', "max_output_tokens = 100",
];

test("a provider's models are fetched only while its discover is on: asking for one that is off is refused, and refreshing them all skips it", async () => {
  const w = await world(PROVIDERS);
  const fetched = await refreshOne(w.config, w.config.dirs.cache, "on", w.fetchImpl);
  expect([fetched.cache.models.map((model) => model.model_id), w.found("on")]).toEqual([["fresh-a", "fresh-b"], ["fresh-a", "fresh-b"]]);
  expect(await outcomeOf(refreshOne(w.config, w.config.dirs.cache, "off", w.fetchImpl))).toThrow('provider "off" has discovery disabled');
  expect(await outcomeOf(refreshOne(w.config, w.config.dirs.cache, "resting", w.fetchImpl))).toThrow('provider "resting" is disabled');

  w.asked.length = 0;
  const all = await refreshAllProviderModels({ config: w.config, fetchImpl: w.fetchImpl });
  expect(all.results.map((result) => [result.provider, result.ok, result.ok ? result.model_count : result.error])).toEqual([["on", true, 2]]);
  expect(all.skipped).toEqual([{ provider: "off", reason: "discovery disabled" }, { provider: "resting", reason: "disabled" }]);
  expect([w.asked, w.found("off"), w.found("resting")]).toEqual([["on.example"], undefined, undefined]);
});

test("the models found on their own are fetched again only for enabled providers with discover on whose list is missing or a day old", async () => {
  const w = await world([
    ...PROVIDERS,
    "[providers.recent]", 'base_url = "https://recent.example/v1"', `api_key_env = "${KEY_ENV}"`, "discover = true",
    "[providers.old]", 'base_url = "https://old.example/v1"', `api_key_env = "${KEY_ENV}"`, "discover = true",
  ]);
  await remembered(w.config, "recent", ["kept"], new Date().toISOString());
  await remembered(w.config, "old", ["stale"], "2026-01-01T00:00:00Z");
  await remembered(w.config, "off", ["untouched"], "2026-01-01T00:00:00Z");
  await remembered(w.config, "resting", ["untouched"], "2026-01-01T00:00:00Z");
  const said: unknown[] = [];
  await refreshPass({
    config: () => w.config, fetchImpl: w.fetchImpl,
    log: { info: (message, fields) => said.push([message, fields]), warn: (message, fields) => said.push(["warning", message, fields]) },
  });
  expect(said).toEqual([
    ["Auto-refreshed provider models", { provider: "old", models: 2 }],
    ["Auto-refreshed provider models", { provider: "on", models: 2 }],
  ]);
  expect(w.asked.toSorted()).toEqual(["old.example", "on.example"]);
  expect([w.found("on"), w.found("old"), w.found("recent"), w.found("off"), w.found("resting")])
    .toEqual([["fresh-a", "fresh-b"], ["fresh-a", "fresh-b"], ["kept"], ["untouched"], ["untouched"]]);
});

test("a list is fetched again at the first hourly look that finds it a day old, and a provider that can't be reached is tried once a day", async () => {
  const w = await world([
    "[providers.on]", 'base_url = "https://on.example/v1"', `api_key_env = "${KEY_ENV}"`, "discover = true",
    "[providers.down]", 'base_url = "https://down.example/v1"', `api_key_env = "${KEY_ENV}"`, "discover = true",
  ], (url) => (url.host === "down.example" ? new Response("unavailable", { status: 503 }) : roster(url)));
  const start = Date.parse("2026-11-12T10:00:00Z");
  const tried = new Map<string, number>();
  const asked: [number, string[]][] = [];
  try {
    for (let hour = 0; hour <= 50; hour += 1) {
      const look = start + hour * 3_600_000;
      setSystemTime(look);
      w.asked.length = 0;
      const fetchImpl = (async (...request: Parameters<typeof fetch>) => {
        setSystemTime(look + 5000);
        return await w.fetchImpl(...request);
      }) as typeof fetch;
      await refreshPass({ config: () => w.config, fetchImpl }, tried);
      if (w.asked.length > 0) asked.push([hour, w.asked.toSorted()]);
    }
  } finally {
    setSystemTime();
  }
  expect(asked).toEqual([[0, ["down.example", "on.example"]], [24, ["down.example"]], [25, ["on.example"]], [48, ["down.example"]], [50, ["on.example"]]]);
});

test("a provider's model list sets apart the ones its ignore_models hides, and a provider known only from a written model has none hidden", async () => {
  const w = await world(PROVIDERS);
  await remembered(w.config, "on", ["open-a", "tucked-away"], "2026-11-12T10:00:00Z");
  await remembered(w.config, "written", ["tucked-other"], "2026-11-12T10:00:00Z");
  const ids = (provider: string, includeHidden?: boolean): unknown[] => {
    const listed = listProviderModels({ config: w.config }, { provider, ...(includeHidden === undefined ? {} : { include_hidden: includeHidden }) });
    return [listed.discovered.map((model) => model.model_id), listed.hidden.map((model) => model.model_id), listed.static.map((model) => model.model_id), listed.cache.model_count];
  };
  expect(ids("on")).toEqual([["open-a"], ["tucked-away"], [], 2]);
  expect(ids("on", true)).toEqual([["open-a", "tucked-away"], [], [], 2]);
  expect(ids("written")).toEqual([["tucked-other"], [], ["model-w"], 1]);
  expect(() => ids("nowhere")).toThrow('provider "nowhere" is not configured');
});

test("a provider's model list gives a model the context size it was found with, else the one the provider reported during a turn, else none", async () => {
  const w = await world(PROVIDERS);
  await writeCache(cachePath(w.config.dirs.cache, "on"), {
    version: CACHE_VERSION, provider_key: "on", fetched_at: "2026-11-12T10:00:00Z",
    models: ["open-a", "open-b", "tucked-away"].map((id) => ({ provider_key: "on", model_id: id, sdk: "openai", discovered_at: "2026-11-12T10:00:00Z", ...(id === "open-b" ? { context_length: 32_000 } : {}) })),
  });
  const sizes = (): unknown[] => {
    const listed = listProviderModels({ config: w.config }, { provider: "on" });
    return [...listed.discovered, ...listed.hidden].map((model) => [model.model_id, model.context_length]);
  };
  expect(sizes()).toEqual([["open-a", null], ["open-b", 32_000], ["tucked-away", null]]);
  const said = spyOn(shoreLog, "info").mockImplementation(() => {});
  try {
    for (const id of ["open-a", "open-b", "tucked-away"]) recordContextSize(w.config.dirs.cache, "on", id, 1_048_576);
    recordContextSize(w.config.dirs.cache, "written", "open-a", 7);
  } finally {
    said.mockRestore();
  }
  expect(sizes()).toEqual([["open-a", 1_048_576], ["open-b", 32_000], ["tucked-away", 1_048_576]]);
});

test("a provider's model list says that a model takes no pictures once it has refused one, whatever it was found with", async () => {
  const w = await world(PROVIDERS);
  const found: Record<string, boolean | undefined> = { sees: true, blind: false, unsaid: undefined, "sees-too": true };
  await writeCache(cachePath(w.config.dirs.cache, "on"), {
    version: CACHE_VERSION, provider_key: "on", fetched_at: "2026-11-12T10:00:00Z",
    models: Object.entries(found).map(([id, takes]) => ({ provider_key: "on", model_id: id, sdk: "openai", discovered_at: "2026-11-12T10:00:00Z", ...(takes === undefined ? {} : { supports_images: takes }) })),
  });
  const takes = (): unknown[] => listProviderModels({ config: w.config }, { provider: "on" }).discovered.map((model) => [model.model_id, model.supports_images]);
  expect(takes()).toEqual([["sees", true], ["blind", false], ["unsaid", null], ["sees-too", true]]);
  const said = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    for (const id of ["sees", "unsaid"]) recordImageRejection(w.config.dirs.cache, "on", id);
  } finally {
    said.mockRestore();
  }
  expect(takes()).toEqual([["sees", false], ["blind", false], ["unsaid", false], ["sees-too", true]]);
});

test("a provider's model list gives a model with a table of its own the output limit it was found with where the table sets none", async () => {
  const w = await world([...PROVIDERS, '[chat."on:open-a"]', "max_tool_rounds = 3", '[chat."on:open-b"]', "max_output_tokens = 200"]);
  await writeCache(cachePath(w.config.dirs.cache, "on"), {
    version: CACHE_VERSION, provider_key: "on", fetched_at: "2026-11-12T10:00:00Z",
    models: ["open-a", "open-b"].map((id) => ({ provider_key: "on", model_id: id, sdk: "openai", discovered_at: "2026-11-12T10:00:00Z", max_output_tokens: 64_000 })),
  });
  expect(listProviderModels({ config: w.config }, { provider: "on" }).static.map((model) => [model.model_id, model.max_output_tokens])).toEqual([["open-a", 64_000], ["open-b", 200]]);
});

test("refreshing one provider says how many models it found and where it keeps them, and needs a provider that is configured", async () => {
  const w = await world(PROVIDERS);
  const refreshed = await refreshProviderModels({ config: w.config, fetchImpl: w.fetchImpl }, { provider: "on" });
  expect(refreshed).toEqual({ provider: "on", model_count: 2, fetched_at: refreshed.fetched_at, cache_path: cachePath(w.config.dirs.cache, "on") });
  expect(Number.isFinite(Date.parse(refreshed.fetched_at))).toBe(true);
  const refused = async (provider: string) => {
    const error = await rejectionOf(refreshProviderModels({ config: w.config, fetchImpl: w.fetchImpl }, { provider }));
    return error instanceof CommandError ? [error.code, error.message] : error;
  };
  expect(await refused("")).toEqual(["invalid_request", "missing required argument: provider"]);
  expect(await refused("nowhere")).toEqual(["not_found", 'provider "nowhere" is not configured']);
});

test("a provider's models are fetched with the first of its keys that is set, or with none when it needs none", async () => {
  unsetTestEnv("SHORE_TEST_PROVIDER_MODELS_UNSET");
  const w = await world([
    "[providers.on]", 'base_url = "https://on.example/v1"', "discover = true",
    "[[providers.on.keys]]", 'name = "first"', 'api_key_env = "SHORE_TEST_PROVIDER_MODELS_UNSET"',
    "[[providers.on.keys]]", 'name = "second"', `api_key_env = "${KEY_ENV}"`,
    "[providers.local]", 'sdk = "openai"', 'base_url = "https://local.example/v1"', "discover = true", "no_auth = true",
  ]);
  await refreshOne(w.config, w.config.dirs.cache, "on", w.fetchImpl);
  await refreshOne(w.config, w.config.dirs.cache, "local", w.fetchImpl);
  expect(w.requests).toEqual(["https://on.example/v1/models authorization: Bearer fixture-key", "https://local.example/v1/models authorization: Bearer"]);
});

test("a cache that can't be written is refused saying why", async () => {
  const w = await world(PROVIDERS);
  await mkdir(dirname(dirname(cachePath(w.config.dirs.cache, "on"))), { recursive: true });
  await writeFile(dirname(cachePath(w.config.dirs.cache, "on")), "in the way");
  const refused = await rejectionOf(refreshOne(w.config, w.config.dirs.cache, "on", w.fetchImpl));
  expect([refused instanceof CommandError && refused.code, (refused as Error).message.startsWith("failed to write provider cache: "), (refused as Error).message.includes("Error:")])
    .toEqual(["internal_error", true, false]);
});

test("refreshing NanoGPT keeps its subscription beside its models, and counts as covered only the models the subscription alone lists", async () => {
  const usage = { active: true, state: "active", weeklyInputTokens: { used: 10, remaining: 90, limit: 100, resetAt: "2026-12-09T00:00:00+00:00" } };
  const w = await world(["[providers.nanogpt]", 'base_url = "https://nano.example/api/v1"', `api_key_env = "${KEY_ENV}"`, "discover = true"], (url) => {
    if (url.pathname.endsWith("/usage")) return Response.json(usage);
    return Response.json({ data: url.pathname.includes("/paid/") ? [{ id: "both" }, { id: "paid-only" }] : [{ id: "covered" }, { id: "both" }] });
  });
  expect((await refreshProviderModels({ config: w.config, fetchImpl: w.fetchImpl }, { provider: "nanogpt" })).model_count).toBe(3);
  expect(reportedNanoGptSubscription(w.config)).toMatchObject({ active: true, state: "active", weeklyInputTokens: { used: 10, remaining: 90, limit: 100 } });
  expect(["covered", "both", "paid-only"].map((model) => isSubscriptionCall("nanogpt", model))).toEqual([true, false, false]);
  expect(listProviderModels({ config: w.config }, { provider: "nanogpt" }).discovered.map((model) => [model.model_id, model.subscription_included])).toEqual([["covered", true], ["both", false], ["paid-only", false]]);
});

test("a NanoGPT subscription that can't be read stops the refresh and keeps no models", async () => {
  const down = await world(["[providers.nanogpt]", 'base_url = "https://nano.example/api/v1"', `api_key_env = "${KEY_ENV}"`, "discover = true"], (url) => {
    if (url.pathname.endsWith("/usage")) return Response.json({}, { status: 500 });
    return Response.json({ data: [{ id: "covered" }] });
  });
  const refused = await rejectionOf(refreshOne(down.config, down.config.dirs.cache, "nanogpt", down.fetchImpl));
  expect([refused instanceof CommandError && refused.code, (refused as Error).message]).toEqual(["internal_error", "provider nanogpt: discovery HTTP 500"]);
  expect(down.found("nanogpt")).toBeUndefined();
});

test("a provider's listed models say whether a subscription covers them and at what rate, and a provider never refreshed has an empty cache", async () => {
  const w = await world(PROVIDERS);
  await writeCache(cachePath(w.config.dirs.cache, "on"), {
    version: CACHE_VERSION, provider_key: "on", fetched_at: "2026-11-12T10:00:00Z",
    models: [
      { provider_key: "on", model_id: "covered", sdk: "openai", discovered_at: "2026-11-12T10:00:00Z", subscription_included: true, subscription_input_multiplier: 0.5 },
      { provider_key: "on", model_id: "plain", sdk: "openai", discovered_at: "2026-11-12T10:00:00Z" },
    ],
  });
  const listed = listProviderModels({ config: w.config }, { provider: "on" });
  expect(listed.discovered.map((model) => [model.model_id, "subscription_included" in model, model.subscription_included, model.subscription_input_multiplier]))
    .toEqual([["covered", true, true, 0.5], ["plain", false, undefined, undefined]]);
  expect(listProviderModels({ config: w.config }, { provider: "off" }).cache).toEqual({ fetched_at: null, model_count: 0 });
});

const GEMINI_MODELS = {
  models: [
    { name: "models/gemini-3-pro", displayName: "Gemini 3 Pro", description: "Thinks first", inputTokenLimit: 1048576, outputTokenLimit: 65536, supportedGenerationMethods: ["generateContent", "countTokens"], thinking: true },
    { name: "models/gemini-2.0-flash", displayName: "Gemini 2.0 Flash", inputTokenLimit: 1048576, outputTokenLimit: 8192, supportedGenerationMethods: ["generateContent"] },
    { name: "models/text-embedding-004", inputTokenLimit: 2048, supportedGenerationMethods: ["embedContent"] },
    { name: "models/aqa" },
    { supportedGenerationMethods: ["generateContent"] },
    null,
  ],
};

const GEMINI = ["[providers.gemini]", `api_key_env = "${KEY_ENV}"`, "discover = true"];

test("a gemini provider's models come from Google's own list with no base_url: only the ones that write text, by the names shore calls them, with their limits", async () => {
  const w = await world(GEMINI, () => Response.json(GEMINI_MODELS));
  const all = await refreshAllProviderModels({ config: w.config, fetchImpl: w.fetchImpl });
  expect(all.results.map((result) => [result.provider, result.ok ? result.model_count : result.error])).toEqual([["gemini", 2]]);
  expect(w.requests).toEqual(["https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000 x-goog-api-key: fixture-key"]);
  const cache = readCacheSync(cachePath(w.config.dirs.cache, "gemini"));
  expect(cache?.base_url).toBeUndefined();
  expect(cache?.models.map((model) => [model.model_id, model.display_name, model.description, model.sdk, model.base_url, model.context_length, model.max_output_tokens, model.supports_reasoning])).toEqual([
    ["gemini-3-pro", "Gemini 3 Pro", "Thinks first", "gemini", undefined, 1048576, 65536, true],
    ["gemini-2.0-flash", "Gemini 2.0 Flash", undefined, "gemini", undefined, 1048576, 8192, undefined],
  ]);
  expect(listProviderModels({ config: w.config }, { provider: "gemini" }).discovered.map((model) => model.model_id)).toEqual(["gemini-3-pro", "gemini-2.0-flash"]);
});

test("a gemini provider with a base_url of its own is asked there, and the models found there keep it", async () => {
  const w = await world([...GEMINI, 'base_url = "https://proxy.example/gemini"'], () => Response.json(GEMINI_MODELS));
  const fetched = await refreshOne(w.config, w.config.dirs.cache, "gemini", w.fetchImpl);
  expect(w.requests).toEqual(["https://proxy.example/gemini/v1beta/models?pageSize=1000 x-goog-api-key: fixture-key"]);
  expect([fetched.cache.base_url, ...fetched.cache.models.map((model) => model.base_url)]).toEqual(["https://proxy.example/gemini", "https://proxy.example/gemini", "https://proxy.example/gemini"]);
});

test("when Google's model list can't be fetched or read, refreshing says which and keeps the list it had", async () => {
  const cases: [Answer, string][] = [
    [() => { throw new Error("connection refused"); }, "provider gemini: network error: Error: connection refused"],
    [() => Response.json({ error: { code: 403, message: "PERMISSION_DENIED" } }, { status: 403 }), "provider gemini: discovery HTTP 403"],
    [() => new Response("<html>"), "provider gemini: failed to parse models response: SyntaxError"],
    [() => Response.json({}), "provider gemini: failed to parse models response: `models` is not an array"],
  ];
  for (const [answer, message] of cases) {
    const w = await world(GEMINI, answer);
    await remembered(w.config, "gemini", ["kept"], "2026-01-01T00:00:00Z");
    expect(await outcomeOf(refreshOne(w.config, w.config.dirs.cache, "gemini", w.fetchImpl))).toThrow(message);
    expect(w.found("gemini")).toEqual(["kept"]);
  }
});

test("each kind of provider is asked for its models its own way, and one shore can't ask says what it lacks", async () => {
  unsetTestEnv("SHORE_TEST_PROVIDER_MODELS_UNSET");
  configureClaudePlanLimits({ home: await mkdtemp(testTmp("shore-provider-models-home-")) });
  const w = await world([
    "[providers.anthropic]", `api_key_env = "${KEY_ENV}"`, "discover = true",
    "[providers.on]", 'base_url = "https://on.example/v1"', `api_key_env = "${KEY_ENV}"`, "discover = true",
    "[providers.keyless]", 'base_url = "https://keyless.example/v1"', 'api_key_env = "SHORE_TEST_PROVIDER_MODELS_UNSET"', "discover = true",
    "[providers.bare]", 'sdk = "openai"', `api_key_env = "${KEY_ENV}"`, "discover = true",
    "[providers.claude_agent]", "discover = true",
    "[providers.agy]", "discover = true",
  ]);
  const runClaudeAgentQuery = (() => ({
    supportedModels: () => Promise.resolve([{ value: "opus", displayName: "Opus", description: "Most capable" }]),
    close: () => {},
  })) as unknown as ClaudeAgentModelQuery;
  const all = await refreshAllProviderModels({ config: w.config, fetchImpl: w.fetchImpl, runClaudeAgentQuery, agy: fakeAgy() });
  expect(all.results.map((result) => [result.provider, result.ok ? result.model_count : result.error])).toEqual([
    ["agy", 1],
    ["anthropic", 2],
    ["bare", 'provider "bare" has no base_url; required for provider discovery'],
    ["claude_agent", 1],
    ["keyless", 'provider "keyless" has no API key configured (no enabled key\'s env var is set)'],
    ["on", 2],
  ]);
  expect(w.requests).toEqual(["https://api.anthropic.com/v1/models x-api-key: fixture-key", "https://on.example/v1/models authorization: Bearer fixture-key"]);
  expect([w.found("anthropic"), w.found("claude_agent"), w.found("agy")]).toEqual([["fresh-a", "fresh-b"], ["opus"], ["gemini-4-hydrogen"]]);
});

test("a provider on agy is read through agy whatever it is called, at start-up too, and an agy that can't be read says why in its own words", async () => {
  const w = await world(["[providers.google]", 'sdk = "agy"', "discover = true"]);
  await refreshPass({ config: () => w.config, fetchImpl: w.fetchImpl, agy: fakeAgy() });
  expect(w.found("google")).toEqual(["gemini-4-hydrogen"]);
  expect(readCacheSync(cachePath(w.config.dirs.cache, "google"))?.models.map((model) => [model.sdk, model.display_name, model.support?.effort?.levels])).toEqual([
    ["agy", "Gemini 4 Hydrogen", ["low", "medium", "high", "xhigh"]],
  ]);
  const one = await refreshProviderModels({ config: w.config, fetchImpl: w.fetchImpl, agy: fakeAgy() }, { provider: "google" });
  expect(one.model_count).toBe(1);
  const refused = await rejectionOf(refreshProviderModels({ config: w.config, fetchImpl: w.fetchImpl, agy: fakeAgy({ signedOut: true }) }, { provider: "google" }));
  expect((refused as Error).message).toBe("provider google: agy is not signed in to a Google account. Sign in with `shore provider auth login agy`");
  expect(w.requests).toEqual([]);
});

test("auto-discovery looks at once and then every interval, never runs two passes at once, asks a provider that failed only once, and stops looking once stopped", async () => {
  const gate = Promise.withResolvers<void>();
  const unavailable: Answer = async () => {
    await gate.promise;
    return new Response("unavailable", { status: 503 });
  };
  const w = await world(PROVIDERS, unavailable);
  const later = await world([...PROVIDERS, "[providers.new]", 'base_url = "https://new.example/v1"', `api_key_env = "${KEY_ENV}"`, "discover = true"], unavailable);
  const finished = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  let failures = 0;
  let passes = 0;
  jest.useFakeTimers();
  try {
    const discovery = startAutoDiscovery({
      config: () => { passes += 1; return passes === 1 ? w.config : later.config; },
      fetchImpl: w.fetchImpl,
      intervalMs: 1000,
      log: { warn: () => { finished[failures++]?.resolve(); } },
    });
    expect(passes).toBe(1);
    jest.advanceTimersByTime(1000);
    expect(passes).toBe(1);
    gate.resolve();
    await finished[0]?.promise;
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    jest.advanceTimersByTime(1000);
    expect(passes).toBe(2);
    await finished[1]?.promise;
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    discovery.stop();
    jest.advanceTimersByTime(5000);
    expect([passes, w.asked]).toEqual([2, ["on.example", "new.example"]]);
  } finally {
    jest.useRealTimers();
  }
});

test("auto-discovery takes no pass while Shore is stopped, and takes one again once it is resumed", async () => {
  const w = await world(PROVIDERS);
  const finished = Promise.withResolvers<void>();
  let passes = 0;
  let stopped = true;
  jest.useFakeTimers();
  try {
    const discovery = startAutoDiscovery({
      config: () => { passes += 1; return w.config; },
      fetchImpl: w.fetchImpl,
      intervalMs: 1000,
      paused: () => stopped,
      log: { info: (message) => { if (message === "Auto-refreshed provider models") finished.resolve(); } },
    });
    jest.advanceTimersByTime(3000);
    expect(passes).toBe(0);
    stopped = false;
    jest.advanceTimersByTime(1000);
    expect(passes).toBe(1);
    await finished.promise;
    discovery.stop();
  } finally {
    jest.useRealTimers();
  }
  expect(w.requests).toEqual(["https://on.example/v1/models authorization: Bearer fixture-key"]);
});

test("auto-discovery looks every hour, and its timer doesn't keep the daemon alive", async () => {
  const w = await world(PROVIDERS);
  const set = spyOn(globalThis, "setInterval");
  try {
    const discovery = startAutoDiscovery({ config: () => w.config, fetchImpl: w.fetchImpl });
    const timers = set.mock.results.filter((_, at) => set.mock.calls[at]?.[1] === 3_600_000).map((result) => (result.value as ReturnType<typeof setInterval>).hasRef());
    discovery.stop();
    expect(timers).toEqual([false]);
  } finally {
    set.mockRestore();
  }
});
