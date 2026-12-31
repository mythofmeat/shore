import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { CommandError } from "../src/commands/errors.ts";
import {
  favoriteModel, listModels, modelInfo, modelSettings, chosenModelName, setModelSetting, switchModel, effortFits, effortValue, type ModelsContext,
} from "../src/commands/models.ts";
import { loadConfig } from "../src/config/loader.ts";
import { addFavorite, characterPreferencesPath, emptyPreferences, globalPreferencesPath, loadPreferences, saveGlobalPreferences } from "../src/config/preferences.ts";
import { CACHE_VERSION, cachePath, writeCache } from "../src/llm/discovery.ts";
import type { ModelSettingsDetail, ModelSettingsOverview } from "../src/protocol/operations.ts";
import { testTmp } from "./support/tmp.ts";

const ANTHROPIC = [
  "[providers.anthropic]", 'api_key_env = "K"', "discover = true", 'ignore_models = ["claude-z*"]',
  '[chat."anthropic:claude-x"]', "max_output_tokens = 4000",
  '[chat."anthropic:claude-y"]', "max_output_tokens = 4000",
];

interface Options { character?: string; chat?: string; lines?: string[]; providers?: string[]; configBacked?: boolean }

async function world(options: Options = {}): Promise<ModelsContext & { configPath: string }> {
  const root = await mkdtemp(testTmp("shore-model-commands-"));
  const configPath = join(root, "config", "config.toml");
  await mkdir(dirname(configPath), { recursive: true });
  const chat = options.chat === undefined ? [] : ["[chat]", `model = ${JSON.stringify(options.chat)}`];
  await writeFile(configPath, [...chat, ...(options.lines ?? []), ...(options.providers ?? ANTHROPIC), ""].join("\n"));
  const env = { XDG_CONFIG_HOME: root, XDG_DATA_HOME: join(root, "data-home"), XDG_CACHE_HOME: join(root, "cache-home"), XDG_RUNTIME_DIR: join(root, "run-home") };
  const config = loadConfig(configPath, { env, onWarn: () => {} });
  await mkdir(config.dirs.data, { recursive: true });
  await writeCache(cachePath(config.dirs.cache, "anthropic"), {
    version: CACHE_VERSION, provider_key: "anthropic", fetched_at: "2026-11-24T00:00:00Z",
    models: [
      { provider_key: "anthropic", model_id: "claude-w", sdk: "anthropic", discovered_at: "2026-11-24T00:00:00Z", subscription_included: true, support: { effort: { supported: true, levels: ["low", "high"] } } },
      { provider_key: "anthropic", model_id: "claude-z", sdk: "anthropic", discovered_at: "2026-11-24T00:00:00Z" },
    ],
  });
  const runtime = { adoptGlobalConfig: () => {}, notifyPromptSnapshotRefreshed: () => {} };
  return {
    config, configPath, dataDir: config.dirs.data, characterName: options.character, activeModel: undefined, env,
    ...(options.configBacked === false ? {} : { runtime }),
  };
}

function refusal(run: () => unknown): { code: string; message: string } {
  try {
    run();
  } catch (e) {
    if (e instanceof CommandError) return { code: e.code, message: e.message };
    throw e;
  }
  throw new Error("expected the command to be refused");
}

const detail = (ctx: ModelsContext, args: Parameters<typeof modelSettings>[1] = {}): ModelSettingsDetail => modelSettings(ctx, args) as ModelSettingsDetail;
const overview = (ctx: ModelsContext): ModelSettingsOverview => modelSettings(ctx, { overview: true }) as ModelSettingsOverview;

