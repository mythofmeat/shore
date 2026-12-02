import { describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { findEffectiveModel } from "../src/config/effective_catalog.ts";
import { loadConfig } from "../src/config/loader.ts";
import { catalogFromSections, type ResolvedModel } from "../src/config/models.ts";
import {
  addFavorite,
  applyBackgroundSettings,
  applySamplerOverlay,
  characterPreferencesPath,
  configView,
  emptyPreferences,
  globalPreferencesPath,
  isFavorite,
  loadPreferences,
  pinnedModel,
  removeFavorite,
  resolveActiveModelAndOverlay,
  resolveBackgroundSampler,
  resolveBackgroundScopes,
  resolveChatModelForCharacter,
  resolveSamplerScopes,
  resolveSamplerSettings,
  resolveSubagentBaseModel,
  resolveSubagentModelSettings,
  resolveSubagentSampler,
  resolveSubagentScopes,
  savedModelForCharacter,
  savePreferences,
  serializePreferences,
  threadSampler,
  type FindEffectiveModel,
  type LoadedConfigView,
  type ModelPreferences,
  type ThreadChoice,
} from "../src/config/preferences.ts";
import { CACHE_VERSION, cachePath, writeCache } from "../src/llm/discovery.ts";
import { shoreLog } from "../src/log.ts";
import { required } from "../src/util/required.ts";
import { testTmp } from "./support/tmp.ts";

const CHARACTER = "ada";
const find: FindEffectiveModel = (view, cacheDir, name, includeHidden) => findEffectiveModel(view, cacheDir, name, includeHidden);

async function scratch(): Promise<string> {
  return await mkdtemp(testTmp("shore-preferences-"));
}

async function preferences(text: string): Promise<ModelPreferences> {
  const path = join(await scratch(), "models.toml");
  await writeFile(path, text);
  return loadPreferences(path);
}

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return String(error);
  }
  return "accepted";
}

function quietly<T>(run: () => T): [T, string[]] {
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    const result = run();
    return [result, warned.mock.calls.map((call) => String(call[0]))];
  } finally {
    warned.mockRestore();
  }
}

function model(key: string, settings: Record<string, unknown> = {}): ResolvedModel {
  return required(catalogFromSections({ [key]: settings }).chat.get(key));
}

async function configured(lines: string[]): Promise<LoadedConfigView> {
  const root = await scratch();
  await writeFile(join(root, "config.toml"), `${lines.join("\n")}\n`);
  return configView(loadConfig(join(root, "config.toml"), {
    env: { SHORE_CONFIG_DIR: root, XDG_DATA_HOME: join(root, "data"), XDG_CACHE_HOME: join(root, "cache"), XDG_RUNTIME_DIR: join(root, "run") },
    onWarn: () => {},
  }));
}

