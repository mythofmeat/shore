import { expect, spyOn, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { findEffectiveModel, listEffectiveModels } from "../src/config/effective_catalog.ts";
import { loadConfig } from "../src/config/loader.ts";
import { effectiveSupportsImages, toRequestModel, type ResolvedModel } from "../src/config/models.ts";
import { mediaSupportFor } from "../src/llm/media_support.ts";
import { buildRequestWithResolvedKey } from "../src/llm/request.ts";
import { Texts } from "../src/texts/texts.ts";
import { recordContextSize } from "../src/llm/context_sizes.ts";
import { CACHE_VERSION, cachePath, writeCache, type DiscoveredModel } from "../src/llm/discovery.ts";
import { recordImageRejection } from "../src/llm/image_support.ts";
import { shoreLog } from "../src/log.ts";
import { recordRefusedThinkingLevel } from "../src/llm/thinking_levels.ts";
import { testTmp } from "./support/tmp.ts";

async function catalog(toml: string[], discovered: Record<string, (string | Partial<DiscoveredModel>)[]>): Promise<{
  find: (name: string, includeHidden?: boolean) => string;
  model: (name: string) => ResolvedModel;
  list: (includeHidden?: boolean) => unknown[];
  subscriptions: () => unknown[];
  contexts: () => unknown[];
  pictures: () => unknown[];
  cache: string;
}> {
  const root = await mkdtemp(testTmp("shore-effective-catalog-"));
  await writeFile(join(root, "config.toml"), `${toml.join("\n")}\n`);
  const config = loadConfig(join(root, "config.toml"), {
    env: { SHORE_CONFIG_DIR: root, XDG_DATA_HOME: join(root, "data"), XDG_CACHE_HOME: join(root, "cache"), XDG_RUNTIME_DIR: join(root, "run") },
    onWarn: () => {},
  });
  for (const [provider, ids] of Object.entries(discovered)) {
    await writeCache(cachePath(config.dirs.cache, provider), {
      version: CACHE_VERSION, provider_key: provider, fetched_at: "2026-11-12T10:00:00Z",
      models: ids.map((id) => ({ provider_key: provider, model_id: "", sdk: "openai", discovered_at: "2026-11-12T10:00:00Z", ...(typeof id === "string" ? { model_id: id } : id) })),
    });
  }
  return {
    find: (name, includeHidden = false) => findEffectiveModel(config, config.dirs.cache, name, includeHidden).qualifiedName,
    model: (name) => findEffectiveModel(config, config.dirs.cache, name, false),
    list: (includeHidden = false) => listEffectiveModels(config, config.dirs.cache, includeHidden).map((model) => [model.resolved.qualifiedName, model.source, model.hidden]),
    subscriptions: () => listEffectiveModels(config, config.dirs.cache, false).map((model) => [model.resolved.qualifiedName, "subscriptionIncluded" in model, model.subscriptionIncluded]),
    contexts: () => listEffectiveModels(config, config.dirs.cache, false).map((model) => [model.resolved.qualifiedName, model.source, model.resolved.maxContextTokens]),
    pictures: () => listEffectiveModels(config, config.dirs.cache, false).map((model) => [model.resolved.modelId, effectiveSupportsImages(model.resolved)]),
    cache: config.dirs.cache,
  };
}

const PROVIDERS = [
  "[providers.openrouter]", 'api_key_env = "K"', "discover = true", 'ignore_models = ["tucked-*", "!tucked-shown"]',
  "[providers.deepseek]", 'api_key_env = "K"', "discover = true",
  "[providers.nanogpt]", 'api_key_env = "K"', 'ignore_models = ["quiet-*"]',
  "[providers.moonshotai]", 'api_key_env = "K"', "discover = true", "enabled = false",
  '[chat."deepseek:written"]', "max_output_tokens = 100",
];
const DISCOVERED = {
  openrouter: ["open-a", "tucked-away", "tucked-shown", "shared"],
  deepseek: ["deep-a", "shared", "written"],
  nanogpt: ["nano-a", "quiet-one"],
  moonshotai: ["moon-a"],
};

test("the models on offer are the ones written in the config and the ones a provider with discover on has found, less those its ignore_models hides", async () => {
  const { list } = await catalog(PROVIDERS, DISCOVERED);
  expect(list()).toEqual([
    ["deepseek:written", "static", false],
    ["deepseek:deep-a", "discovered", false], ["deepseek:shared", "discovered", false],
    ["openrouter:open-a", "discovered", false], ["openrouter:shared", "discovered", false], ["openrouter:tucked-shown", "discovered", false],
  ]);
  expect(list(true)).toEqual([
    ["deepseek:written", "static", false],
    ["deepseek:deep-a", "discovered", false], ["deepseek:shared", "discovered", false],
    ["openrouter:open-a", "discovered", false], ["openrouter:shared", "discovered", false], ["openrouter:tucked-away", "discovered", true], ["openrouter:tucked-shown", "discovered", false],
  ]);
});

test("a model asked for by provider and id is found unless ignore_models hides it, and ignore_models counts only while discover is on", async () => {
  const { find } = await catalog(PROVIDERS, DISCOVERED);
  expect([find("openrouter:open-a"), find("openrouter:tucked-shown"), find("openrouter:never-listed"), find("nanogpt:quiet-one"), find("nanogpt:quiet-unlisted")])
    .toEqual(["openrouter:open-a", "openrouter:tucked-shown", "openrouter:never-listed", "nanogpt:quiet-one", "nanogpt:quiet-unlisted"]);
  expect(() => find("openrouter:tucked-away")).toThrow(
    'model "openrouter:tucked-away" is hidden by providers.openrouter.ignore_models; pass include_hidden=true or update the ignore rules to allow it',
  );
  expect(() => find("openrouter:tucked-unlisted")).toThrow('model "openrouter:tucked-unlisted" is hidden by providers.openrouter.ignore_models');
  expect([find("openrouter:tucked-away", true), find("openrouter:tucked-unlisted", true)]).toEqual(["openrouter:tucked-away", "openrouter:tucked-unlisted"]);
});

test("a model asked for by id alone is looked for among what each enabled provider with discover on has found", async () => {
  const { find } = await catalog(PROVIDERS, DISCOVERED);
  expect([find("open-a"), find("deep-a"), find("written"), find("tucked-shown")]).toEqual(["openrouter:open-a", "deepseek:deep-a", "deepseek:written", "openrouter:tucked-shown"]);
  expect(() => find("shared")).toThrow('model name "shared" is ambiguous across providers: deepseek:shared, openrouter:shared');
  expect(() => find("tucked-away")).toThrow('model "tucked-away" is hidden by providers.openrouter.ignore_models');
  expect(find("tucked-away", true)).toBe("openrouter:tucked-away");
  for (const unseen of ["nano-a", "moon-a", "nowhere"]) expect(() => find(unseen)).toThrow(`model ${JSON.stringify(unseen)} not found in static catalog or discovered models`);
  let thrown: unknown;
  try {
    find("nowhere");
  } catch (error) {
    thrown = error;
  }
  expect([String(thrown), (thrown as { kind?: string }).kind]).toEqual(['EffectiveCatalogError: model "nowhere" not found in static catalog or discovered models', "not_found"]);
});

test("a model found on a Z.ai provider keeps its reasoning between turns unless the provider's table says to clear it", async () => {
  const zai = async (setting: string[]): Promise<unknown> => {
    const root = await mkdtemp(testTmp("shore-effective-zai-"));
    await writeFile(join(root, "config.toml"), ["[providers.zai-api]", 'api_key_env = "K"', "discover = true", ...setting, ""].join("\n"));
    const config = loadConfig(join(root, "config.toml"), {
      env: { SHORE_CONFIG_DIR: root, XDG_DATA_HOME: join(root, "data"), XDG_CACHE_HOME: join(root, "cache"), XDG_RUNTIME_DIR: join(root, "run") },
      onWarn: () => {},
    });
    return findEffectiveModel(config, config.dirs.cache, "zai-api:glm-found", false).zaiClearReasoning;
  };
  expect([await zai([]), await zai(["zai_clear_reasoning = true"])]).toEqual([false, true]);
});

test("a reasoning budget from a provider's table is left off a found model that the provider says does not think, and said so", async () => {
  const root = await mkdtemp(testTmp("shore-effective-budget-"));
  await writeFile(join(root, "config.toml"), ["[providers.anthropic]", 'api_key_env = "K"', "discover = true", "reasoning_budget_tokens = 2048", ""].join("\n"));
  const config = loadConfig(join(root, "config.toml"), {
    env: { SHORE_CONFIG_DIR: root, XDG_DATA_HOME: join(root, "data"), XDG_CACHE_HOME: join(root, "cache"), XDG_RUNTIME_DIR: join(root, "run") },
    onWarn: () => {},
  });
  const found = (id: string, thinks?: boolean) => ({
    provider_key: "anthropic", model_id: id, sdk: "anthropic", discovered_at: "2026-11-12T10:00:00Z", ...(thinks === undefined ? {} : { support: { thinking: { enabled: thinks } } }),
  });
  await writeCache(cachePath(config.dirs.cache, "anthropic"), {
    version: CACHE_VERSION, provider_key: "anthropic", fetched_at: "2026-11-12T10:00:00Z", models: [found("thinks", true), found("plain", false), found("unsaid")],
  });
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    const budget = (id: string): number | undefined => findEffectiveModel(config, config.dirs.cache, `anthropic:${id}`, false).reasoningBudgetTokens;
    expect([budget("thinks"), budget("plain"), budget("unsaid")]).toEqual([2048, undefined, 2048]);
    expect(warned.mock.calls.map((call) => String(call[0]))).toEqual([
      "shore: dropping `reasoning_budget_tokens` for model plain (sdk anthropic): the provider reports that this model does not accept it",
    ]);
  } finally {
    warned.mockRestore();
  }
});

