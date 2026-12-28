import { expect, test } from "bun:test";

import type { SamplerSettings } from "../src/config/preferences.ts";
import type { DiscoveredModelSupport } from "../src/llm/discovery.ts";
import { applySamplerValue, parsedSettingValue, samplerToWire, settingApplicability, settingSchema, validateSetting } from "../src/llm/settings.ts";
import type { Sdk } from "../src/llm/types.ts";

const SDKS: readonly Sdk[] = ["anthropic", "claude_agent", "openai", "openrouter", "gemini", "zai", "deepseek", "moonshot", "nanogpt", "agy"];

const parsed = (key: string, values: unknown[]): unknown[] => values.map((value) => parsedSettingValue(key, value));

function offered(sdk: Sdk, support?: DiscoveredModelSupport): [string | undefined, boolean | undefined] {
  const entry = settingSchema(sdk, support).find((setting) => setting.key === "reasoning_effort");
  return [entry?.suggestions.join(" "), entry?.allow_custom];
}

test("a number setting takes a number or a numeral, and refuses anything else by saying what it got", () => {
  expect(parsed("temperature", [0.7, " 1.5 ", "  ", "warm", true, Number.POSITIVE_INFINITY])).toStrictEqual([
    { value: 0.7 },
    { value: 1.5 },
    { error: 'temperature must be a number, got "  "' },
    { error: 'temperature must be a number, got "warm"' },
    { error: "temperature must be a number, got true" },
    { error: "temperature must be a number, got null" },
  ]);
});

test("a whole-number setting takes 0 up to 4294967295, as a number or a numeral", () => {
  const refused = (shown: string): { error: string } => ({ error: `max_output_tokens must be a non-negative integer fitting in u32, got ${shown}` });

  expect(parsed("max_output_tokens", [0, " 64 ", 4294967295, 4294967296, -1, 1.5, "", true])).toStrictEqual([
    { value: 0 }, { value: 64 }, { value: 4294967295 }, refused("4294967296"), refused("-1"), refused("1.5"), refused('""'), refused("true"),
  ]);
  expect(parsed("max_tool_rounds", [8, 0])).toStrictEqual([{ value: 8 }, { error: "max_tool_rounds must be >= 1; unset it (null) for unlimited" }]);
  expect(parsed("cache_keepalive_pings", [2, "3", 0])).toStrictEqual([{ value: 2 }, { value: 3 }, { error: "cache_keepalive_pings must be a whole number >= 1; got 0" }]);
});

test("a yes-or-no setting takes a boolean or a word for one, in any case and spacing", () => {
  expect(parsed("supports_images", [true, false, " Yes ", "on", "TRUE", "no", "Off", "false", "maybe", 1])).toStrictEqual([
    { value: true }, { value: false }, { value: true }, { value: true }, { value: true }, { value: false }, { value: false }, { value: false },
    { error: 'supports_images must be a boolean, got "maybe"' },
    { error: "supports_images must be a boolean, got 1" },
  ]);
});

test("a reasoning effort is any word, trimmed, with none, disable and disabled all meaning off", () => {
  expect(parsed("reasoning_effort", [" High ", "None", "disable", "DISABLED", "  ", 5])).toStrictEqual([
    { value: "High" }, { value: "off" }, { value: "off" }, { value: "off" },
    { error: "reasoning_effort must be a non-empty string" },
    { error: "reasoning_effort must be a string, got 5" },
  ]);
});

test("reasoning replay is all or none, from a boolean or a word for one", () => {
  expect(parsed("reasoning_replay", [true, false, " ALL ", "yes", "on", "true", "none", "no", "off", "false", "some", 3])).toStrictEqual([
    { value: "all" }, { value: "none" }, { value: "all" }, { value: "all" }, { value: "all" }, { value: "all" },
    { value: "none" }, { value: "none" }, { value: "none" }, { value: "none" },
    { error: 'reasoning_replay must be "all" or "none"; got "some"' },
    { error: 'reasoning_replay must be "all" or "none"; got 3' },
  ]);
});

test("a cache TTL is a positive duration, written back the way shore writes durations", () => {
  expect(parsed("cache_ttl", ["300s", "1h", "0s", "soon", 5])).toStrictEqual([
    { value: "5m" }, { value: "1h" },
    { error: "cache_ttl: cache_ttl must be > 0" },
    { error: "cache_ttl: invalid duration suffix: soon" },
    { error: "cache_ttl must be a string, got 5" },
  ]);
  expect(parsed("cache_keepalive", ["soon", 5])).toStrictEqual([
    { error: "cache_keepalive: invalid duration suffix: soon" },
    { error: "cache_keepalive must be a string, got 5" },
  ]);
});

