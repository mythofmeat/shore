import { expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { listEffectiveModels } from "../src/config/effective_catalog.ts";
import { loadConfig, type LoadedConfig } from "../src/config/loader.ts";
import { toRequestModel } from "../src/config/models.ts";
import { modelFor } from "../src/handler/setup.ts";
import { CACHE_VERSION, cachePath, writeCache } from "../src/llm/discovery.ts";
import { buildAnthropicParams } from "../src/llm/providers/anthropic.ts";
import { buildRequestWithResolvedKey, providerOptionsFor, type ResolvedModel } from "../src/llm/request.ts";
import { reasoningSuggestions } from "../src/llm/settings.ts";
import { Texts } from "../src/texts/texts.ts";
import { testTmp } from "./support/tmp.ts";

const TYPES = {
  "claude-turns-off": { adaptive: true, enabled: false, disabled: true, between_tools: false },
  "claude-thinks-between": { adaptive: true, enabled: false, disabled: false, between_tools: true },
  "claude-always-thinks": { adaptive: true, enabled: false, disabled: false, between_tools: false },
};

async function configured(...lines: string[]): Promise<LoadedConfig> {
  const root = await mkdtemp(testTmp("shore-thinking-off-"));
  const path = join(root, "config.toml");
  await writeFile(path, ["[providers.anthropic]", 'api_key_env = "K"', "discover = true", ...lines].join("\n"));
  const config = loadConfig(path, {
    env: { SHORE_CONFIG_DIR: root, XDG_DATA_HOME: join(root, "data"), XDG_CACHE_HOME: join(root, "cache"), XDG_RUNTIME_DIR: join(root, "run") },
    onWarn: () => {},
  });
  await writeCache(cachePath(config.dirs.cache, "anthropic"), {
    version: CACHE_VERSION, provider_key: "anthropic", fetched_at: "2026-12-01T10:00:00Z",
    models: Object.entries(TYPES).map(([id, thinking]) => ({
      provider_key: "anthropic", model_id: id, sdk: "anthropic", discovered_at: "2026-12-01T10:00:00Z",
      support: { effort: { supported: true, levels: ["low", "high"] }, thinking },
    })),
  });
  return config;
}

function sent(model: ResolvedModel): unknown {
  const options = providerOptionsFor(model);
  const { request } = buildRequestWithResolvedKey(model, "k", {
    texts: new Texts(), messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }], replay: "all",
    ...(options === undefined ? {} : { providerOptions: options }),
  });
  const { thinking, output_config } = buildAnthropicParams(request);
  return { thinking, output_config };
}

test("a Claude model with the effort off is told not to think in the way it takes, even with a budget set, and as most models take it when its list doesn't say", async () => {
  const config = await configured("reasoning_budget_tokens = 4096");
  const off = (id: string): unknown => sent(toRequestModel(modelFor(config, "ada", { model: `anthropic:${id}`, effort: "off" })));
  expect(["claude-turns-off", "claude-thinks-between", "claude-unlisted"].map(off)).toEqual([
    { thinking: { type: "disabled" }, output_config: undefined },
    { thinking: { type: "between_tools" }, output_config: undefined },
    { thinking: { type: "disabled" }, output_config: undefined },
  ]);
});

test("a Claude model that always thinks isn't offered off, and goes on with its own effort when off is chosen for it", async () => {
  const config = await configured('reasoning_effort = "low"');
  const listed = listEffectiveModels(config, config.dirs.cache, true).map(({ resolved }) => [resolved.modelId, reasoningSuggestions(resolved.sdk, resolved.support)]);
  expect(Object.fromEntries(listed)).toEqual({
    "claude-turns-off": ["low", "high", "adaptive", "off"],
    "claude-thinks-between": ["low", "high", "adaptive", "off"],
    "claude-always-thinks": ["low", "high", "adaptive"],
  });
  const chosen = modelFor(config, "ada", { model: "anthropic:claude-always-thinks", effort: "off" });
  expect(sent(toRequestModel(chosen))).toEqual({ thinking: { type: "adaptive", display: "summarized" }, output_config: { effort: "low" } });
});
