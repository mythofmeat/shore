import { describe, expect, test } from "bun:test";

import { claudeLoginSettingsOf, findProviderName, isVisible, ProviderRegistry } from "../src/config/providers.ts";

const refusalOf = (section: Record<string, unknown>): string => {
  try {
    ProviderRegistry.fromSection(section);
  } catch (error) {
    return String(error);
  }
  return "accepted";
};

describe("ignore_models", () => {
  test("a pattern's stars stand for any run of characters, and its parts are found in order without overlapping", () => {
    const cases: [string, string, boolean][] = [
      ["glm-4", "glm-4", true],
      ["glm-4", "glm-45", false],
      ["glm*", "a-glm", false],
      ["*-4", "glm-45", false],
      ["ab*ba", "aba", false],
      ["ab*ba", "abba", true],
      ["a*b*b", "ab", false],
      ["a*b*c", "axc", false],
      ["a*b*c", "abc", true],
      ["a*b*c*d", "abxd", false],
      ["a*b*b*c", "abc", false],
      ["a*b*b*c", "abbc", true],
      ["a**b", "ab", true],
    ];
    expect(cases.map(([pattern, id]) => !isVisible([pattern], id))).toEqual(cases.map(([, , hidden]) => hidden));
  });

  test("a pattern with a ! brings back what an earlier one hid, and of the patterns that fit a model the last one counts", () => {
    const cases: [string[], string, boolean][] = [
      [["*:free"], "acme/tiny:free", false],
      [["*:free"], "acme/large", true],
      [["*", "!acme/*"], "acme/large", true],
      [["*", "!acme/*"], "other/large", false],
      [["!acme/*", "*"], "acme/large", false],
      [["*", "!acme/*", "*:free"], "acme/tiny:free", false],
    ];
    expect(cases.map(([patterns, id]) => isVisible(patterns, id))).toEqual(cases.map(([, , offered]) => offered));
  });
});

describe("the provider registry", () => {
  test("holds each provider in the order of its name, and counts them", () => {
    const registry = ProviderRegistry.fromSection({ b: {}, B: {}, a: {} });
    expect([registry.entries().map(([name]) => name), registry.size]).toEqual([["B", "a", "b"], 3]);
    expect(ProviderRegistry.fromSection(undefined).size).toBe(0);
  });

  test("a provider sold by subscription is one unless it says otherwise, and any other is not", () => {
    const registry = ProviderRegistry.fromSection({ "opencode-go": {}, "zai-sub": { subscription: false }, openai: {}, agy: {}, claude_agent: {} });
    expect(registry.subscriptionSettings()).toEqual([["agy", true], ["claude_agent", true], ["openai", false], ["opencode-go", true], ["zai-sub", false]]);
  });

  test("a setting it doesn't know is refused with every setting a provider and a key can have", () => {
    expect(refusalOf({ x: { bogus: 1 } })).toBe(
      "ProviderRegistryError: providers.x: unknown field `bogus`, expected one of `enabled`, `subscription`, `no_auth`, `shore_bash`, `pin`, `sdk`, " +
        "`base_url`, `api_key_env`, `keys`, `discover`, `ignore_models`, `max_context_tokens`, `max_output_tokens`, `temperature`, " +
        "`top_p`, `reasoning_effort`, `reasoning_budget_tokens`, `cache_ttl`, `reasoning_replay`, `max_tool_rounds`, `openrouter_routing`, " +
        "`gemini_thinking_mode`, `zai_clear_reasoning`, `supports_images`",
    );
    expect(refusalOf({ x: { keys: [{ name: "work", bogus: 1 }] } })).toBe(
      "ProviderRegistryError: providers.x.keys[0]: unknown field `bogus`, expected one of `name`, `api_key_env`, `enabled`, " +
        "`warn_on_fallback`, `spend_limit_usd`, `spend_period`, `dir`",
    );
  });
});

describe("naming a provider", () => {
  test("the exact name wins, and otherwise case and dashes are ignored as long as only one provider matches", () => {
    expect(findProviderName(["open-router", "open_router"], "open_router")).toBe("open_router");
    expect(findProviderName(["Open-Router"], "open_router")).toBe("Open-Router");
    expect(findProviderName(["open-router", "open_router"], "OPEN-ROUTER")).toBeUndefined();
    expect(findProviderName(["anthropic"], "openai")).toBeUndefined();
  });
});

describe("Claude logins", () => {
  test("come from the claude_agent provider when there is one, else from the first provider that signs in, else from none", () => {
    const settings = (section: Record<string, unknown>) => claudeLoginSettingsOf(ProviderRegistry.fromSection(section));
    expect(settings({ aaa: { sdk: "claude_agent" }, claude_agent: { keys: [{ name: "home" }] } })).toEqual({
      provider: "claude_agent",
      logins: [{ name: "home" }],
    });
    expect(settings({ openai: {}, work: { sdk: "claude_agent", keys: [{ name: "me", dir: "me-2" }] } })).toEqual({
      provider: "work",
      logins: [{ name: "me", dir: "me-2" }],
    });
    expect(settings({ openai: {} })).toEqual({ provider: "claude_agent", logins: [] });
  });
});