test("the sdk and gemini thinking mode settings take only the names shore knows", () => {
  expect(parsed("sdk", ["openai", "OpenAI", 5])).toStrictEqual([
    { value: "openai" },
    { error: 'sdk must be one of "anthropic", "openai", "openrouter", "gemini", "zai", "deepseek", "moonshot", "claude_agent", "nanogpt", "agy"; got "OpenAI"' },
    { error: "sdk must be a string, got 5" },
  ]);
  expect(parsed("gemini_thinking_mode", ["level", "fast"])).toStrictEqual([{ value: "level" }, { error: "gemini_thinking_mode must be auto, budget, or level" }]);
});

test("OpenRouter routing is an object, given as one or as JSON text, holding nothing TOML can't write", () => {
  expect(parsed("openrouter_routing", ['{"order":["a","b"],"allow_fallbacks":false}', { sort: { by: "price" } }])).toStrictEqual([
    { value: { order: ["a", "b"], allow_fallbacks: false } },
    { value: { sort: { by: "price" } } },
  ]);
  expect(parsed("openrouter_routing", [{ order: ["a", null] }, { sort: { by: null } }, '{"only":null}'])).toStrictEqual(
    Array.from({ length: 3 }, () => ({ error: "openrouter_routing must be a TOML-compatible object: unsupported unit type" })),
  );
  expect(parsed("openrouter_routing", ["not json", "[1]", null])).toStrictEqual([
    { error: 'openrouter_routing must be a routing object, got "not json"' },
    { error: 'openrouter_routing must be a routing object, got "[1]"' },
    { error: "openrouter_routing must be a routing object, got null" },
  ]);
});

test("setting a value stores it parsed and null clears it, while a bad key or value is refused and changes nothing", () => {
  const sampler: SamplerSettings = { temperature: 0.2, topP: 0.9 };

  applySamplerValue(sampler, "max_output_tokens", "4096");
  applySamplerValue(sampler, "cache_keepalive", "4m");
  applySamplerValue(sampler, "temperature", null);
  expect(() => {
    applySamplerValue(sampler, "warmth", null);
  }).toThrow("unknown setting key: warmth");
  expect(() => {
    applySamplerValue(sampler, "top_p", "high");
  }).toThrow('top_p must be a number, got "high"');

  expect(samplerToWire(sampler)).toStrictEqual({ top_p: 0.9, max_output_tokens: 4096, cache_keepalive: "4m" });
});

test("settings go on the wire under their own keys, a keepalive as text, and unset ones as null only when asked", () => {
  const sampler: SamplerSettings = {};
  applySamplerValue(sampler, "cache_keepalive", "off");
  applySamplerValue(sampler, "reasoning_effort", "high");

  expect(samplerToWire(sampler)).toStrictEqual({ reasoning_effort: "high", cache_keepalive: "off" });
  expect(samplerToWire(sampler, true)).toStrictEqual({
    temperature: null, top_p: null, reasoning_effort: "high", reasoning_budget_tokens: null, max_output_tokens: null, cache_ttl: null,
    cache_keepalive: "off", cache_keepalive_pings: null, sdk: null, reasoning_replay: null, max_tool_rounds: null, openrouter_routing: null,
    gemini_thinking_mode: null, zai_clear_reasoning: null, supports_images: null,
  });
});

test("temperature and top_p go to every sdk but anthropic, unless the model lists the parameters it takes and leaves them out, and claude_agent and agy take neither", () => {
  expect([
    settingApplicability("anthropic", "temperature"),
    settingApplicability("openai", "temperature"),
    settingApplicability("openai", "temperature", { supported_parameters: ["temperature"] }),
    settingApplicability("openai", "top_p", { supported_parameters: ["temperature"] }),
  ]).toEqual(["rejected", "honored", "honored", "rejected"]);
  expect([
    settingApplicability("agy", "temperature"),
    settingApplicability("agy", "top_p", { supported_parameters: ["top_p"] }),
    settingApplicability("claude_agent", "temperature"),
    settingApplicability("claude_agent", "top_p", { supported_parameters: ["top_p"] }),
  ]).toEqual(["ignored", "ignored", "ignored", "ignored"]);
});

test("a reasoning budget goes only to anthropic, gemini and moonshot, and not to a model that says it can't think on a budget", () => {
  expect(SDKS.map((sdk) => settingApplicability(sdk, "reasoning_budget_tokens"))).toEqual([
    "honored", "ignored", "ignored", "ignored", "honored", "ignored", "ignored", "honored", "ignored", "ignored",
  ]);
  expect([
    settingApplicability("anthropic", "reasoning_budget_tokens", { thinking: { enabled: false } }),
    settingApplicability("moonshot", "reasoning_budget_tokens", { thinking: { enabled: true } }),
  ]).toEqual(["rejected", "honored"]);
});