test("a thinking level a found model has refused is no longer offered for it, and a provider's default of that level is left off it, and said so", async () => {
  const root = await mkdtemp(testTmp("shore-effective-refused-"));
  await writeFile(join(root, "config.toml"), ["[providers.gemini]", 'api_key_env = "K"', "discover = true", 'reasoning_effort = "xhigh"', ""].join("\n"));
  const config = loadConfig(join(root, "config.toml"), {
    env: { SHORE_CONFIG_DIR: root, XDG_DATA_HOME: join(root, "data"), XDG_CACHE_HOME: join(root, "cache"), XDG_RUNTIME_DIR: join(root, "run") },
    onWarn: () => {},
  });
  const found = (id: string) => ({ provider_key: "gemini", model_id: id, sdk: "gemini", discovered_at: "2026-11-12T10:00:00Z" });
  await writeCache(cachePath(config.dirs.cache, "gemini"), {
    version: CACHE_VERSION, provider_key: "gemini", fetched_at: "2026-11-12T10:00:00Z", models: [found("gemini-4-carbon"), found("gemini-4-neon")],
  });
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    recordRefusedThinkingLevel(config.dirs.cache, "gemini", "gemini-4-carbon", "xhigh");
    recordRefusedThinkingLevel(config.dirs.cache, "gemini", "gemini-4-carbon", "minimal");
    recordRefusedThinkingLevel(config.dirs.cache, "gemini", "gemini-unlisted", "xhigh");
    warned.mockClear();
    const shown = (model: ResolvedModel) => [model.qualifiedName, model.reasoningEffort, model.support?.effort?.levels];
    const carbon = ["gemini:gemini-4-carbon", undefined, ["low", "medium", "high"]];
    const neon = ["gemini:gemini-4-neon", "xhigh", undefined];
    expect(["gemini:gemini-4-carbon", "gemini-4-carbon", "gemini:gemini-4-neon"].map((name) => shown(findEffectiveModel(config, config.dirs.cache, name, false)))).toEqual([carbon, carbon, neon]);
    expect(shown(findEffectiveModel(config, config.dirs.cache, "gemini:gemini-unlisted", false))).toEqual(["gemini:gemini-unlisted", undefined, ["minimal", "low", "medium", "high"]]);
    expect(listEffectiveModels(config, config.dirs.cache, false).map((model) => shown(model.resolved))).toEqual([carbon, neon]);
    expect(new Set(warned.mock.calls.map((call) => String(call[0])))).toEqual(new Set([
      "shore: dropping `reasoning_effort` for model gemini-4-carbon (sdk gemini): the provider reports that this model does not accept it",
      "shore: dropping `reasoning_effort` for model gemini-unlisted (sdk gemini): the provider reports that this model does not accept it",
    ]));
  } finally {
    warned.mockRestore();
  }
});

