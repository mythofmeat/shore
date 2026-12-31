import { expect, spyOn, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { loadConfig, type LoadedConfig } from "../src/config/loader.ts";
import { NO_CHAT_MODELS_MESSAGE } from "../src/config/models.ts";
import { emptyPreferences, saveCharacterPreferences, saveGlobalPreferences, type SamplerSettings } from "../src/config/preferences.ts";
import { NO_PRIOR_CONTEXT } from "../src/engine/segments.ts";
import { buildGenerationRequest, ImagesUnsupportedError, modelFor, NoModelError } from "../src/handler/setup.ts";
import { recordContextSize } from "../src/llm/context_sizes.ts";
import { CACHE_VERSION, cachePath, writeCache } from "../src/llm/discovery.ts";
import { recordRefusedThinkingLevel } from "../src/llm/thinking_levels.ts";
import { shoreLog } from "../src/log.ts";
import { rejectionOf } from "./support/outcome.ts";
import { PROMPT_LIST_TOML } from "./support/prompt_list.ts";
import { testTmp } from "./support/tmp.ts";

async function configWith(toml: string[], discovered: string[] = []): Promise<LoadedConfig> {
  const root = await mkdtemp(testTmp("shore-generation-model-"));
  await writeFile(join(root, "config.toml"), `${toml.join("\n")}\n`);
  const config = loadConfig(join(root, "config.toml"), {
    env: { SHORE_CONFIG_DIR: root, XDG_DATA_HOME: join(root, "data"), XDG_CACHE_HOME: join(root, "cache"), XDG_RUNTIME_DIR: join(root, "run") },
    onWarn: () => {},
  });
  await writeCache(cachePath(config.dirs.cache, "openrouter"), {
    version: CACHE_VERSION, provider_key: "openrouter", fetched_at: "2026-11-12T10:00:00Z",
    models: discovered.map((id) => ({ provider_key: "openrouter", model_id: id, sdk: "openai", discovered_at: "2026-11-12T10:00:00Z" })),
  });
  return config;
}

const refusal = async (config: LoadedConfig): Promise<string> => String(await rejectionOf(Promise.resolve().then(() => modelFor(config, "ada", {}))));

test("a reply's model is the one the config names even when its provider hides it, else the first chat model, and without any it says there is none, or that the one named isn't found", async () => {
  const config = await configWith(['[providers.openrouter]', 'api_key_env = "K"', "discover = true", 'ignore_models = ["tucked-*"]', '[chat."openrouter:written"]', "max_output_tokens = 100"], ["tucked-away"]);
  config.app.chat.model = "openrouter:tucked-away";
  expect(modelFor(config, "ada", {}).qualifiedName).toBe("openrouter:tucked-away");
  config.app.chat.model = undefined;
  expect(modelFor(config, "ada", {}).qualifiedName).toBe("openrouter:written");

  const empty = await configWith([]);
  empty.app.chat.model = undefined;
  expect(await refusal(empty)).toBe(`NoModelError: ${NO_CHAT_MODELS_MESSAGE}`);
  empty.app.chat.model = "nowhere:m";
  expect(await refusal(empty)).toBe('EffectiveCatalogError: model "nowhere:m" not found in static catalog or discovered models');
});

test("a reply isn't made when the config names its model without the provider and two have it, though one of them hides it", async () => {
  const config = await configWith(['[providers.openrouter]', 'api_key_env = "K"', "discover = true", 'ignore_models = ["m"]', "[providers.nanogpt]", 'api_key_env = "K"', "discover = true"], ["m"]);
  await writeCache(cachePath(config.dirs.cache, "nanogpt"), {
    version: CACHE_VERSION, provider_key: "nanogpt", fetched_at: "2026-11-12T10:00:00Z",
    models: [{ provider_key: "nanogpt", model_id: "m", sdk: "nanogpt", discovered_at: "2026-11-12T10:00:00Z" }],
  });
  config.app.chat.model = "m";
  expect(await refusal(config)).toBe('EffectiveCatalogError: model name "m" is ambiguous across providers: nanogpt:m, openrouter:m');
});

test("a reply's model, when it is the first chat model and the config gives it no context size, takes the one its provider reported", async () => {
  const config = await configWith(["[providers.agy]", '[chat."agy:carbon"]']);
  config.app.chat.model = undefined;
  recordContextSize(config.dirs.cache, "agy", "carbon", 1_048_576);
  expect(modelFor(config, "ada", {}).maxContextTokens).toBe(1_048_576);
});

test("a reply leaves out a saved setting that its model doesn't take, an effort that Google has refused among them, and says so once for as long as the config stays as it is", async () => {
  const config = await configWith(["[providers.gemini]", 'api_key_env = "K"', 'reasoning_effort = "low"', "[chat]", 'model = "gemini:gemini-4-carbon"']);
  saveGlobalPreferences(config.dirs.data, { ...emptyPreferences(), models: new Map([["gemini:gemini-4-carbon", { sampler: { reasoningEffort: "xhigh", temperature: 0.3 } }]]) });
  const settings = () => { const { reasoningEffort, temperature } = modelFor(config, "ada", {}); return [reasoningEffort, temperature]; };
  expect(settings()).toEqual(["xhigh", 0.3]);
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    recordRefusedThinkingLevel(config.dirs.cache, "gemini", "gemini-4-carbon", "xhigh");
    warned.mockClear();
    expect([settings(), settings()]).toEqual([["low", 0.3], ["low", 0.3]]);
    expect(warned.mock.calls.map((call) => String(call[0]))).toEqual(["shore: dropping `reasoning_effort` for model gemini-4-carbon (sdk gemini): the provider reports that this model does not accept it"]);
  } finally {
    warned.mockRestore();
  }
});

