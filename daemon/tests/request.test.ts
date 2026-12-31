import { describe, expect, test } from "bun:test";

import { buildRequest, buildRequestWithProviderKeys, MissingApiKey, parseDurationMs, providerOptionsFor, pushAssistantBlocks, thinkingEnabled, type ResolvedModel } from "../src/llm/request";
import { type ProviderEntry } from "../src/llm/credentials";
import type { ProviderOptions, SidecarRequest, ThinkingReplay } from "../src/llm/types";
import { Texts } from "../src/texts/texts.ts";

function model(over: Partial<ResolvedModel> = {}): ResolvedModel {
  return {
    name: "fixture",
    qualifiedName: "chat.fixture",
    providerKey: "openrouter",
    provider_key: "openrouter",
    sdk: "openai",
    model_id: "vendor/model",
    ...over,
  } as unknown as ResolvedModel;
}

const INPUTS = { texts: new Texts(), messages: [], replay: "all" as ThinkingReplay };

describe("finding the key in the environment", () => {

  test("an unset variable is an error naming it, never a silent empty key", () => {
    expect(() => buildRequest(model({ api_key_env: "ABSENT_VAR" }), INPUTS, {})).toThrow(
      MissingApiKey,
    );
    try {
      buildRequest(model({ api_key_env: "ABSENT_VAR" }), INPUTS, {});
      throw new Error("should have thrown");
    } catch (e) {
      expect((e as MissingApiKey).variable).toBe("ABSENT_VAR");
      expect((e as Error).message).toContain("ABSENT_VAR");
    }
  });
});

describe("choosing among a provider's configured keys", () => {
  const env: NodeJS.ProcessEnv = {
    FIX_FALLBACK: "sk-fallback",
    FIX_LEGACY: "sk-legacy",
    OPENROUTER_API_KEY: "sk-openrouter-default",
  };
  const key = (name: string, e: string, enabled = true) => ({
    name,
    env: e,
    enabled,
    warn_on_fallback: false,
  });
  const entry = (keys: ReturnType<typeof key>[], enabled = true): ProviderEntry => ({
    enabled,
    keys,
  });

  test("a disabled provider is an error, not an ambient lookup", () => {
    expect(() => buildRequestWithProviderKeys(model(), entry([], false), INPUTS, env)).toThrow(
      MissingApiKey,
    );
    expect(() => buildRequestWithProviderKeys(model(), entry([], false), INPUTS, env)).toThrow("Provider 'openrouter' has no enabled keys. Enable or add one in Settings › Providers.");
  });

  test("the first key whose variable is set is used, and when none is, the last one tried is named", () => {
    const keys = [key("first", "FIX_UNSET_ONE"), key("second", "FIX_FALLBACK"), key("third", "FIX_LEGACY")];
    const built = buildRequestWithProviderKeys(model(), entry(keys), INPUTS, env);
    expect([built.api_key_name, built.request.api_key]).toEqual(["second", "sk-fallback"]);
    const missing = (() => {
      try {
        buildRequestWithProviderKeys(model(), entry([key("first", "FIX_UNSET_ONE"), key("second", "FIX_UNSET_TWO")]), INPUTS, env);
      } catch (e) {
        return e;
      }
      return undefined;
    })();
    expect(missing).toBeInstanceOf(MissingApiKey);
    expect((missing as MissingApiKey).variable).toBe("FIX_UNSET_TWO");
  });

  test("a subscription sdk is billed to the subscription, not to a key that happens to be set", () => {
    const built = buildRequestWithProviderKeys(
      model({ provider_key: "anthropic", sdk: "claude_agent" }),
      entry([key("primary", "ANTHROPIC_API_KEY")]),
      INPUTS,
      { ...env, ANTHROPIC_API_KEY: "sk-ant-would-be-billed" },
    );
    expect(built.request.api_key).toBe("");
    expect(built.api_key_name).toBe("subscription");
  });

  test("a model on agy is sent no key under any provider name, with or without an entry for the provider, and a provider that is off still refuses it", () => {
    const google = model({ provider_key: "google", sdk: "agy" });
    for (const provider of [undefined, entry([]), entry([key("unset", "FIX_UNSET_ONE")]), entry([key("set", "FIX_FALLBACK")])]) {
      const built = buildRequestWithProviderKeys(google, provider, INPUTS, env);
      expect([built.api_key_name, built.request.api_key, built.request.sdk]).toEqual(["none", "", "agy"]);
    }
    expect(() => buildRequestWithProviderKeys(google, entry([], false), INPUTS, env)).toThrow("Provider 'google' has no enabled keys. Enable or add one in Settings › Providers.");
  });
});