describe("a thread's reasoning effort", () => {
  test("is checked against the model the thread runs and kept as the setting would be, and refused with no character or no chat model to check it against", async () => {
    const ada = await world({ character: "ada" });
    expect([effortValue(ada, undefined, " high ", "thread"), effortValue(ada, "anthropic:claude-y", "disabled", "project")]).toEqual(["high", "off"]);
    expect(refusal(() => effortValue({ ...ada, characterName: undefined }, undefined, "high", "thread"))).toEqual({ code: "invalid_request", message: "this command requires an attached character" });
    const empty = await world({ character: "ada", providers: ["[providers.anthropic]", 'api_key_env = "K"'] });
    expect((["thread", "project"] as const).map((where) => refusal(() => effortValue(empty, undefined, "high", where)))).toEqual(["thread", "project"].map((where) => ({ code: "invalid_request", message: `No chat model configured for this ${where}; cannot set reasoning_effort` })));
    expect(effortFits(empty, undefined, "high"), "with no model to check it against, an effort is kept").toBe(true);
  });

  test("is what the session's thread runs with, said to come from the thread, and not what a model named outright runs with", async () => {
    const ada = await world({ character: "ada" });
    setModelSetting(ada, { key: "reasoning_effort", value: "low" });
    const effort = (ctx: ModelsContext, args: Parameters<typeof modelSettings>[1] = {}) => {
      const shown = detail(ctx, args);
      return [shown.model, shown.effective_sampler["reasoning_effort"], shown.scopes["reasoning_effort"]];
    };
    const side = { ...ada, thread: "side", threadEffort: "high" };
    expect([effort(ada), effort(side), effort(side, { name: "anthropic:claude-x" }), effort({ ...side, threadModel: "anthropic:claude-y" })]).toEqual([
      ["anthropic:claude-x", "low", "character_model"], ["anthropic:claude-x", "high", "thread"], ["anthropic:claude-x", "low", "character_model"], ["anthropic:claude-y", "high", "thread"],
    ]);
    expect(modelInfo(side, {})["reasoning_effort"]).toBe("high");
  });
});

describe("which model a command means", () => {
  test("with no model named, it is the character's pick, then chat.model, then the first in the catalog", async () => {
    const ada = await world({ character: "ada", chat: "anthropic:claude-x" });
    switchModel(ada, { name: "anthropic:claude-y" });
    expect(detail(ada).model).toBe("anthropic:claude-y");
    expect(detail(ada, { name: "" }).model, "an empty name is no name").toBe("anthropic:claude-y");
    expect(detail(ada, { name: "claude-z" }).model, "a hidden model can be named").toBe("anthropic:claude-z");

    expect(detail(await world({ chat: "anthropic:claude-y" })).model).toBe("anthropic:claude-y");
    expect(detail(await world({ chat: "anthropic:claude-z" })).model, "chat.model may be a hidden model").toBe("anthropic:claude-z");
    expect(detail(await world()).model).toBe("anthropic:claude-x");
    const empty = await world({ providers: ["[providers.anthropic]", 'api_key_env = "K"'] });
    expect(refusal(() => detail(empty))).toEqual({ code: "invalid_request", message: "No model specified and no active model set" });
  });
});

describe("a model name that leads nowhere", () => {
  test("is refused as not found, one that two providers answer to as needing a provider, and one the catalog can't read as an internal error", async () => {
    const ctx = await world({ providers: [...ANTHROPIC, "[providers.openrouter]", 'api_key_env = "K"', "discover = true", '[chat."openrouter:claude-x"]', "max_output_tokens = 4000"] });
    expect(refusal(() => detail(ctx, { name: "nope" }))).toEqual({ code: "not_found", message: 'model "nope" not found in static catalog or discovered models' });
    expect(refusal(() => detail(ctx, { name: "claude-x" })))
      .toEqual({ code: "invalid_request", message: 'model name "claude-x" is ambiguous across providers: anthropic:claude-x, openrouter:claude-x' });
    await mkdir(cachePath(ctx.config.dirs.cache, "openrouter"), { recursive: true });
    expect(refusal(() => detail(ctx, { name: "claude-q" }))).toEqual({ code: "internal_error", message: "EISDIR: illegal operation on a directory, read" });
  });
});

