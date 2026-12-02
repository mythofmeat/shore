import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readFileSync } from "node:fs";

import { CommandError } from "../src/commands/errors.ts";
import {
  favoriteModel, listModels, modelInfo, modelSettings, qualifiedModelName, resetModel, setModelSetting, switchModel, threadEffortValue, type ModelsContext,
} from "../src/commands/models.ts";
import { loadConfig } from "../src/config/loader.ts";
import { addFavorite, characterPreferencesPath, emptyPreferences, globalPreferencesPath, loadPreferences, saveGlobalPreferences } from "../src/config/preferences.ts";
import { CACHE_VERSION, cachePath, writeCache } from "../src/llm/discovery.ts";
import type { ModelSettingsDetail } from "../src/protocol/ModelSettingsDetail.ts";
import type { ModelSettingsOverview } from "../src/protocol/ModelSettingsOverview.ts";
import { testTmp } from "./support/tmp.ts";

const ANTHROPIC = [
  "[providers.anthropic]", 'api_key_env = "K"', "discover = true", 'ignore_models = ["claude-z*"]',
  '[chat."anthropic:claude-x"]', "max_output_tokens = 4000",
  '[chat."anthropic:claude-y"]', "max_output_tokens = 4000",
];
const SUBAGENTS = [
  "[subagents]", "enabled = []",
  "[subagents.scout]", 'description = "d"', 'prompt = "p"',
  "[subagents.idle]", 'description = "r"', 'prompt = "r"', 'model = "anthropic:claude-y"',
  "[subagents.quiet]", 'description = "q"', 'prompt = "q"',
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
      { provider_key: "anthropic", model_id: "claude-w", sdk: "anthropic", discovered_at: "2026-11-24T00:00:00Z", subscription_included: true },
      { provider_key: "anthropic", model_id: "claude-z", sdk: "anthropic", discovered_at: "2026-11-24T00:00:00Z" },
    ],
  });
  const runtime = { reloadRuntimeConfig: () => {}, adoptGlobalConfig: () => {}, notifyPromptSnapshotRefreshed: () => {} };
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
const written = (path: string): Record<string, unknown> => Bun.TOML.parse(readFileSync(path, "utf8")) as Record<string, unknown>;