test("a model under a provider that is off, under one never configured or with no id is not found, even when another provider has found one of that id, and one with a table of its own isn't on offer either", async () => {
  const { find, list } = await catalog([...PROVIDERS, '[chat."moonshotai:open-a"]', '[chat."moonshotai:written"]'], DISCOVERED);
  expect(JSON.stringify(list(true))).not.toContain("moonshotai");
  for (const name of ["open-a", "moonshotai:open-a", "moonshotai:moon-a", "ghost:m", "nanogpt:"]) expect(() => find(name)).toThrow(`model ${JSON.stringify(name)} not found in static catalog or discovered models`);
  expect(find("written")).toBe("deepseek:written");
});

test("a provider with discover on that has found nothing yet offers nothing more, and a found model says whether a subscription covers it", async () => {
  const { subscriptions } = await catalog([...PROVIDERS, "[providers.gemini]", 'api_key_env = "K"', "discover = true"], {
    deepseek: [{ model_id: "deep-a", subscription_included: true }, "shared", { model_id: "written", subscription_included: false }],
  });
  expect(subscriptions()).toEqual([
    ["deepseek:written", true, false],
    ["deepseek:deep-a", true, true],
    ["deepseek:shared", false, undefined],
  ]);
});

test("what a provider's model list says a model hears and watches reaches its requests, and a model the list says nothing of takes neither", async () => {
  const { model } = await catalog(PROVIDERS, { openrouter: [
    { model_id: "listener", raw_provider_metadata: { architecture: { input_modalities: ["text", "audio", "video"] } } },
    { model_id: "reader", raw_provider_metadata: { architecture: { input_modalities: ["text", "image"] } } },
    "silent",
  ] });
  expect([model("openrouter:listener").discoveredMedia, model("openrouter:reader").discoveredMedia, model("openrouter:silent").discoveredMedia]).toEqual([{ sound: true, video: true }, { sound: false, video: false }, undefined]);
  const request = (resolved: ReturnType<typeof toRequestModel>) => buildRequestWithResolvedKey(resolved, "k", { texts: new Texts(), messages: [], replay: "all" }).request;
  expect(request(toRequestModel(model("openrouter:listener"))).media).toEqual(mediaSupportFor("openrouter", "listener", { sound: true, video: true }));
  expect(request(toRequestModel(model("openrouter:silent"))).media).toEqual({ sound: [], video: [] });
  const { media: _media, ...unsaid } = toRequestModel(model("openrouter:listener"));
  expect("media" in request(unsaid)).toBe(false);
});