describe("the list of models", () => {
  const summary = (name: string, extra: Record<string, unknown> = {}) => ({
    name, qualified_name: `anthropic:${name}`, sdk: "anthropic", model_id: name, source: "static", hidden: false, favorite: false, ...extra,
  });
  const W = summary("claude-w", { source: "discovered", subscription_included: true });
  const Z = summary("claude-z", { source: "discovered", hidden: true });

  test("shows each provider's models, keeps hidden ones back unless asked, and counts them", async () => {
    const ctx = await world({ chat: "anthropic:claude-x" });
    expect(listModels(ctx, {})).toMatchObject({
      models: { anthropic: [summary("claude-x"), summary("claude-y"), W] }, active: "anthropic:claude-x",
      include_hidden: false, favorites_only: false, favorite_count: 0, hidden_count: 1,
    });
    expect(listModels(ctx, { include_hidden: true })).toMatchObject({ models: { anthropic: [summary("claude-x"), summary("claude-y"), W, Z] }, include_hidden: true, hidden_count: 1 });
  });

  test("favorites are marked, shown when hidden, listed alone when asked, and found even where the catalog doesn't walk", async () => {
    const ctx = await world({ chat: "anthropic:claude-x" });
    const prefs = emptyPreferences();
    for (const name of ["anthropic:claude-y", "anthropic:claude-z", "anthropic:claude-q", "anthropic:claude-z9", "nowhere:nothing"]) addFavorite(prefs, name);
    saveGlobalPreferences(ctx.dataDir, prefs);
    const outside = (name: string) => ({ ...summary(name, { source: "favorite", favorite: true }), name });
    const favorites = [summary("claude-y", { favorite: true }), { ...Z, favorite: true }, outside("claude-q"), outside("claude-z9")];
    expect(listModels(ctx, {})).toMatchObject({
      models: { anthropic: [summary("claude-x"), favorites[0], W, ...favorites.slice(1)] }, favorite_count: 5, hidden_count: 0,
    });
    expect(listModels(ctx, { favorites_only: true })).toMatchObject({ models: { anthropic: favorites }, favorites_only: true });
  });

  test("the active model is the character's pick, then chat.model as the catalog knows it, then the first in the catalog", async () => {
    const ada = await world({ character: "ada", chat: "anthropic:claude-x" });
    switchModel(ada, { name: "anthropic:claude-y" });
    expect(listModels(ada, {}).active).toBe("anthropic:claude-y");
    expect(listModels(await world({ chat: "claude-z" }), {}).active).toBe("anthropic:claude-z");
    expect(listModels(await world({ chat: "nowhere:nothing" }), {}).active).toBe("nowhere:nothing");
    expect(listModels(await world(), {}).active).toBe("anthropic:claude-x");
    expect(listModels(await world({ providers: ["[providers.anthropic]", 'api_key_env = "K"'] }), {}).active).toBeNull();
  });

  test("a character's own default stays beside the open thread's model, for a new thread to start from, and with no character there is none", async () => {
    const ada = await world({ character: "ada", chat: "anthropic:claude-x" });
    const side = { ...ada, thread: "side", threadModel: "anthropic:claude-y", threadEffort: "low" };
    expect([listModels(side, {}).active, listModels(side, {}).character_default]).toEqual(["anthropic:claude-y", "anthropic:claude-x"]);
    switchModel(ada, { name: "anthropic:claude-w" });
    expect(listModels(side, {}).character_default).toBe("anthropic:claude-w");
    expect("character_default" in listModels(await world({ chat: "anthropic:claude-x" }), {})).toBe(false);
  });

  test("a preferences file that can't be read is refused saying why", async () => {
    const ctx = await world();
    const path = globalPreferencesPath(ctx.dataDir);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "favorites = [");
    const refused = refusal(() => listModels(ctx, {}));
    expect([refused.code, refused.message.startsWith(`failed to parse ${path}: `)]).toEqual(["internal_error", true]);
  });
});

describe("the roles each model plays", () => {
  test("chat is the thread's model, the character's, chat.model as the catalog knows it, or the first in the catalog", async () => {
    const ada = await world({ character: "ada", chat: "anthropic:claude-x" });
    expect(listModels({ ...ada, thread: "side", threadModel: "anthropic:claude-y" }, {}).roles[0]).toEqual({ role: "chat", model: "anthropic:claude-y", source: "thread side" });
    expect(listModels(await world({ chat: "claude-z" }), {}).roles[0]).toEqual({ role: "chat", model: "anthropic:claude-z", source: "chat.model" });
    expect(listModels(await world({ chat: "nowhere:nothing" }), {}).roles[0]).toEqual({ role: "chat", model: "nowhere:nothing", source: "chat.model" });
    expect(listModels(await world(), {}).roles[0]).toEqual({ role: "chat", model: "anthropic:claude-x", source: "first in catalog" });
  });

  test("with no chat model at all, chat is the only role and has none", async () => {
    const bare = ["[providers.anthropic]", 'api_key_env = "K"'];
    expect(listModels(await world({ providers: bare }), {}).roles).toEqual([{ role: "chat", model: null, source: null }]);
  });
});

