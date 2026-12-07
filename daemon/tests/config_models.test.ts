import { describe, expect, spyOn, test } from "bun:test";

import { placed } from "../src/config/failure.ts";
import {
  catalogFromSections,
  defaultSdk,
  findModel,
  hardcodedProviderDefaults,
  knownContextWindow,
  readModelConfigFields,
  resolvedModelFromParts,
  type ModelConfigFields,
  type Sdk,
} from "../src/config/models.ts";
import type { DiscoveredModelSupport } from "../src/llm/discovery.ts";
import { shoreLog } from "../src/log.ts";

function warnings<T>(run: () => T): [T, string[]] {
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    const result = run();
    return [result, warned.mock.calls.map((call) => String(call[0]))];
  } finally {
    warned.mockRestore();
  }
}

const refusal = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    return String(error);
  }
  return "accepted";
};

describe("a chat model's settings", () => {
  test("every setting given reaches the model, with what its provider says it supports, and those its SDK ignores are said", () => {
    const support: DiscoveredModelSupport = { supported_parameters: ["temperature", "top_p"] };
    const fields: ModelConfigFields = {
      apiKeyEnv: "RELAY_KEY", baseUrl: "https://relay.example", maxContextTokens: 1000, maxOutputTokens: 200,
      temperature: 0.3, topP: 0.9, reasoningEffort: "high", reasoningBudgetTokens: 1024, cacheTtl: "5m",
      openrouterRouting: { order: ["a"] }, geminiThinkingMode: "auto", zaiClearReasoning: true, supportsImages: false,
      reasoningReplay: "none", maxToolRounds: 4, systemPrompt: "Be brief.",
    };
    const [model, said] = warnings(() => resolvedModelFromParts("x", "relay:x", "chat", "relay", "x", "openrouter", fields, support, true));
    expect(model).toEqual({
      name: "x", qualifiedName: "relay:x", category: "chat", providerKey: "relay", sdk: "openrouter", modelId: "x",
      ...fields, support, discoveredSupportsImages: true,
    });
    expect(said).toEqual(["cache_ttl", "gemini_thinking_mode", "zai_clear_reasoning"].map((key) => `shore: ignoring \`${key}\` for model x: the \`openrouter\` sdk does not honor it`));
  });

  test("a setting the provider refuses for the model is dropped and said once, and one left unset says nothing", () => {
    const resolved = (sdk: Sdk, fields: ModelConfigFields, support?: DiscoveredModelSupport) =>
      warnings(() => {
        const model = resolvedModelFromParts("m", "p:m", "chat", "p", "m", sdk, fields, support);
        return [model.temperature, model.topP, model.reasoningBudgetTokens, model.reasoningEffort];
      });
    const said = (key: string, sdk: string) => `shore: dropping \`${key}\` for model m (sdk ${sdk}): the provider reports that this model does not accept it`;

    expect(resolved("anthropic", { temperature: 0.3, topP: 0.9, reasoningBudgetTokens: 1024 })).toEqual([
      [undefined, undefined, 1024, undefined],
      [said("temperature", "anthropic"), said("top_p", "anthropic")],
    ]);
    expect(resolved("anthropic", {})).toEqual([[undefined, undefined, undefined, undefined], []]);
    expect(resolved("anthropic", { reasoningBudgetTokens: 1024 }, { thinking: { enabled: false } })).toEqual([
      [undefined, undefined, undefined, undefined],
      [said("reasoning_budget_tokens", "anthropic")],
    ]);
    expect(resolved("claude_agent", { reasoningEffort: "turbo" })).toEqual([
      [undefined, undefined, undefined, undefined],
      [said("reasoning_effort", "claude_agent")],
    ]);
    expect(resolved("claude_agent", { reasoningEffort: "high" })).toEqual([[undefined, undefined, undefined, "high"], []]);
    expect(resolved("openai", { temperature: 0.3, reasoningEffort: "turbo" })).toEqual([[0.3, undefined, undefined, "turbo"], []]);
  });

  test("an Anthropic model keeps its cache for an hour unless it says otherwise, and others keep theirs as their provider does", () => {
    const catalog = catalogFromSections({ "anthropic:claude-x": {}, "anthropic:claude-y": { cache_ttl: "5m" }, "openai:gpt-x": {} });
    expect([...catalog.chat.values()].map((model) => [model.qualifiedName, model.cacheTtl ?? null])).toEqual([
      ["anthropic:claude-x", "1h"],
      ["anthropic:claude-y", "5m"],
      ["openai:gpt-x", null],
    ]);
  });

  test("a NanoGPT model can't use the native Gemini API", () => {
    expect(refusal(() => catalogFromSections({ "nanogpt:gemini-3": { sdk: "gemini" } }))).toBe(
      'CatalogError: failed to parse model entry [chat.nanogpt.gemini-3]: NanoGPT does not expose the native Gemini API; use sdk = "nanogpt" for Gemini models (OpenAI-compatible chat completions)',
    );
  });

  test("a setting of the wrong kind names what it was, and a setting it doesn't know lists every setting it does", () => {
    const settingRefusal = (table: Record<string, unknown>): string => {
      const read = readModelConfigFields(table);
      return "err" in read ? placed(read) : "accepted";
    };
    expect(settingRefusal({ sdk: ["anthropic"] })).toBe("sdk: invalid type: sequence, expected string");
    expect(settingRefusal({ system_prompt: null })).toBe("system_prompt: invalid type: unit `null`, expected string");
    expect(settingRefusal({ bogus: 1 })).toBe(
      "unknown field `bogus`, expected one of `max_context_tokens`, `max_output_tokens`, `temperature`, `top_p`, `reasoning_effort`, " +
        "`reasoning_budget_tokens`, `cache_ttl`, `reasoning_replay`, `max_tool_rounds`, `openrouter_routing`, `gemini_thinking_mode`, " +
        "`zai_clear_reasoning`, `supports_images`, `system_prompt`, `sdk`, `api_key_env`, `base_url`",
    );
  });
});

