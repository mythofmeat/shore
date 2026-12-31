import { expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { configCheck, type ConfigRuntime } from "../src/commands/config.ts";
import { DEFAULT_CONFIG_TOML, loadCharacterConfig, loadConfig } from "../src/config/loader.ts";
import { cachePath } from "../src/llm/discovery.ts";
import { outcomeOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

const NO_MODELS = "No chat models configured. Add a [providers.*] entry and set chat.model to a provider:model_id.";
const NO_DEFAULT = "No default model set. First chat model will be used.";

async function checked(toml: string, env: Record<string, string> = {}, prepare?: (cache: string) => Promise<unknown>) {
  const root = await mkdtemp(testTmp("shore-config-check-"));
  const configPath = join(root, "config", "config.toml");
  await mkdir(dirname(configPath), { recursive: true });
  await writeFile(configPath, toml);
  const dirs = { XDG_CONFIG_HOME: root, XDG_DATA_HOME: join(root, "data"), XDG_CACHE_HOME: join(root, "cache"), XDG_RUNTIME_DIR: join(root, "run") };
  const config = loadConfig(configPath, { env: dirs, onWarn: () => {} });
  await prepare?.(config.dirs.cache);
  const runtime: ConfigRuntime = { adoptGlobalConfig: () => {}, notifyPromptSnapshotRefreshed: () => {} };
  const report = configCheck({ config, configPath, characterName: undefined, activeModel: undefined, runtime }, env);
  expect([report.config_dir, report.data_dir, report.cache_dir]).toEqual([config.dirs.config, config.dirs.data, config.dirs.cache]);
  return { valid: report.valid, warnings: report.warnings, info: report.info, chat_models: report.chat_models, providers: report.providers };
}

const ANTHROPIC = '[providers.anthropic]\napi_key_env = "K"\n';
const MODEL = '[chat."anthropic:claude-x"]\nmax_output_tokens = 4000\n';
const DEFAULT = '[chat]\nmodel = "anthropic:claude-x"\n';

test("a config with no models and no providers is not valid, and says so", async () => {
  expect(await checked("")).toEqual({ valid: false, warnings: [NO_MODELS], info: [], chat_models: 0, providers: 0 });
  expect(await checked(DEFAULT)).toEqual({ valid: false, warnings: [NO_MODELS, 'Default model "anthropic:claude-x" not found in catalog'], info: [], chat_models: 0, providers: 0 });
});

test("a provider with no models listed gets its models from discovery, and a default model on it is found", async () => {
  expect(await checked(ANTHROPIC)).toEqual({ valid: true, warnings: [], info: ["1 provider(s) configured; models come from discovery"], chat_models: 0, providers: 1 });
  expect(await checked(`${DEFAULT}${ANTHROPIC}`, { K: "key" })).toEqual({
    valid: true, warnings: [], info: ["1 provider(s) configured; models come from discovery", "Default model: anthropic:claude-x"], chat_models: 0, providers: 1,
  });
});

test("listed models are counted, and with no default model the first one is used", async () => {
  expect(await checked(`${DEFAULT}${ANTHROPIC}${MODEL}`, { K: "key" })).toEqual({
    valid: true, warnings: [], info: ["1 chat model(s) configured", "Default model: anthropic:claude-x"], chat_models: 1, providers: 1,
  });
  expect(await checked(`${ANTHROPIC}${MODEL}`, { K: "key" })).toEqual({ valid: false, warnings: [NO_DEFAULT], info: ["1 chat model(s) configured"], chat_models: 1, providers: 1 });
});

test("a model whose key isn't set is named with the keys it could use, stored or in the environment, and one whose provider is off has none", async () => {
  expect((await checked(`${DEFAULT}${ANTHROPIC}${MODEL}`)).warnings).toEqual(["API key $K not set (needed by model anthropic:claude-x)"]);
  const keys = '[providers.anthropic]\n[[providers.anthropic.keys]]\nname = "work"\n[[providers.anthropic.keys]]\nname = "home"\napi_key_env = "H"\n';
  expect((await checked(`${DEFAULT}${keys}${MODEL}`)).warnings).toEqual(['API key stored key "work", $H not set (needed by model anthropic:claude-x)']);
  expect((await checked(`${DEFAULT}[providers.anthropic]\nenabled = false\n${MODEL}`)).warnings).toEqual([
    'Default model "anthropic:claude-x" not found in catalog', "Provider 'anthropic' has no enabled keys (needed by model anthropic:claude-x)",
  ]);
});

test("the default model's key is looked for whether or not the model has a table, and is named once", async () => {
  const NOT_SET = "API key $ANTHROPIC_API_KEY not set (needed by model anthropic:claude-opus-4-8)";
  expect(await checked(DEFAULT_CONFIG_TOML)).toMatchObject({ valid: false, warnings: [NOT_SET] });
  expect(await checked(DEFAULT_CONFIG_TOML, { ANTHROPIC_API_KEY: "key" })).toMatchObject({ valid: true, warnings: [] });
  expect((await checked(`${DEFAULT_CONFIG_TOML}[chat."anthropic:claude-opus-4-8"]\nmax_output_tokens = 4000\n`)).warnings).toEqual([NOT_SET]);
  expect((await checked('[chat]\nmodel = "sub:opus"\n[providers.sub]\nsdk = "claude_agent"\n')).warnings).toEqual([]);
  expect(await checked('[chat]\nmodel = "sub:opus"\n[providers.sub]\nsdk = "claude_agent"\ndiscover = true\nignore_models = ["*"]\n')).toMatchObject({ warnings: [], info: [expect.anything(), "Default model: sub:opus"] });
});

test("a provider's model list that can't be read is what is wrong, and not that the default model isn't there", async () => {
  const unreadable = async (cache: string) => await mkdir(cachePath(cache, "anthropic"), { recursive: true });
  expect(await outcomeOf(checked(`${DEFAULT}${ANTHROPIC}discover = true\n`, { K: "key" }, unreadable))).toThrow("EISDIR");
});

test("a model on a subscription needs no key", async () => {
  expect((await checked('[chat]\nmodel = "sub:opus"\n[providers.sub]\nsdk = "claude_agent"\n[chat."sub:opus"]\nmax_output_tokens = 4000\n')).warnings).toEqual([]);
});

test("a model on agy needs no key, whether its provider is on agy or the model alone says so", async () => {
  const model = '[chat."google:gemini"]\nmax_output_tokens = 4000\n';
  expect((await checked(`[chat]\nmodel = "google:gemini"\n[providers.google]\nsdk = "agy"\n${model}`)).warnings).toEqual([]);
  expect((await checked(`[chat]\nmodel = "google:gemini"\n[providers.google]\napi_key_env = "G"\n${model}sdk = "agy"\n`)).warnings).toEqual([]);
  expect((await checked(`[chat]\nmodel = "google:gemini"\n[providers.google]\napi_key_env = "G"\n${model}`)).warnings).toEqual(["API key $G not set (needed by model google:gemini)"]);
});

test("an MCP server whose bearer token isn't set is named, and one that needs none or has it set is not", async () => {
  const servers = `${ANTHROPIC}[mcp.a]\nurl = "https://a.example"\nbearer_token_env = "TOK"\n[mcp.b]\nurl = "https://b.example"\n`;
  expect((await checked(servers)).warnings).toEqual(["Bearer token env var $TOK not set (needed by MCP server a)"]);
  expect((await checked(servers, { TOK: "token" })).warnings).toEqual([]);
});

test("a default model the catalog lacks is found by the provider named before its colon, when that provider is on", async () => {
  const x = '[providers.x]\napi_key_env = "K"\n';
  const DISCOVERY = "1 provider(s) configured; models come from discovery";
  const defaulted = async (model: string, providers = x) => (await checked(`[chat]\nmodel = "${model}"\n${providers}`)).info.at(-1);
  expect(await Promise.all([defaulted("x:claude-x"), defaulted("claude-x"), defaulted(":claude-x"), defaulted("x:"), defaulted("x:claude-x", "[providers.x]\nenabled = false\n")]))
    .toEqual(["Default model: x:claude-x", DISCOVERY, DISCOVERY, DISCOVERY, DISCOVERY]);
});

test("every character's own config is looked at, whichever character is asked for: one that sets what only the main config can is named with each such setting, and one that can't be read with why", async () => {
  const root = await mkdtemp(testTmp("shore-config-check-"));
  const configPath = join(root, "config", "config.toml");
  const own = (name: string) => join(root, "config", "characters", name, "config.toml");
  for (const [name, toml] of [["ada", '[daemon.web]\nbind_addr = "127.0.0.1:1"\n[mcp.notes]\ncommand = "notes"\n'], ["bo", '[chat]\nmodle = "x"\n'], ["cy", '[chat]\nmax_retries = 1\n']] as const) {
    await mkdir(dirname(own(name)), { recursive: true });
    await writeFile(own(name), toml);
  }
  await mkdir(join(root, "config", "characters", "dee"));
  await writeFile(configPath, ANTHROPIC);
  const dirs = { XDG_CONFIG_HOME: root, XDG_DATA_HOME: join(root, "data"), XDG_CACHE_HOME: join(root, "cache"), XDG_RUNTIME_DIR: join(root, "run") };
  const global = loadConfig(configPath, { env: dirs, onWarn: () => {} });
  const runtime: ConfigRuntime = { adoptGlobalConfig: () => {}, notifyPromptSnapshotRefreshed: () => {}, globalConfig: () => global };
  for (const characterName of ["ada", "cy", undefined]) {
    const config = characterName === undefined ? global : loadCharacterConfig(global, characterName, () => {}) ?? global;
    const report = configCheck({ config, configPath, characterName, activeModel: undefined, runtime }, {});
    expect([report.valid, report.warnings.length]).toEqual([false, 2]);
    expect(report.warnings[0]).toBe(`${own("ada")} sets daemon.web.bind_addr, which only the main config.toml can set, so there it does nothing`);
    expect(report.warnings[1]).toStartWith(`invalid config for character "bo": `);
    expect(report.warnings[1]).toContain("unknown field `chat.modle`");
  }
});