describe("favoriting a model", () => {
  test("toggles it unless told which way, says whether that changed anything, and keeps the list in the global preferences", async () => {
    const ctx = await world();
    const path = globalPreferencesPath(ctx.dataDir);
    expect(favoriteModel(ctx, { name: "claude-y", favorite: false })).toEqual({
      qualified_name: "anthropic:claude-y", provider: "anthropic", model_id: "claude-y", favorite: false, changed: false, favorites: [],
    });
    expect(Bun.file(path).size, "nothing changed, so nothing was written").toBe(0);
    expect(favoriteModel(ctx, { name: "claude-y" })).toMatchObject({ favorite: true, changed: true, favorites: ["anthropic:claude-y"] });
    expect(favoriteModel(ctx, { name: "anthropic:claude-z" })).toMatchObject({ favorite: true, changed: true, favorites: ["anthropic:claude-y", "anthropic:claude-z"] });
    expect(loadPreferences(path).favorites).toEqual(["anthropic:claude-y", "anthropic:claude-z"]);
    expect(favoriteModel(ctx, { name: "anthropic:claude-y", favorite: true })).toMatchObject({ favorite: true, changed: false });
    expect(favoriteModel(ctx, { name: "anthropic:claude-y" })).toMatchObject({ favorite: false, changed: true, favorites: ["anthropic:claude-z"] });
    expect(loadPreferences(path).favorites).toEqual(["anthropic:claude-z"]);
    expect(refusal(() => favoriteModel(ctx, {} as Parameters<typeof favoriteModel>[1]))).toEqual({ code: "invalid_request", message: "missing model name" });
  });

  test("that can't be saved is refused saying why", async () => {
    const ctx = await world();
    const path = globalPreferencesPath(ctx.dataDir);
    await symlink(join(ctx.dataDir, "nowhere"), dirname(path));
    const refused = refusal(() => favoriteModel(ctx, { name: "claude-y" }));
    expect([refused.code, refused.message.startsWith(`failed to write ${path}: `)]).toEqual(["internal_error", true]);
  });
});

describe("inspecting a model", () => {
  test("shows the chat model's settings in effect and where each comes from, or a named model's", async () => {
    const ctx = await world({ chat: "anthropic:claude-x" });
    setModelSetting(ctx, { key: "max_tool_rounds", value: 3, scope: "global" });
    expect(modelInfo(ctx, {})).toMatchObject({ qualified_name: "anthropic:claude-x", effective_sampler: { max_tool_rounds: 3 }, scopes: { max_tool_rounds: "global_model" } });
    expect(modelInfo(ctx, { name: "claude-y" })).toMatchObject({ qualified_name: "anthropic:claude-y", effective_sampler: { max_tool_rounds: null } });
  });

  test("names the variable that its provider's first key is read from, whether or not the model has a table, and none where no variable is read", async () => {
    const ctx = await world({ providers: [
      "[providers.anthropic]", 'api_key_env = "MINE"', "[providers.xai]", "[providers.local]", 'sdk = "openai"', "no_auth = true",
      "[providers.openrouter]", '[[providers.openrouter.keys]]', 'name = "kept"', '[[providers.openrouter.keys]]', 'name = "read"', 'api_key_env = "READ"',
      "[providers.claude_agent]", "[providers.deepseek]", "enabled = false", '[chat."xai:own"]', '[chat."anthropic:own"]',
    ] });
    const variable = (name: string) => modelInfo(ctx, { name }).api_key_env;
    expect(["anthropic:own", "anthropic:x", "xai:own", "xai:x", "local:x", "openrouter:x", "claude_agent:x"].map(variable)).toEqual(["MINE", "MINE", "XAI_API_KEY", "XAI_API_KEY", null, null, null]);
  });
});

describe("naming a model", () => {
  test("a model is qualified as the catalog knows it, a hidden one only when hidden ones are asked for, and no name or a blank one is none", async () => {
    const ctx = await world();
    expect([chosenModelName(ctx, { model: " claude-x " }), chosenModelName(ctx, { model: "claude-z", include_hidden: true })]).toEqual(["anthropic:claude-x", "anthropic:claude-z"]);
    expect([{ model: "claude-z" }, { model: "claude-z", include_hidden: null }].map((args) => refusal(() => chosenModelName(ctx, args)).code)).toEqual(["not_found", "not_found"]);
    expect([{}, { model: null }, { model: "  " }].map((args) => chosenModelName(ctx, args))).toEqual([undefined, undefined, undefined]);
  });
});