test("a model a provider offers takes its sdk, address and limits from what was found, then from what is known of the provider, then from the provider's sdk", async () => {
  const { model } = await catalog(
    [...PROVIDERS, "[providers.relay]", 'api_key_env = "K"', "discover = true"],
    {
      relay: [
        { model_id: "plain", sdk: "anthropic", base_url: "https://relay.example/v1", context_length: 4_294_967_295, max_output_tokens: 4096 },
        { model_id: "alias", sdk: "anthropic", raw_provider_metadata: { resolvedModel: "claude-sonnet-4-6" } },
        { model_id: "claude-x", sdk: "anthropic", raw_provider_metadata: { resolvedModel: "" } },
        { model_id: "claude-y", sdk: "anthropic", raw_provider_metadata: { resolvedModel: 5 } },
        { model_id: "none", sdk: "openai", context_length: 0 },
        ...[4_294_967_296, 1.5, -1].map((length, at) => ({ model_id: `odd-${String(at)}`, sdk: "openai", context_length: length })),
      ],
    },
  );
  const shown = (name: string) => {
    const found = model(name);
    return [found.sdk, found.baseUrl, found.maxContextTokens, found.maxOutputTokens];
  };
  expect(["relay:plain", "relay:alias", "relay:claude-x", "relay:claude-y", "relay:none", "relay:odd-0", "relay:odd-1", "relay:odd-2", "relay:unlisted"].map(shown)).toEqual([
    ["anthropic", "https://relay.example/v1", 4_294_967_295, 4096],
    ["anthropic", undefined, 1_000_000, undefined],
    ["anthropic", undefined, 200_000, undefined],
    ["anthropic", undefined, 200_000, undefined],
    ["openai", undefined, 0, undefined],
    ["openai", undefined, undefined, undefined],
    ["openai", undefined, undefined, undefined],
    ["openai", undefined, undefined, undefined],
    ["openai", undefined, undefined, undefined],
  ]);
  expect([shown("openrouter:anthropic/claude-x"), shown("nanogpt:anthropic/claude-x")]).toEqual([
    ["anthropic", "https://openrouter.ai/api/v1", 200_000, 32_768],
    ["nanogpt", "https://nano-gpt.com/api/v1", 200_000, 32_768],
  ]);
});