describe("finding a model", () => {
  const catalog = catalogFromSections({ "anthropic:claude-x": {}, "openrouter:claude-x": {}, "openai:gpt-x": {} });

  test("by its provider and id, or by its id alone when only one provider has it", () => {
    expect([findModel(catalog, "openrouter:claude-x").qualifiedName, findModel(catalog, "gpt-x").qualifiedName]).toEqual(["openrouter:claude-x", "openai:gpt-x"]);
  });

  test("by an id two providers have, or one none has, is refused saying so", () => {
    expect(refusal(() => findModel(catalog, "claude-x"))).toBe('CatalogError: ambiguous model name "claude-x" — found in: anthropic:claude-x, openrouter:claude-x');
    expect(refusal(() => findModel(catalog, "gpt-y"))).toBe('CatalogError: model "gpt-y" not found');
  });
});

describe("what a provider's models start from", () => {
  test("each known provider has its own sdk, key variable, address and limits, and any other starts from nothing", () => {
    const limits = { maxOutputTokens: 32768, maxContextTokens: 200_000 };
    const keys = ["claude_agent", "agy", "anthropic", "openrouter", "deepseek", "moonshot", "moonshotai", "gemini", "xai", "zhipuai", "zai-api", "zai-sub", "nanogpt", "opencode-go", "local"];
    expect(keys.map((key) => [key, hardcodedProviderDefaults(key).fields])).toEqual([
      ["claude_agent", { sdk: "claude_agent" }],
      ["agy", { sdk: "agy" }],
      ["anthropic", { ...limits, sdk: "anthropic", apiKeyEnv: "ANTHROPIC_API_KEY" }],
      ["openrouter", { ...limits, sdk: "openrouter", apiKeyEnv: "OPENROUTER_API_KEY", baseUrl: "https://openrouter.ai/api/v1" }],
      ["deepseek", { ...limits, sdk: "deepseek", apiKeyEnv: "DEEPSEEK_API_KEY", baseUrl: "https://api.deepseek.com/v1" }],
      ["moonshot", { ...limits, sdk: "moonshot", apiKeyEnv: "MOONSHOT_API_KEY", baseUrl: "https://api.moonshot.ai/v1" }],
      ["moonshotai", { ...limits, sdk: "moonshot", apiKeyEnv: "MOONSHOT_API_KEY", baseUrl: "https://api.moonshot.ai/v1" }],
      ["gemini", { ...limits, sdk: "gemini", apiKeyEnv: "GEMINI_API_KEY" }],
      ["xai", { ...limits, sdk: "openai", apiKeyEnv: "XAI_API_KEY", baseUrl: "https://api.x.ai/v1" }],
      ["zhipuai", { ...limits, sdk: "openai", apiKeyEnv: "ZAI_API_KEY", baseUrl: "https://open.bigmodel.cn/api/paas/v4" }],
      ["zai-api", { ...limits, sdk: "zai", apiKeyEnv: "ZAI_API_KEY", baseUrl: "https://api.z.ai/api/paas/v4", zaiClearReasoning: false }],
      ["zai-sub", { ...limits, sdk: "zai", apiKeyEnv: "ZAI_API_KEY", baseUrl: "https://api.z.ai/api/coding/paas/v4", zaiClearReasoning: false }],
      ["nanogpt", { ...limits, sdk: "nanogpt", apiKeyEnv: "NANOGPT_API_KEY", baseUrl: "https://nano-gpt.com/api/v1" }],
      ["opencode-go", { ...limits, apiKeyEnv: "OPENCODE_API_KEY", baseUrl: "https://opencode.ai/zen/go/v1" }],
      ["local", {}],
    ]);
    expect(keys.map(defaultSdk)).toEqual([
      "claude_agent", "agy", "anthropic", "openrouter", "deepseek", "moonshot", "moonshot", "gemini", "openai", "openai", "zai", "zai", "nanogpt", "openai", "openai",
    ]);
  });

  test("a Claude model's context window is known from its name, a million tokens for those that take one, and only for Claude's own SDKs", () => {
    const cases: [Sdk | undefined, string][] = [
      ["anthropic", "claude-opus-4-6"],
      ["claude_agent", "claude-sonnet-4-5"],
      ["claude_agent", "claude-sonnet-4-5[1m]"],
      ["anthropic", "gpt-x"],
      ["openai", "claude-opus-4-6"],
      [undefined, "claude-opus-4-6"],
    ];
    expect(cases.map(([sdk, id]) => knownContextWindow(sdk, id) ?? null)).toEqual([1_000_000, 200_000, 1_000_000, null, null, null]);
  });
});