describe("choosing the character's model", () => {
  test("with no model named says which is active, and choosing one needs a character and a model the catalog shows", async () => {
    const ada = await world({ character: "ada", chat: "anthropic:claude-x" });
    expect(switchModel(ada, {})).toEqual({ target: "current", active: "anthropic:claude-x" });
    const nobody = await world();
    expect(switchModel(nobody, {})).toEqual({ target: "current", active: null });
    expect(refusal(() => switchModel(nobody, { name: "claude-y" }))).toEqual({ code: "invalid_request", message: "this command requires an attached character" });
    expect(refusal(() => switchModel(ada, { name: "claude-z" })).code).toBe("not_found");
    expect(switchModel(ada, { name: "claude-z", include_hidden: true })).toEqual({
      target: "character", active: "anthropic:claude-z", qualified_name: "anthropic:claude-z", provider: "anthropic", model_id: "claude-z", changed: true,
    });
    expect(switchModel({ ...ada, thread: "side", threadModel: "anthropic:claude-y" }, { name: "claude-x" })).toMatchObject({ shadowed_by_thread: "side" });
  });

  test("an effort given with it is saved as the character's for that model, one the model can't take changes nothing, and none given leaves what was saved", async () => {
    const ada = await world({ character: "ada", chat: "anthropic:claude-x" });
    const kept = () => { const { selected, models } = loadPreferences(characterPreferencesPath(ada.dataDir, "ada")); return [selected.modelId, Object.fromEntries([...models].map(([key, { sampler }]) => [key, sampler]))]; };
    setModelSetting(ada, { key: "max_output_tokens", value: 9000, name: "claude-y" });
    switchModel(ada, { name: "claude-y", effort: "max" });
    expect(kept()).toEqual(["claude-y", { "anthropic:claude-y": { maxOutputTokens: 9000, reasoningEffort: "max" } }]);
    expect([detail(ada).model, detail(ada).effective_sampler["reasoning_effort"], detail(ada).scopes["reasoning_effort"]]).toEqual(["anthropic:claude-y", "max", "character_model"]);
    switchModel(ada, { name: "claude-x" });
    switchModel(ada, { name: "claude-y" });
    expect(kept()).toEqual(["claude-y", { "anthropic:claude-y": { maxOutputTokens: 9000, reasoningEffort: "max" } }]);
    expect(refusal(() => switchModel(ada, { name: "claude-x", effort: "" })).code).toBe("invalid_request");
    expect(refusal(() => switchModel(ada, { name: "claude-w", effort: "max" }))).toEqual({ code: "invalid_request", message: '`reasoning_effort` value "max" is out of domain; allowed: low, high, off' });
    expect(kept()).toEqual(["claude-y", { "anthropic:claude-y": { maxOutputTokens: 9000, reasoningEffort: "max" } }]);
    switchModel(ada, { name: "claude-z", include_hidden: true, effort: " none " });
    expect(kept(), "a hidden model's too, kept as the setting would be").toEqual(["claude-z", { "anthropic:claude-y": { maxOutputTokens: 9000, reasoningEffort: "max" }, "anthropic:claude-z": { reasoningEffort: "off" } }]);
    switchModel(ada, { name: "claude-z", include_hidden: true, effort: null });
    switchModel(ada, { name: "claude-x", effort: "low" });
    switchModel(ada, { name: "claude-x", effort: null });
    expect(kept()).toEqual(["claude-x", { "anthropic:claude-y": { maxOutputTokens: 9000, reasoningEffort: "max" } }]);
  });

  test("a character's preferences that can't be read or written are refused saying why", async () => {
    const ada = await world({ character: "ada", chat: "anthropic:claude-x" });
    const path = characterPreferencesPath(ada.dataDir, "ada");
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "selected = [");
    const unread = refusal(() => switchModel(ada, { name: "claude-y" }));
    expect([unread.code, unread.message.startsWith(`Failed to load preferences: failed to parse ${path}: `)]).toEqual(["internal_error", true]);
    const unreadByInfo = refusal(() => modelInfo(ada, {}));
    expect([unreadByInfo.code, unreadByInfo.message.startsWith(`failed to parse ${path}: `)]).toEqual(["internal_error", true]);

    const bo = await world({ character: "bo", chat: "anthropic:claude-x" });
    const boPath = characterPreferencesPath(bo.dataDir, "bo");
    await mkdir(dirname(dirname(boPath)), { recursive: true });
    await symlink(join(bo.dataDir, "nowhere"), dirname(boPath));
    const unwritten = refusal(() => switchModel(bo, { name: "claude-y" }));
    expect([unwritten.code, unwritten.message.startsWith(`Failed to save preferences: failed to write ${boPath}: `)]).toEqual(["internal_error", true]);
  });
});