describe("a thread's reasoning effort", () => {
  test("is checked against the model the thread runs and kept as the setting would be, and refused with no character or no chat model to check it against", async () => {
    const ada = await world({ character: "ada" });
    expect([threadEffortValue(ada, undefined, " high "), threadEffortValue(ada, "anthropic:claude-y", "disabled")]).toEqual(["high", "off"]);
    expect(refusal(() => threadEffortValue({ ...ada, characterName: undefined }, undefined, "high"))).toEqual({ code: "invalid_request", message: "this command requires an attached character" });
    const empty = await world({ character: "ada", providers: ["[providers.anthropic]", 'api_key_env = "K"'] });
    expect(refusal(() => threadEffortValue(empty, undefined, "high"))).toEqual({ code: "invalid_request", message: "no chat model resolves for this thread, so there is no reasoning effort to set" });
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

  test("wakes run on the home thread's model when it has one", async () => {
    const ada = await world({ character: "ada", chat: "anthropic:claude-x" });
    expect(listModels({ ...ada, homeThreadModel: "anthropic:claude-y" }, {}).roles).toEqual([
      { role: "chat", model: "anthropic:claude-x", source: "character" },
      { role: "wake", model: "anthropic:claude-y", source: "inherits chat" },
      { role: "sub-agents", model: "anthropic:claude-x", source: "inherits chat" },
    ]);
  });

  test("sub-agents run on subagents.model or the chat model, counting the sub-agents with a model of their own", async () => {
    const inherited = await world({ chat: "anthropic:claude-x", lines: SUBAGENTS });
    expect(listModels(inherited, {}).roles[2]).toEqual({ role: "sub-agents", model: "anthropic:claude-x", source: "inherits chat · 1 override" });
    const shared = await world({ chat: "anthropic:claude-x", lines: [...SUBAGENTS.slice(0, 2), 'model = "claude-z"', ...SUBAGENTS.slice(2)] });
    expect(listModels(shared, {}).roles[2]).toEqual({ role: "sub-agents", model: "anthropic:claude-z", source: "subagents.model · 1 override" });
  });

  test("with no chat model at all, sub-agents have none either, saying only how many have their own", async () => {
    const bare = ["[providers.anthropic]", 'api_key_env = "K"'];
    expect(listModels(await world({ providers: bare, lines: SUBAGENTS }), {}).roles).toEqual([
      { role: "chat", model: null, source: null },
      { role: "wake", model: null, source: null },
      { role: "sub-agents", model: null, source: "· 1 override" },
    ]);
    expect(listModels(await world({ providers: bare }), {}).roles[2]).toEqual({ role: "sub-agents", model: null, source: null });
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
  test("names a model or a role, not both, and shows the settings in effect and where each comes from", async () => {
    const ctx = await world({ chat: "anthropic:claude-x", lines: SUBAGENTS });
    const both = { code: "invalid_request", message: "name a model or name a role, not both" };
    expect(refusal(() => modelInfo(ctx, { name: "claude-y", subagent: "idle" }))).toEqual(both);
    expect(refusal(() => modelInfo(ctx, { name: "claude-y", background_task: "wake" }))).toEqual(both);
    setModelSetting(ctx, { subagent: "idle", key: "max_tool_rounds", value: 3, scope: "global" });
    const idle = modelInfo(ctx, { subagent: "idle" });
    expect([idle["qualified_name"], idle["effective_sampler"], idle["scopes"]]).toMatchObject([
      "anthropic:claude-y", { max_tool_rounds: 3 }, { max_tool_rounds: "global_subagent", temperature: null },
    ]);
  });
});

describe("pinning a role to a model", () => {
  test("a sub-agent's pin needs a model the catalog shows, and says what it wrote", async () => {
    const ctx = await world({ chat: "anthropic:claude-x", lines: SUBAGENTS });
    expect(refusal(() => switchModel(ctx, { subagent: "scout" }))).toEqual({ code: "invalid_request", message: "missing model name" });
    expect(refusal(() => switchModel(ctx, { subagent: "scout", name: "anthropic:claude-z" })).code).toBe("not_found");
    expect(switchModel(ctx, { subagent: "scout", name: "anthropic:claude-y" })).toEqual({
      target: "role", active: "anthropic:claude-y", qualified_name: "anthropic:claude-y", provider: "anthropic", model_id: "claude-y", changed: true,
      role: "sub-agent: scout", config_key: "subagents.scout.model", cleared: [], file: ctx.configPath, restart_required: [],
    });
  });

  test("unpinning one sub-agent clears its model, and unpinning them all clears the shared model and each one's own", async () => {
    const ctx = await world({ chat: "anthropic:claude-x", lines: [...SUBAGENTS.slice(0, 2), 'model = "anthropic:claude-x"', ...SUBAGENTS.slice(2)] });
    expect(resetModel(ctx, { subagent: "idle" })).toEqual({
      target: "role", active: "anthropic:claude-x", role: "sub-agent: idle", cleared: ["subagents.idle.model"], source: "subagents.model",
      file: ctx.configPath, reset_to: "subagents.model", roles: [{ role: "sub-agent: idle", model: "anthropic:claude-x", source: "subagents.model" }],
    });
    switchModel(ctx, { subagent: "quiet", name: "anthropic:claude-y" });
    expect(resetModel(ctx, { subagent: "all" })).toMatchObject({ role: "sub-agents", cleared: ["subagents.model", "subagents.quiet.model"], file: ctx.configPath });
    expect(written(ctx.configPath)["subagents"]).toEqual({
      enabled: [], scout: { description: "d", prompt: "p" }, idle: { description: "r", prompt: "r" }, quiet: { description: "q", prompt: "q" },
    });
  });

  test("a role's pin needs a session that can write the config", async () => {
    const ctx = await world({ chat: "anthropic:claude-x", configBacked: false });
    expect(refusal(() => switchModel(ctx, { background_task: "wake", name: "claude-y" })))
      .toEqual({ code: "internal_error", message: "background model changes need a config-backed session" });
  });

  test("a model is qualified as the catalog knows it, hidden or not", async () => {
    expect(qualifiedModelName(await world(), "claude-z")).toBe("anthropic:claude-z");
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

  test("resetting a sub-agent leaves the character's pick alone", async () => {
    const ada = await world({ character: "ada", chat: "anthropic:claude-x", lines: SUBAGENTS });
    switchModel(ada, { name: "claude-y" });
    expect(resetModel(ada, { subagent: "scout" })).toMatchObject({ target: "role", role: "sub-agent: scout", cleared: [] });
    expect(switchModel(ada, {}).active).toBe("anthropic:claude-y");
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

  test("the overview lists what was saved for a role by key, and a role that can't be resolved says why", async () => {
    const ada = await world({ character: "ada", chat: "anthropic:claude-x", lines: SUBAGENTS });
    setModelSetting(ada, { key: "max_output_tokens", value: 2000, scope: "global" });
    setModelSetting(ada, { key: "max_tool_rounds", value: 4 });
    setModelSetting(ada, { key: "cache_ttl", value: "5m" });
    setModelSetting(ada, { key: "cache_keepalive_pings", value: 3 });
    const roles = overview(ada).roles;
    expect(roles[0]).toEqual({
      role: "chat", flag: "--chat", model: "anthropic:claude-x", source: "character", inherited: false, error: null,
      settings: [
        { key: "cache_keepalive_pings", value: 3, scope: "character" }, { key: "cache_ttl", value: "5m", scope: "character" },
        { key: "max_output_tokens", value: 2000, scope: "global" }, { key: "max_tool_rounds", value: 4, scope: "character" },
      ],
    });
    expect(roles.find((row) => row.role === "sub-agents")).toEqual({
      role: "sub-agents", flag: "--subagent", model: null, source: "inherits chat · 1 override", inherited: true, settings: [],
      error: "subagents use different models (idle → anthropic:claude-y, quiet → anthropic:claude-x, scout → anthropic:claude-x); target one by name instead of `all`",
    });
  });

  test("with no character the overview shows the global settings", async () => {
    const ctx = await world({ chat: "anthropic:claude-x" });
    setModelSetting(ctx, { key: "max_output_tokens", value: 2000, scope: "global" });
    const shown = overview(ctx);
    expect([shown.character, shown.roles[0]]).toMatchObject([null, { role: "chat", model: "anthropic:claude-x", settings: [{ key: "max_output_tokens", value: 2000, scope: "global" }] }]);
  });
});