test("a model with a table of its own is as its provider and the provider's list have it wherever the table says nothing, and what the table says comes first", async () => {
  const discovered = {
    openrouter: [
      { model_id: "anthropic/claude-x", support: { effort: { supported: true, levels: ["low"] } } },
      { model_id: "acme/large", context_length: 1_000_000, max_output_tokens: 64_000, supports_images: true, support: { supported_parameters: ["top_p"] }, raw_provider_metadata: { architecture: { input_modalities: ["text", "audio"] } } },
    ],
    relay: [{ model_id: "alias", sdk: "anthropic", base_url: "https://relay.example/v1", raw_provider_metadata: { resolvedModel: "claude-sonnet-4-6" } }],
    quiet: [{ model_id: "m", context_length: 5000 }],
  };
  const providers = [
    "[providers.openrouter]", 'api_key_env = "K"', "discover = true", "top_p = 0.9",
    "[providers.relay]", 'api_key_env = "K"', "discover = true",
    "[providers.quiet]", 'api_key_env = "K"', "max_output_tokens = 700",
  ];
  const names = ["openrouter:anthropic/claude-x", "openrouter:acme/large", "relay:alias", "quiet:m", "deepseek:unlisted", "nowhere:m"];
  const tables = (...settings: string[]) => names.flatMap((name) => [`[chat."${name}"]`, ...settings]);
  const plain = await catalog(providers, discovered);
  const own = await catalog([...providers, ...tables("max_tool_rounds = 3")], discovered);
  expect(names.slice(0, 4).map((name) => own.model(name))).toEqual(names.slice(0, 4).map((name) => ({ ...plain.model(name), maxToolRounds: 3 })));
  expect(own.model("acme/large")).toEqual(own.model("openrouter:acme/large"));
  expect(own.contexts()).toEqual([
    ["deepseek:unlisted", "static", 200_000], ["nowhere:m", "static", undefined], ["openrouter:acme/large", "static", 1_000_000],
    ["openrouter:anthropic/claude-x", "static", 200_000], ["quiet:m", "static", undefined], ["relay:alias", "static", 1_000_000],
  ]);
  const said = await catalog([...providers, ...tables("max_context_tokens = 9000", "max_output_tokens = 800", "top_p = 0.1", 'sdk = "openai"', "supports_images = false")], discovered);
  expect(names.map((name) => {
    const { maxContextTokens, contextWindowGuessed, maxOutputTokens, topP, sdk, supportsImages } = said.model(name);
    return [maxContextTokens, contextWindowGuessed, maxOutputTokens, topP, sdk, supportsImages];
  })).toEqual(names.map(() => [9000, undefined, 800, 0.1, "openai", false]));
});

test("of two tables for one model, which a [1m] that changes nothing makes possible, the one under its plain name counts", async () => {
  const { model } = await catalog(["[providers.claude_agent]", '[chat."claude_agent:claude-fable-5-2[1m]"]', "max_tool_rounds = 2", '[chat."claude_agent:claude-fable-5-2"]', "max_tool_rounds = 5"], {});
  expect(model("claude_agent:claude-fable-5-2[1m]").maxToolRounds).toBe(5);
});

test("a thinking level a model has refused is no longer offered for it when it has a table of its own either, and the table's choice of that level is left off", async () => {
  const { model, cache } = await catalog(["[providers.gemini]", 'api_key_env = "K"', '[chat."gemini:gemini-4-carbon"]', 'reasoning_effort = "xhigh"'], {});
  expect(model("gemini:gemini-4-carbon").reasoningEffort).toBe("xhigh");
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    recordRefusedThinkingLevel(cache, "gemini", "gemini-4-carbon", "xhigh");
    const refused = model("gemini:gemini-4-carbon");
    expect([refused.reasoningEffort, refused.support?.effort?.levels]).toEqual([undefined, ["minimal", "low", "medium", "high"]]);
  } finally {
    warned.mockRestore();
  }
});