test("a cache TTL is honored by anthropic, claude_agent and NanoGPT's Claude models, and ignored everywhere else", () => {
  const ttl = (sdk: Sdk, modelId?: string): string | undefined => settingSchema(sdk, undefined, modelId).find((setting) => setting.key === "cache_ttl")?.applicability;

  expect([
    ttl("anthropic"), ttl("claude_agent"), ttl("nanogpt", "anthropic/claude-sonnet-4.5"), ttl("nanogpt", "openai/gpt-5"), ttl("nanogpt"), ttl("openai"),
  ]).toEqual(["honored", "honored", "honored", "ignored", "honored", "ignored"]);
});

test("OpenRouter's routing preferences are honored for every model there, its Claude models that go over Anthropic's sdk among them, and ignored everywhere else", () => {
  const routing = (sdk: Sdk, modelId?: string): string => settingApplicability(sdk, "openrouter_routing", undefined, modelId);

  expect([
    routing("openrouter"), routing("openrouter", "acme/large"), routing("anthropic", "anthropic/claude-x"),
    routing("anthropic", "claude-x"), routing("anthropic"), routing("nanogpt", "anthropic/claude-x"), routing("openai"),
  ]).toEqual(["honored", "honored", "honored", "ignored", "ignored", "ignored", "ignored"]);
});

test("a reasoning effort is refused only for a model with no effort levels and no adaptive thinking on an sdk that can't turn reasoning off", () => {
  const levelless = { effort: { supported: false, levels: [] } };

  expect([
    settingApplicability("gemini", "reasoning_effort"),
    settingApplicability("gemini", "reasoning_effort", levelless),
    settingApplicability("gemini", "reasoning_effort", { ...levelless, thinking: { adaptive: true } }),
    settingApplicability("claude_agent", "reasoning_effort", levelless),
    settingApplicability("agy", "reasoning_effort", levelless),
    settingApplicability("openai", "reasoning_effort", levelless),
  ]).toEqual(["honored", "rejected", "honored", "rejected", "rejected", "honored"]);
});

test("each sdk suggests its own reasoning efforts, with off wherever it can turn reasoning off, and only gemini, claude_agent and agy refuse others", () => {
  expect(Object.fromEntries(SDKS.map((sdk) => [sdk, offered(sdk)]))).toEqual({
    anthropic: ["adaptive low medium high xhigh max off", true],
    claude_agent: ["low medium high xhigh max", false],
    openai: ["minimal low medium high xhigh max off", true],
    openrouter: ["minimal low medium high xhigh max off", true],
    gemini: ["minimal low medium high xhigh", false],
    zai: ["minimal low medium high xhigh max off", true],
    deepseek: ["low high max off", true],
    moonshot: ["low high max off", true],
    nanogpt: ["none minimal low medium high xhigh max off", true],
    agy: ["low medium high xhigh", false],
  });
});

test("a model that advertises its efforts or its adaptive thinking is offered just those, and no others once it names its efforts", () => {
  expect([
    offered("openai", { effort: { supported: true, levels: ["low", "high"] } }),
    offered("anthropic", { effort: { supported: false, levels: ["low"] }, thinking: { adaptive: true } }),
    offered("anthropic", { thinking: { adaptive: false } }),
  ]).toEqual([["low high off", false], ["adaptive off", false], ["off", true]]);
});

test("off is offered to a model that can think unless its list says that it can't stop, and then it is refused", () => {
  const levels = { effort: { supported: true, levels: ["low"] } };
  const off = (thinking: DiscoveredModelSupport["thinking"]) => validateSetting("anthropic", "reasoning_effort", "off", { ...levels, ...(thinking === undefined ? {} : { thinking }) }) === undefined;
  expect([
    off(undefined), off({ adaptive: true }), off({ adaptive: true, disabled: true, between_tools: false }), off({ adaptive: true, disabled: false, between_tools: true }),
    off({ adaptive: false, enabled: false, disabled: false, between_tools: false }),
    off({ adaptive: true, disabled: false, between_tools: false }), off({ enabled: true, disabled: false }),
  ]).toEqual([true, true, true, true, true, false, false]);
  expect([
    settingApplicability("anthropic", "reasoning_effort", { effort: { supported: false, levels: [] }, thinking: { enabled: true, disabled: true } }),
    settingApplicability("anthropic", "reasoning_effort", { effort: { supported: false, levels: [] }, thinking: { enabled: true, disabled: false } }),
  ]).toEqual(["honored", "rejected"]);
});