async function prefer(view: LoadedConfigView, scope: "global" | "character", text: string): Promise<void> {
  const path = scope === "global" ? globalPreferencesPath(view.dirs.data) : characterPreferencesPath(view.dirs.data, CHARACTER);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

describe("a preferences file", () => {
  test("is written back in the words it was read in, each kind of value as TOML has it", async () => {
    const text = [
      'favorites = ["anthropic:claude-x", "openai:gpt-x"]',
      "",
      "[selected]",
      'provider = "anthropic"',
      'model_id = "claude-x"',
      "",
      "[defaults.sampler]",
      "temperature = 1.0",
      "top_p = 0.95",
      'reasoning_effort = "high"',
      "max_output_tokens = 4294967295",
      'cache_keepalive = "4m"',
      "cache_keepalive_pings = 2",
      'openrouter_routing = { allow_fallbacks = false, order = ["a", "b"] }',
      "supports_images = true",
      "",
      '[models."anthropic:claude-x"]',
      "max_tool_rounds = 6",
      "",
      '[subagent_models."openai:gpt-x"]',
      "reasoning_budget_tokens = 2048",
      "",
      '[subagents."scout"]',
      'reasoning_replay = "none"',
      "",
      "[background.wake]",
      "zai_clear_reasoning = false",
      "",
    ].join("\n");
    expect(serializePreferences(await preferences(text))).toBe(text);
  });

  test("with nothing in it is written as its empty sections, and a heading with nothing under it is nothing", async () => {
    const empty = "[selected]\n\n[defaults.sampler]\n\n[models]\n";
    expect(serializePreferences(emptyPreferences())).toBe(empty);
    expect(serializePreferences(await preferences("[defaults]\n\n[background]\n"))).toBe(empty);
  });

  test("keeps each favorite once, in order, and drops an empty one", async () => {
    expect((await preferences('favorites = ["b", "", "a", "b"]\n')).favorites).toEqual(["a", "b"]);
  });

  test("with a value that can't be used is refused, naming the file and what is wrong", async () => {
    const path = join(await scratch(), "models.toml");
    const refused = async (text: string): Promise<string> => {
      await writeFile(path, text);
      return refusal(() => loadPreferences(path)).replace(`PreferenceError: failed to parse ${path}: `, "");
    };
    for (const [text, why] of [
      ["bogus = 1", "unknown field `bogus`, expected one of `selected`, `favorites`, `defaults`, `models`, `subagents`, `subagent_models`, `background`"],
      ['favorites = "x"', "invalid type: expected an array for `favorites`"],
      ["favorites = [1]", "invalid type: integer `1`, expected a string"],
      ["selected = 5", "invalid type: expected a table for `selected`"],
      ['[selected]\nmodel = "x"', "unknown field `model`, expected `provider` or `model_id`"],
      ["[selected]\nprovider = 5", "invalid type: integer `5`, expected a string"],
      ["defaults = 5", "invalid type: expected a table for `defaults`"],
      ["[defaults]\nbogus = 1", "unknown field `bogus`, expected `sampler`"],
      ["[defaults]\nsampler = 5", "invalid type: expected a table for `sampler`"],
      ['[defaults.sampler]\ntemperature = "hot"', 'invalid type: string "hot", expected f64'],
      ["[defaults.sampler]\nreasoning_effort = 5", "invalid type: integer `5`, expected a string"],
      ["[defaults.sampler]\ncache_keepalive = 5", "invalid type: integer `5`, expected a string"],
      ['[defaults.sampler]\ncache_keepalive = "0s"', 'cache_keepalive interval must be > 0; use "off" to disable'],
      ['[defaults.sampler]\ncache_keepalive_pings = "two"', 'invalid type: string "two", expected u32'],
      ["[defaults.sampler]\ncache_keepalive_pings = 0", "cache_keepalive_pings must be a whole number >= 1; got 0"],
      ["models = 5", "invalid type: expected a table for `models`"],
      ["[models]\nx = 5", "invalid type: expected a table for `x`"],
      ['[models."a:b"]\nmax_output_tokens = 4294967296', "invalid value: integer `4294967296`, expected u32"],
      ["background = 5", "invalid type: expected a table for `background`"],
      ["[background]\nwake = 5", "invalid type: expected a table for `wake`"],
      ["[background.wake]\nmax_output_tokens = -1", "invalid value: integer `-1`, expected u32"],
    ] as const) {
      expect(await refused(`${text}\n`)).toBe(why);
    }
  });

  test("that can't be read or written says so, naming the file", async () => {
    const dir = await scratch();
    const file = join(dir, "file");
    await writeFile(file, "");
    const kindOf = (run: () => unknown): unknown => {
      try {
        run();
      } catch (error) {
        return (error as { kind?: unknown }).kind;
      }
      return "none";
    };
    expect([kindOf(() => loadPreferences(dir)), refusal(() => loadPreferences(dir))]).toEqual(["read", expect.stringMatching(new RegExp(`^PreferenceError: failed to read ${dir}: EISDIR`))]);
    await writeFile(join(dir, "broken.toml"), "x = [\n");
    expect(kindOf(() => loadPreferences(join(dir, "broken.toml")))).toBe("parse");
    expect(refusal(() => loadPreferences(join(dir, "broken.toml")))).toStartWith(`PreferenceError: failed to parse ${join(dir, "broken.toml")}: `);
    expect([kindOf(() => savePreferences(dir, emptyPreferences())), refusal(() => savePreferences(dir, emptyPreferences()))])
      .toEqual(["write", expect.stringMatching(new RegExp(`^PreferenceError: failed to write ${dir}: EISDIR`))]);
    const inside = join(file, "sub", "models.toml");
    expect([kindOf(() => savePreferences(inside, emptyPreferences())), refusal(() => savePreferences(inside, emptyPreferences()))])
      .toEqual(["write", expect.stringMatching(new RegExp(`^PreferenceError: failed to write ${inside}: .*mkdir`))]);
  });
});

describe("favorites", () => {
  test("are kept in order, each once, one that isn't there can't be taken away, and the one left is saved", () => {
    const prefs = emptyPreferences();
    expect([addFavorite(prefs, "b:x"), addFavorite(prefs, "a:y"), addFavorite(prefs, "b:x")]).toEqual([true, true, false]);
    expect([prefs.favorites, isFavorite(prefs, "a:y"), isFavorite(prefs, "c:z")]).toEqual([["a:y", "b:x"], true, false]);
    expect([removeFavorite(prefs, "a:y"), removeFavorite(prefs, "a:y")]).toEqual([true, false]);
    expect(prefs.favorites).toEqual(["b:x"]);
    expect(serializePreferences(prefs)).toStartWith('favorites = ["b:x"]\n\n[selected]\n');
  });
});

describe("the settings a model runs with", () => {
  test("come from the model, then the defaults and the model's own saved settings, the character's over everyone's, and each says where it came from", async () => {
    const global = await preferences('[defaults.sampler]\ntemperature = 0.2\ntop_p = 0.5\n\n[models."openai:gpt-x"]\nmax_tool_rounds = 3\n');
    const character = await preferences('[defaults.sampler]\ntemperature = 0.4\n\n[models."openai:gpt-x"]\ntop_p = 0.7\n');
    const gpt = model("openai:gpt-x", { max_output_tokens: 500 });
    expect(resolveSamplerSettings(global, character, "openai", "gpt-x", gpt)).toEqual({ maxOutputTokens: 500, sdk: "openai", temperature: 0.4, topP: 0.7, maxToolRounds: 3 });
    expect(resolveSamplerScopes(global, character, "openai", "gpt-x", gpt)).toEqual({
      maxOutputTokens: "static_default", sdk: "static_default", temperature: "character_default", topP: "character_model", maxToolRounds: "global_model",
    });
    expect(resolveSamplerScopes(global, character, "openai", "gpt-x", undefined)).toEqual({ temperature: "character_default", topP: "character_model", maxToolRounds: "global_model" });
  });

  test("leave out a setting the model refuses, said once when the model runs and not when asked where its settings came from", async () => {
    const global = await preferences('[defaults.sampler]\ntemperature = 0.5\nmax_output_tokens = 100\nreasoning_effort = "turbo"\n');
    const claude = model("anthropic:claude-x");
    const said = (key: string, id: string, sdk: string) => `shore: dropping \`${key}\` for model ${id} (sdk ${sdk}): the provider reports that this model does not accept it`;
    expect(quietly(() => resolveSamplerSettings(global, undefined, "anthropic", "claude-x", claude))).toEqual([
      { maxOutputTokens: 100, sdk: "anthropic", cacheTtl: "1h", reasoningEffort: "turbo" },
      [said("temperature", "claude-x", "anthropic")],
    ]);
    expect(quietly(() => resolveSamplerScopes(global, undefined, "anthropic", "claude-x", claude))).toEqual([
      { maxOutputTokens: "global_default", sdk: "static_default", cacheTtl: "static_default", reasoningEffort: "global_default" },
      [],
    ]);
    const agent = model("claude_agent:claude-opus-4-6");
    const high = await preferences('[defaults.sampler]\nreasoning_effort = "high"\n');
    expect(quietly(() => [
      resolveSamplerSettings(global, undefined, "claude_agent", "claude-opus-4-6", agent),
      resolveSamplerSettings(high, undefined, "claude_agent", "claude-opus-4-6", agent),
    ])).toEqual([
      [{ maxOutputTokens: 100, sdk: "claude_agent", temperature: 0.5 }, { sdk: "claude_agent", reasoningEffort: "high" }],
      [said("reasoning_effort", "claude-opus-4-6", "claude_agent")],
    ]);
  });

  test("set aside a saved sdk that isn't one and a cap of no rounds, which means no cap", async () => {
    const gpt = model("openai:gpt-x");
    const unusable = await preferences('[defaults.sampler]\nsdk = "pigeon"\nmax_tool_rounds = 0\n');
    expect(quietly(() => [resolveSamplerSettings(unusable, undefined, "openai", "gpt-x", gpt), resolveSamplerScopes(unusable, undefined, "openai", "gpt-x", gpt)])).toEqual([
      [{ sdk: "openai" }, { sdk: "static_default" }],
      ["shore: preferences carry max_tool_rounds = 0; treating as unset (unlimited)", "shore: preferences carry max_tool_rounds = 0; treating as unset (unlimited)", "shore: preferences carry max_tool_rounds = 0; treating as unset (unlimited)"],
    ]);
    const usable = await preferences('[defaults.sampler]\nsdk = "anthropic"\nmax_tool_rounds = 1\n');
    expect(quietly(() => [resolveSamplerSettings(usable, undefined, "openai", "gpt-x", gpt), resolveSamplerScopes(usable, undefined, "openai", "gpt-x", gpt)])).toEqual([
      [{ sdk: "anthropic", maxToolRounds: 1 }, { sdk: "global_default", maxToolRounds: "global_default" }],
      [],
    ]);
  });

  test("for a sub-agent come from its model's saved settings and then its own, the character's over everyone's", async () => {
    const global = await preferences('[subagent_models."openai:gpt-x"]\ntemperature = 0.1\ntop_p = 0.2\n\n[subagents.scout]\ntemperature = 0.6\nmax_tool_rounds = 5\n');
    const character = await preferences('[subagent_models."openai:gpt-x"]\ntop_p = 0.3\n\n[subagents.scout]\nmax_output_tokens = 50\n');
    expect([
      resolveSubagentSampler(global, character, "scout", "openai", "gpt-x", undefined),
      resolveSubagentScopes(global, character, "scout", "openai", "gpt-x", undefined),
      resolveSubagentSampler(global, character, undefined, "openai", "gpt-x", undefined),
    ]).toEqual([
      { temperature: 0.6, topP: 0.3, maxToolRounds: 5, maxOutputTokens: 50 },
      { temperature: "global_subagent", topP: "character_subagent_model", maxToolRounds: "global_subagent", maxOutputTokens: "character_subagent" },
      { temperature: 0.1, topP: 0.3 },
    ]);
  });

  test("for a background task come from the chat settings and then the task's own, everyone's and then the character's", async () => {
    const global = await preferences("[defaults.sampler]\ntop_p = 0.4\n\n[background.wake]\ntemperature = 0.9\n");
    const character = await preferences("[defaults.sampler]\ntemperature = 0.3\n\n[background.wake]\nmax_tool_rounds = 2\n");
    expect([
      resolveBackgroundSampler(global, character, "wake", "openai", "gpt-x", undefined),
      resolveBackgroundScopes(global, character, "wake", "openai", "gpt-x", undefined),
    ]).toEqual([
      { topP: 0.4, temperature: 0.9, maxToolRounds: 2 },
      { topP: "global_default", temperature: "global_background", maxToolRounds: "character_background" },
    ]);
  });

  test("for a thread put the thread's own effort over the character's, say so, leave it out quietly when the model doesn't offer it, and give way to a wake's own", async () => {
    const agent = model("claude_agent:claude-opus-4-6");
    const none = emptyPreferences();
    const character = await preferences('[models."claude_agent:claude-opus-4-6"]\nreasoning_effort = "low"\n');
    const waking = await preferences('[models."claude_agent:claude-opus-4-6"]\nreasoning_effort = "low"\n\n[background.wake]\nreasoning_effort = "medium"\n');
    const high = threadSampler({ model: "claude_agent:claude-opus-4-6", effort: "high" }, agent);
    const run = (thread?: Parameters<typeof resolveSamplerSettings>[5]) => [
      resolveSamplerSettings(none, character, "claude_agent", "claude-opus-4-6", agent, thread).reasoningEffort,
      resolveSamplerScopes(none, character, "claude_agent", "claude-opus-4-6", agent, thread).reasoningEffort,
    ];
    expect(quietly(() => [
      [high, threadSampler({ effort: "turbo" }, agent), threadSampler({ model: "claude_agent:claude-opus-4-6" }, agent), threadSampler(undefined, agent)],
      run(high), run(threadSampler({ effort: "turbo" }, agent)), run(),
      resolveBackgroundSampler(none, character, "wake", "claude_agent", "claude-opus-4-6", agent, high).reasoningEffort,
      resolveBackgroundSampler(none, waking, "wake", "claude_agent", "claude-opus-4-6", agent, high).reasoningEffort,
      resolveBackgroundSampler(none, character, "wake", "claude_agent", "claude-opus-4-6", agent).reasoningEffort,
    ])).toStrictEqual([
      [[{ reasoningEffort: "high" }, {}, {}, {}], ["high", "thread"], ["low", "character_model"], ["low", "character_model"], "high", "medium", "low"],
      [],
    ]);
  });

  test("laid over a model may change its sdk to one that exists, and can't move a NanoGPT model onto the native Gemini API", () => {
    const gpt = model("openai:gpt-x");
    expect(quietly(() => [applySamplerOverlay(gpt, { sdk: "anthropic" }).sdk, applySamplerOverlay(gpt, { sdk: "pigeon" }).sdk, applySamplerOverlay(gpt, { temperature: 0.2 }).sdk])).toEqual([
      ["anthropic", "openai", "openai"],
      ['shore: preferences overlay for openai:gpt-x carries unknown sdk "pigeon"; keeping catalog value'],
    ]);
    expect(refusal(() => applySamplerOverlay(model("nanogpt:gemini-3"), { sdk: "gemini" }))).toBe(
      'Error: NanoGPT does not expose the native Gemini API; use sdk = "nanogpt" for Gemini models (OpenAI-compatible chat completions)',
    );
  });

  test("for a background task or a sub-agent are the saved ones, or the model's own when the saved ones can't be read", async () => {
    const view = await configured([]);
    const gpt = model("openai:gpt-x");
    await prefer(view, "global", "[background.wake]\ntemperature = 0.9\n\n[subagents.scout]\ntemperature = 0.7\n");
    expect([applyBackgroundSettings(view.dirs.data, CHARACTER, "wake", gpt).temperature, resolveSubagentModelSettings(view.dirs.data, CHARACTER, "scout", gpt).temperature]).toEqual([0.9, 0.7]);
    await prefer(view, "character", '[models."openai:gpt-x"]\nreasoning_effort = "low"\n');
    expect([applyBackgroundSettings(view.dirs.data, CHARACTER, "wake", gpt).reasoningEffort, applyBackgroundSettings(view.dirs.data, CHARACTER, "wake", gpt, { reasoningEffort: "high" }).reasoningEffort]).toEqual(["low", "high"]);
    await prefer(view, "character", "x = [\n");
    const [kept, said] = quietly(() => [applyBackgroundSettings(view.dirs.data, CHARACTER, "wake", gpt), resolveSubagentModelSettings(view.dirs.data, CHARACTER, "scout", gpt)]);
    expect([kept[0] === gpt, kept[1] === gpt]).toEqual([true, true]);
    expect(said.map((line) => line.split(": failed")[0])).toEqual([
      "shore: preferences load failed for ada (wake); using raw model settings",
      "shore: preferences load failed for ada (subagent scout); using raw model settings",
    ]);
  });
});

describe("the model a character runs", () => {
  const HIDDEN = [
    "[providers.anthropic]", 'api_key_env = "K"',
    "[providers.relay]", 'sdk = "openai"', 'api_key_env = "K"', "discover = true", 'ignore_models = ["*"]', "temperature = 0.3",
    '[chat."anthropic:claude-x"]',
  ];

  test("is the one saved, even when ignore_models hides it, everyone's when the character's names no model, and none when the saved ones can't be read", async () => {
    const view = await configured(HIDDEN);
    await prefer(view, "global", '[selected]\nprovider = "relay"\nmodel_id = "m"\n');
    await prefer(view, "character", '[selected]\nprovider = "anthropic"\n');
    expect([savedModelForCharacter(view, CHARACTER, find)?.qualifiedName, savedModelForCharacter(view, CHARACTER, find)?.temperature]).toEqual(["relay:m", 0.3]);
    await prefer(view, "global", "x = [\n");
    expect(savedModelForCharacter(view, CHARACTER, find)).toBeUndefined();
  });

  test("is chat.model when nothing is saved, even when ignore_models hides it, and the first model configured when chat.model isn't set", async () => {
    const hidden = await configured([...HIDDEN, "[chat]", 'model = "relay:m"']);
    const first = await configured(HIDDEN);
    expect([resolveChatModelForCharacter(hidden, CHARACTER, find)?.qualifiedName, resolveChatModelForCharacter(first, CHARACTER, find)?.qualifiedName]).toEqual(["relay:m", "anthropic:claude-x"]);
  });

  test("in a thread is the thread's own model, with the thread's own effort over the character's", async () => {
    const view = await configured([...HIDDEN, "[chat]", 'model = "anthropic:claude-x"']);
    await prefer(view, "character", '[models."anthropic:claude-x"]\nreasoning_effort = "low"\n\n[models."relay:m"]\nreasoning_effort = "medium"\n');
    const chat = (thread?: ThreadChoice) => {
      const resolved = resolveChatModelForCharacter(view, CHARACTER, find, thread);
      return [resolved?.qualifiedName, resolved?.reasoningEffort];
    };
    const active = (thread?: ThreadChoice) => {
      const { model: resolved, overlay } = resolveActiveModelAndOverlay(view, CHARACTER, find, thread);
      return [resolved?.qualifiedName, overlay.reasoningEffort];
    };
    expect([chat(), chat({ effort: "high" }), chat({ model: "relay:m" }), chat({ model: "relay:m", effort: "max" }), active(), active({ effort: "high" }), active({ model: "relay:m", effort: "max" })]).toEqual([
      ["anthropic:claude-x", "low"], ["anthropic:claude-x", "high"], ["relay:m", "medium"], ["relay:m", "max"],
      ["anthropic:claude-x", "low"], ["anthropic:claude-x", "high"], ["relay:m", "max"],
    ]);
  });

  test("for a sub-agent is the one asked for, even when ignore_models hides it, and none for no character when none is asked for", async () => {
    const view = await configured(HIDDEN);
    expect([resolveSubagentBaseModel(view, CHARACTER, "relay:m", find)?.temperature, resolveSubagentBaseModel(view, undefined, undefined, find)]).toEqual([0.3, undefined]);
  });

  test("pinned by its id alone is found even when ignore_models hides it", async () => {
    const view = await configured(HIDDEN);
    await writeCache(cachePath(view.dirs.cache, "relay"), {
      version: CACHE_VERSION, provider_key: "relay", fetched_at: "2026-11-12T10:00:00Z",
      models: [{ provider_key: "relay", model_id: "m", sdk: "openai", discovered_at: "2026-11-12T10:00:00Z" }],
    });
    expect(pinnedModel(view, "m", find)?.qualifiedName).toBe("relay:m");
  });

  test("pinned by provider and id is made from that provider's settings when its found models can't be read, and only for a provider that is on", async () => {
    const view = await configured([
      "[providers.r]", 'sdk = "anthropic"', 'base_url = "https://relay.example"', 'system_prompt = "Be brief."', 'api_key_env = "K"', "discover = true",
      "[providers.off]", "enabled = false", 'api_key_env = "K"',
      '[providers.""]', 'api_key_env = "K"',
    ]);
    await mkdir(cachePath(view.dirs.cache, "r"), { recursive: true });
    expect(pinnedModel(view, "r:m", find)).toEqual({
      name: "m", qualifiedName: "r:m", category: "chat", providerKey: "r", sdk: "anthropic", modelId: "m",
      baseUrl: "https://relay.example", cacheTtl: "1h", systemPrompt: "Be brief.",
    });
    expect([pinnedModel(view, "r:", find), pinnedModel(view, ":m", find), pinnedModel(view, "off:m", find)]).toEqual([undefined, undefined, undefined]);
  });
});