test("a model that has refused a picture takes none, whatever its provider's list says of it, unless the config says that it does", async () => {
  const { model, pictures, cache } = await catalog(
    ["[providers.openrouter]", 'api_key_env = "K"', "discover = true", '[chat."openrouter:tabled"]', "max_tool_rounds = 3", '[chat."openrouter:told"]', "supports_images = true"],
    { openrouter: [{ model_id: "listed", supports_images: true }, { model_id: "tabled", supports_images: true }, { model_id: "told", supports_images: true }, "unsaid"] },
  );
  const ids = ["tabled", "told", "listed", "unsaid", "unlisted"];
  const looked = () => ids.map((id) => effectiveSupportsImages(model(`openrouter:${id}`)));
  expect(looked()).toEqual([true, true, true, undefined, undefined]);
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    for (const id of ids) recordImageRejection(cache, "openrouter", id);
  } finally {
    warned.mockRestore();
  }
  expect(looked()).toEqual([false, true, false, false, false]);
  expect(effectiveSupportsImages(model("listed"))).toBe(false);
  expect(pictures()).toEqual([["tabled", false], ["told", true], ["listed", false], ["unsaid", false]]);
});

test("a setting that a model doesn't take is said to be left out once for as long as the config stays as it is, however often the model is looked up", async () => {
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    const { model, list } = await catalog(["[providers.anthropic]", 'api_key_env = "K"', "discover = true", "top_p = 0.5", '[chat."anthropic:claude-x"]', "temperature = 0.5"], { anthropic: ["claude-x", "claude-y"] });
    for (const name of ["anthropic:claude-x", "anthropic:claude-y", "anthropic:claude-x"]) model(name);
    list();
    expect(warned.mock.calls.map((call) => String(call[0]))).toEqual([["temperature", "x"], ["top_p", "x"], ["top_p", "y"]].map(([key, id]) => `shore: dropping \`${String(key)}\` for model claude-${String(id)} (sdk anthropic): the provider reports that this model does not accept it`));
  } finally {
    warned.mockRestore();
  }
});

test("a model with no context size from its settings, its provider or what was found takes the one its provider reported during a turn, and any of those comes before it", async () => {
  const { model, contexts, cache } = await catalog(
    [
      "[providers.agy]", "discover = true",
      "[providers.openrouter]", 'api_key_env = "K"', "discover = true",
      '[chat."agy:written"]', "temperature = 0.5",
      '[chat."agy:set"]', "max_context_tokens = 300000",
    ],
    { agy: ["neon", "carbon", { model_id: "sized", context_length: 500_000 }, "written", "set"], openrouter: ["open-a"] },
  );
  const before = ["agy:neon", "agy:carbon", "agy:sized", "agy:written", "agy:set", "agy:unlisted", "openrouter:open-a"].map((name) => model(name).maxContextTokens);
  expect(before).toStrictEqual([undefined, undefined, 500_000, undefined, 300_000, undefined, 200_000]);
  const said = spyOn(shoreLog, "info").mockImplementation(() => {});
  try {
    for (const id of ["neon", "sized", "written", "set", "unlisted"]) recordContextSize(cache, "agy", id, 1_048_576);
    recordContextSize(cache, "openrouter", "open-a", 1_048_576);
  } finally {
    said.mockRestore();
  }
  const after = ["agy:neon", "agy:carbon", "agy:sized", "agy:written", "agy:set", "agy:unlisted", "openrouter:open-a"].map((name) => model(name).maxContextTokens);
  expect(after).toStrictEqual([1_048_576, undefined, 500_000, 1_048_576, 300_000, 1_048_576, 200_000]);
  expect(model("agy:neon")).toMatchObject({ qualifiedName: "agy:neon", providerKey: "agy", modelId: "neon", sdk: "agy" });
  expect(contexts()).toStrictEqual([
    ["agy:set", "static", 300_000], ["agy:written", "static", 1_048_576],
    ["agy:carbon", "discovered", undefined], ["agy:neon", "discovered", 1_048_576], ["agy:sized", "discovered", 500_000],
    ["openrouter:open-a", "discovered", 200_000],
  ]);
});