describe("the settings a provider is handed with a request", () => {
  const withSettings = (settings: Partial<ResolvedModel>): ResolvedModel => ({
    name: "m", qualified_name: "p:m", category: "chat", provider_key: "p", sdk: "openai", model_id: "m", ...settings,
  });

  test("each of a model's reasoning and vendor settings is handed over when it is set and left out when it is not", () => {
    expect(providerOptionsFor(withSettings({}))).toBeUndefined();
    expect(providerOptionsFor(withSettings({ openrouter_routing: null }))).toBeUndefined();
    const each: [Partial<ResolvedModel>, ProviderOptions][] = [
      [{ reasoning_effort: "high" }, { reasoning_effort: "high" }],
      [{ reasoning_effort: "off" }, { reasoning_effort: "off", thinking_enabled: false }],
      [{ reasoning_effort: "off", thinking_off: "between_tools" }, { reasoning_effort: "off", thinking_enabled: false, thinking_off: "between_tools" }],
      [{ reasoning_effort: "high", thinking_off: "disabled" }, { reasoning_effort: "high" }],
      [{ reasoning_budget_tokens: 2048 }, { reasoning_budget_tokens: 2048 }],
      [{ reasoning_budget_tokens: 0 }, { reasoning_budget_tokens: 0 }],
      [{ cache_ttl: "1h" }, { cache_ttl: "1h" }],
      [{ openrouter_routing: { order: ["a"] } }, { openrouter_routing: { order: ["a"] } }],
      [{ gemini_thinking_mode: "auto" }, { gemini_thinking_mode: "auto" }],
      [{ zai_clear_reasoning: false }, { zai_clear_reasoning: false }],
    ];
    for (const [setting, handed] of each) expect(providerOptionsFor(withSettings(setting))).toStrictEqual(handed);
    const all = { reasoning_effort: "low", reasoning_budget_tokens: 1024, cache_ttl: "5m", openrouter_routing: { only: ["z"] }, gemini_thinking_mode: "level" as const, zai_clear_reasoning: true };
    expect(providerOptionsFor(withSettings(all))).toStrictEqual(all);
  });

  test("a call counts as thinking when it has a reasoning budget above zero or an effort, and never once thinking is turned off", () => {
    expect([
      thinkingEnabled(undefined), thinkingEnabled({}), thinkingEnabled({ reasoning_budget_tokens: 0 }), thinkingEnabled({ reasoning_budget_tokens: 1 }),
      thinkingEnabled({ reasoning_effort: "low" }), thinkingEnabled({ reasoning_budget_tokens: 2048, thinking_enabled: false }), thinkingEnabled({ reasoning_effort: "high", thinking_enabled: false }),
    ]).toEqual([false, false, false, true, true, false, false]);
  });
});

describe("what a built request carries", () => {
  const built = (over: Partial<ResolvedModel>) => buildRequest(model({ api_key_env: "KEY", ...over }), INPUTS, { KEY: "sk" }).request;

  test("its base URL, temperature and top_p when the model has them, and no such fields when it doesn't", () => {
    const set = built({ base_url: "https://llm.example/v1", temperature: 0.4, top_p: 0.9 });
    expect([set.base_url, set.temperature, set.top_p]).toEqual(["https://llm.example/v1", 0.4, 0.9]);
    expect(["base_url", "temperature", "top_p"].filter((key) => key in built({}))).toEqual([]);
    expect(built({ temperature: 0 }).temperature).toBe(0);
  });

  test("a NanoGPT model on the Gemini sdk is refused before any request is made", () => {
    expect(() => built({ provider_key: "nanogpt", sdk: "gemini" })).toThrow("NanoGPT does not expose the native Gemini API");
  });
});

describe("a duration written in settings", () => {
  test("is read in milliseconds, seconds, minutes, hours or days, and anything else is no duration", () => {
    expect(["250ms", "1.5s", "5m", "2h", "1d", "1h30m", "1h 30m", "5", "5w", "1h30", "soon", "off", ""].map(parseDurationMs)).toStrictEqual([
      250, 1500, 300_000, 7_200_000, 86_400_000, 5_400_000, 5_400_000, undefined, undefined, undefined, undefined, undefined, undefined,
    ]);
  });

  test("sets how often a model's cache is kept warm, and off, nothing or nonsense keeps nothing warm", () => {
    const built = (over: Partial<ResolvedModel>) => buildRequest(model({ api_key_env: "KEY", ...over }), INPUTS, { KEY: "sk" });
    expect(built({ cache_keepalive: "30m", cache_keepalive_pings: 2 })).toMatchObject({ keepalive_interval_ms: 1_800_000, keepalive_pings: 2 });
    for (const over of [{ cache_keepalive: "off" }, {}, { cache_keepalive: "soon" }]) expect(built(over)).not.toHaveProperty("keepalive_interval_ms");
  });
});

describe("a reply added to a request", () => {
  test("is credited to the request's model, and to its provider when it names one", () => {
    const request = (over: Partial<SidecarRequest> = {}): SidecarRequest => ({ sdk: "openai", model: "m", api_key: "k", max_tokens: 1, reasoning_replay: "all", messages: [], ...over });
    const content = [{ type: "text" as const, text: "hi" }];
    const named = request({ provider_key: "p" });
    const unnamed = request();
    pushAssistantBlocks(named, content);
    pushAssistantBlocks(unnamed, content);
    expect(named.messages).toStrictEqual([{ role: "assistant", content, provider_key: "p", model: "m" }]);
    expect(unnamed.messages).toStrictEqual([{ role: "assistant", content, model: "m" }]);
  });
});