test("a reply is asked for with the settings that are closest to the character: its own for the model, then everyone's, then the config's for the model and for the provider", async () => {
  const LARGE = "openrouter:acme/large";
  const asked = async (config: LoadedConfig, character: string, model = LARGE) => {
    config.app.chat.model = model;
    const { request } = await buildGenerationRequest({
      engine: { messages: () => [], messagesThroughLastUserTurn: () => [], priorContext: () => NO_PRIOR_CONTEXT },
      dataDir: config.dirs.data, charName: character, config, resolved: modelFor(config, character, {}), regen: false, mcpRegistry: { toolDefsFiltered: () => [] },
    });
    return [request.max_tokens, request.temperature];
  };
  const saved = (sampler: SamplerSettings) => ({ ...emptyPreferences(), models: new Map([[LARGE, { sampler }]]) });
  const provider = [PROMPT_LIST_TOML, "[providers.openrouter]", 'api_key_env = "K"', "discover = true"];
  expect(await asked(await configWith(provider), "ada")).toEqual([32_768, undefined]);
  expect(await asked(await configWith([...provider, "max_output_tokens = 1000"]), "ada")).toEqual([1000, undefined]);
  const config = await configWith([...provider, "max_output_tokens = 1000", `[chat."${LARGE}"]`, "max_output_tokens = 2000"]);
  expect(await asked(config, "ada")).toEqual([2000, undefined]);
  saveGlobalPreferences(config.dirs.data, saved({ maxOutputTokens: 3000 }));
  expect(await asked(config, "ada")).toEqual([3000, undefined]);
  saveCharacterPreferences(config.dirs.data, "ada", saved({ maxOutputTokens: 4000, temperature: 0.8 }));
  expect([await asked(config, "ada"), await asked(config, "bea"), await asked(config, "ada", "openrouter:acme/small")]).toEqual([[4000, 0.8], [3000, undefined], [1000, undefined]]);
});

test("a reply stopped for want of a model, or by pictures its model won't take, says so under its own name", () => {
  expect([String(new ImagesUnsupportedError("chat.fixture", 1)), String(new NoModelError("no model chosen"))]).toEqual([
    "ImagesUnsupportedError: chat.fixture does not accept images, so the attachment was not sent. Switch to a vision-capable model and send again.",
    "NoModelError: no model chosen",
  ]);
});