test("a setting is checked against its model: unknown keys and cleared values pass, ones the model can't take are named, and bad values say why", () => {
  expect([
    validateSetting("openai", "warmth", 5),
    validateSetting("openai", "temperature", null),
    validateSetting("openai", "temperature", "off"),
    validateSetting("anthropic", "temperature", 0.5),
    validateSetting("openai", "openrouter_routing", {}),
    validateSetting("nanogpt", "cache_ttl", "1h", undefined, "openai/gpt-5"),
    validateSetting("openai", "cache_keepalive", "off"),
    validateSetting("openai", "cache_keepalive", "4m"),
    validateSetting("openai", "cache_keepalive", "soon"),
    validateSetting("openai", "cache_keepalive", 5),
  ]).toStrictEqual([
    undefined,
    undefined,
    'temperature must be a number, got "off"',
    "`temperature` is not applicable to the `anthropic` sdk for this model",
    "`openrouter_routing` is not applicable to the `openai` sdk for this model",
    "`cache_ttl` is not applicable to the `nanogpt` sdk for this model",
    undefined,
    undefined,
    "cache_keepalive: invalid duration suffix: soon",
    "cache_keepalive must be a string, got 5",
  ]);
});

test("a reasoning effort outside what a closed list allows is refused with the list, and any effort goes where others are allowed", () => {
  expect([
    validateSetting("claude_agent", "reasoning_effort", "low"),
    validateSetting("claude_agent", "reasoning_effort", "turbo"),
    validateSetting("openai", "reasoning_effort", "turbo"),
    validateSetting("openai", "reasoning_effort", "turbo", { effort: { supported: true, levels: ["low"] } }),
  ]).toStrictEqual([
    undefined,
    '`reasoning_effort` value "turbo" is out of domain; allowed: low, medium, high, xhigh, max',
    undefined,
    '`reasoning_effort` value "turbo" is out of domain; allowed: low, off',
  ]);
});

test("the settings offered for a model each say what kind of value they take, where they apply, what to suggest and whether others are allowed", () => {
  expect(settingSchema("openai")).toStrictEqual([
    { key: "temperature", kind: "number", applicability: "honored", suggestions: [], allow_custom: true, editor: { kind: "slider", min: 0, max: 2, step: 0.1 } },
    { key: "top_p", kind: "number", applicability: "honored", suggestions: [], allow_custom: true, editor: { kind: "slider", min: 0, max: 1, step: 0.05 } },
    { key: "reasoning_effort", kind: "string", applicability: "honored", suggestions: ["minimal", "low", "medium", "high", "xhigh", "max", "off"], allow_custom: true },
    { key: "reasoning_budget_tokens", kind: "u32", applicability: "ignored", suggestions: ["1024", "2048", "4096", "8192", "16384", "32768"], allow_custom: true },
    { key: "max_output_tokens", kind: "u32", applicability: "always", suggestions: ["16384", "32768", "65536"], allow_custom: true },
    { key: "cache_ttl", kind: "duration", applicability: "ignored", suggestions: ["5m", "1h"], allow_custom: true },
    { key: "cache_keepalive", kind: "duration_or_off", applicability: "always", suggestions: ["off", "4m", "55m"], allow_custom: true },
    { key: "cache_keepalive_pings", kind: "u32", applicability: "always", suggestions: ["1", "2", "3"], allow_custom: true },
    { key: "sdk", kind: "string", applicability: "always", suggestions: ["anthropic", "openai", "openrouter", "gemini", "zai", "deepseek", "moonshot", "claude_agent", "nanogpt", "agy"], allow_custom: false },
    { key: "reasoning_replay", kind: "string", applicability: "always", suggestions: ["all", "none"], allow_custom: false },
    { key: "max_tool_rounds", kind: "u32", applicability: "always", suggestions: ["8", "16", "32", "64"], allow_custom: true },
    { key: "openrouter_routing", kind: "json_object", applicability: "ignored", suggestions: [], allow_custom: true },
    { key: "gemini_thinking_mode", kind: "string", applicability: "ignored", suggestions: ["auto", "budget", "level"], allow_custom: false },
    { key: "zai_clear_reasoning", kind: "boolean", applicability: "ignored", suggestions: ["true", "false"], allow_custom: false },
    { key: "supports_images", kind: "boolean", applicability: "always", suggestions: ["true", "false"], allow_custom: false },
  ]);
});

test("each vendor's own setting is honored by that vendor's sdk alone", () => {
  const honored = (sdk: Sdk): string[] => settingSchema(sdk).filter((setting) => setting.applicability === "honored").map((setting) => setting.key);

  expect([honored("openrouter"), honored("gemini"), honored("zai")]).toEqual([
    ["temperature", "top_p", "reasoning_effort", "openrouter_routing"],
    ["temperature", "top_p", "reasoning_effort", "reasoning_budget_tokens", "gemini_thinking_mode"],
    ["temperature", "top_p", "reasoning_effort", "zai_clear_reasoning"],
  ]);
});