describe("model settings", () => {
  const NO_KEEPALIVE = "cache_keepalive is not shorter than this model's 5m cache TTL, so each ping will land after the cache has already expired";

  test("a keepalive that can't outlast the cache warns when it is set, and other settings don't warn about it", async () => {
    const ada = await world({ character: "ada", chat: "anthropic:claude-x" });
    setModelSetting(ada, { key: "cache_ttl", value: "5m", scope: "global" });
    expect(setModelSetting(ada, { key: "cache_keepalive", value: "50m" })).toMatchObject({ warning: NO_KEEPALIVE });
    expect(setModelSetting(ada, { key: "max_tool_rounds", value: 4 })).not.toHaveProperty("warning");
  });

  test("a value the setting can't take is refused saying why, and nothing is saved", async () => {
    const ada = await world({ character: "ada", chat: "anthropic:claude-x" });
    expect(refusal(() => setModelSetting(ada, { key: "max_tool_rounds", value: "lots" })))
      .toEqual({ code: "invalid_request", message: 'max_tool_rounds must be a non-negative integer fitting in u32, got "lots"' });
    expect(detail(ada).saved_character).toBeNull();
  });

  test("one that the provider's list says the model doesn't take is refused, and one it takes is saved", async () => {
    const ctx = await world({ character: "ada", chat: "anthropic:claude-x", providers: [...ANTHROPIC, "[providers.openrouter]", 'api_key_env = "K"', "discover = true"] });
    await writeCache(cachePath(ctx.config.dirs.cache, "openrouter"), {
      version: CACHE_VERSION, provider_key: "openrouter", fetched_at: "2026-11-24T00:00:00Z",
      models: [{ provider_key: "openrouter", model_id: "acme/large", sdk: "openrouter", discovered_at: "2026-11-24T00:00:00Z", support: { supported_parameters: ["top_p"] } }],
    });
    const name = "openrouter:acme/large";
    expect(refusal(() => setModelSetting(ctx, { key: "temperature", value: 0.8, name })))
      .toEqual({ code: "invalid_request", message: "`temperature` is not applicable to the `openrouter` sdk for this model" });
    expect(detail(ctx, { name }).saved_character).toBeNull();
    setModelSetting(ctx, { key: "top_p", value: 0.9, name });
    expect(detail(ctx, { name }).effective_sampler).toMatchObject({ temperature: null, top_p: 0.9 });
  });

  test("the overview lists what was saved for the chat model by key", async () => {
    const ada = await world({ character: "ada", chat: "anthropic:claude-x" });
    setModelSetting(ada, { key: "max_output_tokens", value: 2000, scope: "global" });
    setModelSetting(ada, { key: "max_tool_rounds", value: 4 });
    setModelSetting(ada, { key: "cache_ttl", value: "5m" });
    setModelSetting(ada, { key: "cache_keepalive_pings", value: 3 });
    const roles = overview(ada).roles;
    expect(roles[0]).toEqual({
      role: "chat", model: "anthropic:claude-x", source: "character", error: null,
      settings: [
        { key: "cache_keepalive_pings", value: 3, scope: "character" }, { key: "cache_ttl", value: "5m", scope: "character" },
        { key: "max_output_tokens", value: 2000, scope: "global" }, { key: "max_tool_rounds", value: 4, scope: "character" },
      ],
    });
    expect(roles).toHaveLength(1);
  });

  test("with no chat model at all, the overview still shows the chat role and says why it has none", async () => {
    const bare = await world({ providers: ["[providers.anthropic]", 'api_key_env = "K"'] });
    expect(overview(bare)).toEqual({ overview: true, character: null, roles: [{ role: "chat", model: null, source: null, settings: [], error: "No model specified and no active model set" }] });
  });

  test("with no character the overview shows the global settings", async () => {
    const ctx = await world({ chat: "anthropic:claude-x" });
    setModelSetting(ctx, { key: "max_output_tokens", value: 2000, scope: "global" });
    const shown = overview(ctx);
    expect([shown.character, shown.roles[0]]).toMatchObject([null, { role: "chat", model: "anthropic:claude-x", settings: [{ key: "max_output_tokens", value: 2000, scope: "global" }] }]);
  });
});
