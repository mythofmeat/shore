import { expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { loadConfig, type LoadedConfig } from "../src/config/loader.ts";
import { NO_CHAT_MODELS_MESSAGE } from "../src/config/models.ts";
import { ImagesUnsupportedError, NoModelError, resolveGenerationModel } from "../src/handler/setup.ts";
import { recordContextSize } from "../src/llm/context_sizes.ts";
import { CACHE_VERSION, cachePath, writeCache } from "../src/llm/discovery.ts";
import { rejectionOf } from "./support/outcome.ts";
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

test("a reply's model is the one the config names even when its provider hides it, else the first chat model, and without any it says there is none", async () => {
  const config = await configWith(['[providers.openrouter]', 'api_key_env = "K"', "discover = true", 'ignore_models = ["tucked-*"]', '[chat."openrouter:written"]', "max_output_tokens = 100"], ["tucked-away"]);
  config.app.chat.model = "openrouter:tucked-away";
  expect(resolveGenerationModel(undefined, config, {}).qualifiedName).toBe("openrouter:tucked-away");
  config.app.chat.model = undefined;
  expect(resolveGenerationModel(undefined, config, {}).qualifiedName).toBe("openrouter:written");

  const empty = await configWith([]);
  empty.app.chat.model = undefined;
  expect(String(await rejectionOf(Promise.resolve().then(() => resolveGenerationModel(undefined, empty, {}))))).toBe(`NoModelError: ${NO_CHAT_MODELS_MESSAGE}`);
});

test("a reply's model, when it is the first chat model and the config gives it no context size, takes the one its provider reported", async () => {
  const config = await configWith(["[providers.agy]", '[chat."agy:carbon"]']);
  config.app.chat.model = undefined;
  recordContextSize(config.dirs.cache, "agy", "carbon", 1_048_576);
  expect(resolveGenerationModel(undefined, config, {}).maxContextTokens).toBe(1_048_576);
});

test("a reply stopped for want of a model, or by pictures its model won't take, says so under its own name", () => {
  expect([String(new ImagesUnsupportedError("chat.fixture", 1)), String(new NoModelError("no model chosen"))]).toEqual([
    "ImagesUnsupportedError: chat.fixture does not accept images, so the attachment was not sent. Switch to a vision-capable model and send again.",
    "NoModelError: no model chosen",
  ]);
});