test("a Claude model's window guessed from its names, the [1m] it is offered under included, gives way to the one Claude Code reported, and one from the config or from what was found does not, the provider's config before all", async () => {
  const CLAUDE = [
    "claude-nova-1[1m]", "claude-nova-2", "claude-sized", "claude-sonnet-4-5", "claude-haiku-4-5",
  ];
  const discovered = {
    claude_agent: [
      { model_id: "claude-nova-1[1m]", raw_provider_metadata: { resolvedModel: "claude-nova-1" } },
      { model_id: "claude-nova-2", raw_provider_metadata: { resolvedModel: "claude-nova-2" } },
      { model_id: "claude-sized", context_length: 400_000 },
    ],
  };
  const statics = ['[chat."claude_agent:claude-sonnet-4-5"]', "temperature = 0.5", '[chat."claude_agent:claude-haiku-4-5"]', "max_context_tokens = 150000"];
  const own = await catalog(["[providers.claude_agent]", "discover = true", ...statics], discovered);
  const provider = await catalog(["[providers.claude_agent]", "discover = true", "max_context_tokens = 300000", ...statics], discovered);
  const windows = (found: Awaited<ReturnType<typeof catalog>>) => CLAUDE.map((id) => {
    const model = found.model(`claude_agent:${id}`);
    return [model.maxContextTokens, model.contextWindowGuessed];
  });
  expect(windows(own)).toStrictEqual([[1_000_000, true], [200_000, true], [400_000, undefined], [200_000, true], [150_000, undefined]]);
  expect(windows(provider)).toStrictEqual([[300_000, undefined], [300_000, undefined], [300_000, undefined], [300_000, undefined], [150_000, undefined]]);
  const said = spyOn(shoreLog, "info").mockImplementation(() => {});
  try {
    for (const found of [own, provider]) for (const id of CLAUDE) recordContextSize(found.cache, "claude_agent", id, 800_000);
  } finally {
    said.mockRestore();
  }
  expect(windows(own)).toStrictEqual([[800_000, undefined], [800_000, undefined], [400_000, undefined], [800_000, undefined], [150_000, undefined]]);
  expect(windows(provider)).toStrictEqual([[300_000, undefined], [300_000, undefined], [300_000, undefined], [300_000, undefined], [150_000, undefined]]);
  expect("contextWindowGuessed" in own.model("claude_agent:claude-nova-2")).toBe(false);
});

test("a Claude Code shorthand is found as the model it stands for and keeps its shorthand, and a name with a [1m] that changes nothing is the model's plain name", async () => {
  const sonnet = { model_id: "claude-sonnet-5-5", sdk: "claude_agent", raw_provider_metadata: { value: "sonnet", resolvedModel: "claude-sonnet-5-5" }, support: { effort: { supported: true, levels: ["low", "max"] } } };
  const lookalike = { model_id: "look-alike", raw_provider_metadata: { value: "sonnet" } };
  const found = await catalog(
    ["[providers.claude_agent]", "discover = true", "[providers.openrouter]", 'api_key_env = "K"', "discover = true"],
    { claude_agent: [sonnet], openrouter: [lookalike] },
  );
  const shown = (name: string) => {
    const model = found.model(name);
    return [model.qualifiedName, model.modelId, "upstreamModelId" in model, model.upstreamModelId, model.support?.effort?.levels];
  };
  const full = ["claude_agent:claude-sonnet-5-5", "claude-sonnet-5-5", false, undefined, ["low", "max"]];
  expect(shown("claude_agent:sonnet")).toEqual(["claude_agent:sonnet", "sonnet", true, "claude-sonnet-5-5", ["low", "max"]]);
  expect(shown("sonnet")).toEqual(["claude_agent:sonnet", "sonnet", true, "claude-sonnet-5-5", ["low", "max"]]);
  expect([shown("claude_agent:claude-sonnet-5-5"), shown("claude_agent:claude-sonnet-5-5[1m]"), shown("claude-sonnet-5-5[1m]")]).toEqual([full, full, full]);
  expect(shown("openrouter:sonnet")).toEqual(["openrouter:sonnet", "sonnet", false, undefined, undefined]);
  expect(shown("claude_agent:opus")).toEqual(["claude_agent:opus", "opus", false, undefined, undefined]);
});
