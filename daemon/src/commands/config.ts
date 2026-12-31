import { existsSync, readFileSync, rmSync } from "node:fs";
import { atomicWriteSync } from "../engine/atomic.ts";
import { join } from "node:path";

import { CharacterConfigError } from "../characters.ts";
import { discoverCharacters, MAIN_THREAD, type Env } from "../config/dirs.ts";
import {
  ConfigError,
  loadCharacterConfig,
  loadConfig,
  mainOnlyWarning,
  type LoadedConfig,
} from "../config/loader.ts";
import { NO_CHAT_MODELS_MESSAGE, type ResolvedModel } from "../config/models.ts";
import { EffectiveCatalogError, findEffectiveModel } from "../config/effective_catalog.ts";
import { configView } from "../config/preferences.ts";
import { REDACTED } from "../config/redacted.ts";
import { isSecretConfigPath, redactSecrets, serializeAppConfig, serializeConfigValue } from "../config/serialize.ts";
import { chatModelProfiles, defaultAppConfig, mcpBearerToken } from "../config/app.ts";
import { configSchema, findSchemaEntry, type LiveInstances, type SchemaEntry } from "../config/schema.ts";
import { schemaValueLiteral, SchemaValueError } from "../config/schema_value.ts";
import {
  setTomlValue,
  tomlKeyDefined,
  unsetTomlValue,
  TomlEditError,
} from "../config/toml_edit.ts";
import { restartRequiredChanges } from "../config/restart.ts";
import { previewThreadPrompt } from "../handler/context.ts";
import { applyDeferredEdits } from "../memory/deferred_edits.ts";
import { characterWorkspace } from "../tools/character_workspace.ts";
import { ALL_TOOLS, toolEnabled } from "../tools/registry.ts";
import { internalError, invalidRequest, notFound } from "./errors.ts";
import { effectiveChatModel, sessionThread, type ModelsContext } from "./models.ts";
import { credentialEntry } from "../handler/tool_context.ts";
import { isCredentialBudget } from "../config/providers.ts";
import { describeCandidateSource, isKeylessSdk, keyCandidatesFor, readCandidateEnv } from "../llm/credentials.ts";
import { noEnabledKeys } from "../llm/errors.ts";
import { formatConfigPath, parseConfigPath } from "../config/surface.ts";
import type { OperationInput, OperationResult } from "../operations/types.ts";
import type { ConfigSetResult, ConfigSources } from "../protocol/operations.ts";
export type { ConfigSetResult } from "../protocol/operations.ts";

export interface ConfigRuntime {
  globalConfig?(): LoadedConfig;
  adoptGlobalConfig(fresh: LoadedConfig): void;
  notifyPromptSnapshotRefreshed(character: string): void;
}

export interface ConfigContext extends Pick<ModelsContext, "threadModel" | "projectModel"> {
  thread?: string;
  config: LoadedConfig;
  configPath: string;
  characterName: string | undefined;
  activeModel: string | undefined;
  runtime: ConfigRuntime;
  env?: Env;
}

const message = (e: unknown): string =>
  e instanceof ConfigError ? e.display : e instanceof Error ? e.message : String(e);

function mcpServerOf(tool: string): string | undefined {
  const parts = tool.split("__");
  if (parts.length < 3 || parts[0] !== "mcp") return undefined;
  return parts[1];
}

function toolResolver(ctx: ConfigContext): (tool: string) => boolean {
  const builtin = new Set(ALL_TOOLS.map((t) => t.name));
  const servers = ctx.config.app.mcp;
  return (tool) => {
    if (builtin.has(tool)) return true;
    const server = mcpServerOf(tool);
    return server !== undefined && servers.has(server);
  };
}

export function tools(ctx: ConfigContext, mcpTools: readonly string[] = []): OperationResult<"tools"> {
  const cfg = ctx.config.app.tools;
  const known = { has: toolResolver(ctx) };

  const toolRows = ALL_TOOLS.map((def) => ({
    tool: def.name,
    main: toolEnabled(cfg, def.name),
  }));

  const warnings: string[] = [];
  for (const t of cfg.enabled) {
    if (!known.has(t)) warnings.push(`tools.enabled references unknown tool '${t}'`);
  }
  for (const server of cfg.mcp) {
    if (!ctx.config.app.mcp.has(server)) warnings.push(`tools.mcp references MCP server '${server}' with no [mcp.${server}] definition`);
  }

  return { tools: toolRows, mcp: [...mcpTools].sort(), warnings };
}

function modelNamed(ctx: ConfigContext, name: string): ResolvedModel | undefined {
  try {
    return findEffectiveModel(configView(ctx.config), ctx.config.dirs.cache, name, true);
  } catch (e) {
    if (e instanceof EffectiveCatalogError) return undefined;
    throw e;
  }
}

function characterWarnings(main: LoadedConfig): string[] {
  return discoverCharacters(main.dirs.config).flatMap((name) => {
    try {
      const mainOnly = loadCharacterConfig(main, name, () => {})?.mainOnly;
      return mainOnly === undefined ? [] : [mainOnlyWarning(mainOnly)];
    } catch (e) {
      return [new CharacterConfigError(name, e).message];
    }
  });
}

export function configCheck(ctx: ConfigContext, env: NodeJS.ProcessEnv = process.env): OperationResult<"config_check"> {
  const warnings: string[] = [];
  const info: string[] = [];

  const defaultModel = ctx.config.app.chat.model;
  const used = defaultModel === undefined ? undefined : modelNamed(ctx, defaultModel);
  const listed = [...ctx.config.models.chat.values()];
  const needKeys = used === undefined || listed.some(({ qualifiedName }) => qualifiedName === used.qualifiedName) ? listed : [...listed, used];

  const providerCount = ctx.config.providers.size;

  if (ctx.config.models.chat.size > 0) {
    info.push(`${ctx.config.models.chat.size} chat model(s) configured`);
  } else if (providerCount > 0) {
    info.push(`${providerCount} provider(s) configured; models come from discovery`);
  } else if (used === undefined) {
    warnings.push(NO_CHAT_MODELS_MESSAGE);
  }

  if (defaultModel !== undefined) {
    if (used !== undefined) info.push(`Default model: ${defaultModel}`);
    else {
      warnings.push(`Default model "${defaultModel}" not found in catalog`);
    }
  } else if (ctx.config.models.chat.size > 0) {
    warnings.push("No default model set. First chat model will be used.");
  }

  for (const model of needKeys) {
    if (isKeylessSdk(model.sdk)) continue;
    const entry = ctx.config.providers.get(model.providerKey);
    const candidates = keyCandidatesFor(model.sdk, model.providerKey, entry === undefined ? undefined : credentialEntry(entry), model.apiKeyEnv);
    if (candidates.some((candidate) => readCandidateEnv(candidate, env) !== undefined)) continue;
    const names = candidates.map((candidate) => candidate.stored === true ? describeCandidateSource(candidate) : `$${candidate.env}`).join(", ");
    warnings.push(
      candidates.length === 0
        ? `${noEnabledKeys(model.providerKey)} (needed by model ${model.qualifiedName})`
        : `API key ${names} not set (needed by model ${model.qualifiedName})`,
    );
  }
  for (const [name, server] of ctx.config.app.mcp) {
    if (server.bearer_token_env !== undefined && mcpBearerToken(server, env) === undefined) {
      warnings.push(`Bearer token env var $${server.bearer_token_env} not set (needed by MCP server ${name})`);
    }
  }

  warnings.push(...characterWarnings(ctx.runtime.globalConfig?.() ?? ctx.config));
  const checked: OperationResult<"config_check"> = {
    valid: warnings.length === 0,
    warnings,
    info,
    config_dir: ctx.config.dirs.config,
    data_dir: ctx.config.dirs.data,
    cache_dir: ctx.config.dirs.cache,
    chat_models: ctx.config.models.chat.size,
    providers: providerCount,
  };
  return checked;
}

export function config(ctx: ConfigContext, args: OperationInput<"config">): OperationResult<"config"> & { replacement?: string } {
  const key = args.key ?? undefined;
  const value = args.value ?? undefined;
  if (key !== undefined && value !== undefined) return configSet(ctx, key, value);

  const app = reportedConfig(ctx);
  const defaults = reportedDefaults();

  if (key === undefined) return { config: app, defaults };
  const canonical = canonicalKey(key);
  const found = walkConfigKey(app, canonical);
  if (found === undefined) throw notFound(`Config section not found: ${key}`);
  return { key: canonical, config: found.value, defaults: walkConfigKey(defaults, canonical)?.value ?? null };
}

function catalogSections(ctx: ConfigContext): Record<string, unknown> {
  const raw = (ctx.config.rawTable ?? {}) as Record<string, Record<string, unknown> | undefined>;
  const out: Record<string, unknown> = { providers: {} };
  const written = { chat: chatModelProfiles(raw.chat), providers: raw.providers };
  for (const [section, value] of Object.entries(written)) {
    if (value !== undefined) out[section] = serializeConfigValue(value);
  }
  return out;
}

function reportedConfig(ctx: ConfigContext): Record<string, unknown> {
  const app = ctx.config.app;
  const written = { ...app, budgets: app.budgets.filter((budget) => !isCredentialBudget(budget)) };
  const settings = serializeAppConfig(written);
  const catalog = catalogSections(ctx);
  return redactSecrets({
    ...settings,
    ...catalog,
    chat: { ...(catalog.chat as Record<string, unknown> | undefined), ...(settings.chat as Record<string, unknown>) },
  }) as Record<string, unknown>;
}

export function reportedDefaults(): Record<string, unknown> {
  const out = serializeAppConfig(defaultAppConfig());
  out.providers = {};
  return out;
}

function canonicalKey(key: string): string {
  try { return formatConfigPath(parseConfigPath(key)); }
  catch { throw notFound(`Config section not found: ${key}`); }
}

function walkConfigKey(root: Record<string, unknown>, key: string): { value: unknown } | undefined {
  let current: unknown = root;
  for (const segment of parseConfigPath(key)) {
    if (current === null || typeof current !== "object" || Array.isArray(current)) return undefined;
    const table = current as Record<string, unknown>;
    if (!(segment in table)) return undefined;
    current = table[segment];
  }
  return { value: current };
}

function liveInstances(ctx: ConfigContext): LiveInstances {
  const app = reportedConfig(ctx);
  return {
    instancesAt(key: string): readonly string[] {
      const found = walkConfigKey(app, key);
      const table = found?.value;
      if (table === null || typeof table !== "object" || Array.isArray(table)) return [];
      return Object.keys(table);
    },
  };
}

export function schemaOf(ctx: ConfigContext): SchemaEntry[] {
  return configSchema(liveInstances(ctx));
}

function valueSources(ctx: ConfigContext): ConfigSources {
  const sorted = (names: Iterable<string>): string[] => [...names].sort();
  return {
    chat_models: sorted(ctx.config.models.chat.keys()),
    tools: sorted(ALL_TOOLS.map((t) => t.name)),
    characters: sorted(discoverCharacters(ctx.config.dirs.config)),
    providers: sorted(ctx.config.providers.entries().map(([name]) => name)),
  };
}

export function configSchemaCommand(ctx: ConfigContext) {
  const base: OperationResult<"config_schema"> = { schema: schemaOf(ctx), sources: valueSources(ctx) };
  return base;
}

function checkModelName(ctx: ConfigContext, entry: SchemaEntry, value: string): void {
  if (entry.source !== "chat_models") return;
  const trimmed = value.trim();
  if (trimmed === "") return;
  try {
    findEffectiveModel(configView(ctx.config), ctx.config.dirs.cache, trimmed, true);
  } catch (e) {
    throw notFound(message(e));
  }
}

function targetFile(ctx: ConfigContext, path: readonly string[]): { file: string; path: readonly string[] } {
  const files = [...new Set([ctx.configPath, ...(ctx.config.files ?? [])])];
  for (const file of [...files].reverse()) {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    if (tomlKeyDefined(text, path)) return { file, path };

  }
  return { file: ctx.configPath, path };
}

function restoreConfigFile(file: string, before: string, existed: boolean): void {
  try {
    if (existed) atomicWriteSync(file, before);
    else rmSync(file, { force: true });
  } catch (e) {
    throw internalError(
      `Failed to restore ${file} after rejecting invalid edit: ${(e as Error).message}`,
    );
  }
}

function readOrEmpty(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw internalError(`failed to read ${file}: ${(e as Error).message}`);
  }
}

interface ConfigWrite {
  text: string;
  action: string;
}

function commitConfigKey(
  ctx: ConfigContext,
  key: string,
  edit: (before: string, path: readonly string[]) => ConfigWrite,
  rejection: string,
): ConfigSetResult {
  const path = parseConfigPath(key);
  const target = targetFile(ctx, path);
  const file = target.file;
  const before = readOrEmpty(file);

  let written: string;
  let action: string;
  try {
    const result = edit(before, target.path);
    written = result.text;
    action = result.action;
  } catch (e) {
    throw e instanceof TomlEditError ? invalidRequest(e.message) : e;
  }

  const existed = existsSync(file);

  try {
    atomicWriteSync(file, written);
  } catch (e) {
    throw internalError(`failed to write ${file}: ${(e as Error).message}`);
  }

  let edited: EditedConfig;
  try {
    edited = loadEdited(ctx);
  } catch (e) {
    restoreConfigFile(file, before, existed);
    throw invalidRequest(`${rejection} was rejected: ${message(e)}`);
  }

  const restart = restartRequiredChanges(ctx.runtime.globalConfig?.() ?? ctx.config, edited.fresh);
  const previous = walkConfigKey(reportedConfig(ctx), key)?.value ?? null;
  adopt(ctx, edited.fresh, edited.inUse);

  return {
    set: key,
    value: walkConfigKey(reportedConfig(ctx), key)?.value ?? null,
    previous,
    file,
    action,
    restart_required: restart,
    masked_by_preference: preferredModelMask(ctx, key),
  };
}

export interface ConfigFileEdit {
  file: string;
  edit: (before: string) => string;
}

export function configFiles(ctx: ConfigContext): string[] {
  return [...new Set([ctx.configPath, ...(ctx.config.files ?? [])])];
}

export function readConfigFile(file: string): string {
  return readOrEmpty(file);
}

export function commitConfigEdits(ctx: ConfigContext, edits: readonly ConfigFileEdit[], rejection: string): { fresh: LoadedConfig; restart_required: string[] } {
  const planned = edits.map(({ file, edit }) => {
    const before = readOrEmpty(file);
    let text: string;
    try {
      text = edit(before);
    } catch (e) {
      throw e instanceof TomlEditError ? invalidRequest(e.message) : e;
    }
    return { file, before, text, existed: existsSync(file) };
  }).filter((plan) => plan.text !== plan.before);
  const written: typeof planned = [];
  const restore = () => {
    for (const plan of written.reverse()) restoreConfigFile(plan.file, plan.before, plan.existed);
  };
  for (const plan of planned) {
    try {
      atomicWriteSync(plan.file, plan.text);
      written.push(plan);
    } catch (e) {
      restore();
      throw internalError(`failed to write ${plan.file}: ${(e as Error).message}`);
    }
  }
  let edited: EditedConfig;
  try {
    edited = loadEdited(ctx);
  } catch (e) {
    restore();
    throw invalidRequest(`${rejection} was rejected: ${message(e)}`);
  }
  const { fresh, inUse } = edited;
  const restart = restartRequiredChanges(ctx.runtime.globalConfig?.() ?? ctx.config, fresh);
  adopt(ctx, fresh, inUse);
  return { fresh, restart_required: restart };
}

export function setConfigKey(
  ctx: ConfigContext,
  rawKey: string,
  value: string,
): ConfigSetResult {
  const key = canonicalKey(rawKey);
  const entry = findSchemaEntry(schemaOf(ctx), key);
  if (entry === undefined) throw notFound(`Config section not found: ${rawKey}`);

  let literal: string;
  try {
    literal = schemaValueLiteral(entry, value);
  } catch (e) {
    throw e instanceof SchemaValueError ? invalidRequest(`${key}: ${e.message}`) : e;
  }

  checkModelName(ctx, entry, value);

  return commitConfigKey(
    ctx,
    key,
    (before, path) => setTomlValue(before, path, literal),
    `${key} = ${isSecretConfigPath(parseConfigPath(key)) ? REDACTED : literal}`,
  );
}

export function clearConfigKey(ctx: ConfigContext, key: string): ConfigSetResult {
  key = canonicalKey(key);
  return commitConfigKey(
    ctx,
    key,
    (before, owned) => {
      const removal = unsetTomlValue(before, owned);
      return { text: removal.text, action: removal.removed ? "removed" : "absent" };
    },
    `clearing ${key}`,
  );
}

const configSet = (ctx: ConfigContext, rawKey: string, value: string): ConfigSetResult =>
  setConfigKey(ctx, rawKey, value);

function preferredModelMask(ctx: ConfigContext, key: string): string | null {
  if (key !== "chat.model") return null;
  const active = ctx.activeModel;
  return active === undefined || active === ctx.config.app.chat.model ? null : active;
}

const loaderOptions = (ctx: ConfigContext): { env?: Env; deferEnvironment: boolean } =>
  ({ ...(ctx.env === undefined ? {} : { env: ctx.env }), deferEnvironment: true });

async function editedPromptFiles(ctx: ConfigContext, fresh: LoadedConfig, character: string): Promise<string[]> {
  const own = loadCharacterConfig(fresh, character, () => {}) ?? fresh;
  const resolved = effectiveChatModel(own, character, sessionThread(ctx));
  if (resolved === undefined) return [];
  const params = { character, characterDataDir: join(ctx.config.dirs.data, character), config: own, resolved, thread: ctx.thread ?? MAIN_THREAD, refreshing: false };
  try {
    return [...(await previewThreadPrompt(params)).editedFiles];
  } catch (e) {
    throw invalidRequest(message(e));
  }
}

export async function configReload(ctx: ConfigContext, args: OperationInput<"config_reload">): Promise<OperationResult<"config_reload">> {
  const apply = args.apply === true;
  const refreshPrompts = args.refresh_prompts === true;

  let fresh: LoadedConfig;
  try {
    fresh = loadConfig(ctx.configPath, loaderOptions(ctx));
  } catch (e) {
    throw invalidRequest(`Config error: ${message(e)}`);
  }

  for (const name of discoverCharacters(fresh.dirs.config)) {
    try {
      loadCharacterConfig(fresh, name);
    } catch (e) {
      throw invalidRequest(`Config error in character overlay '${name}': ${message(e)}`);
    }
  }

  const restart = restartRequiredChanges(ctx.runtime.globalConfig?.() ?? ctx.config, fresh);
  const character = ctx.characterName;
  const scope = character === undefined ? undefined : { character, dataDir: join(ctx.config.dirs.data, character), workspace: characterWorkspace(fresh, character) };
  const changed = character === undefined ? [] : await editedPromptFiles(ctx, fresh, character);

  if (!apply) {
    return {
      applied: false,
      ...(restart.length === 0 ? {} : { restart_required: restart }),
      config_path: ctx.configPath,
      character: character ?? null,
      changed_prompt_files: changed,
    };
  }

  let promptsRefreshed = false;
  if (refreshPrompts) {
    if (scope === undefined) throw invalidRequest("Refreshing prompts requires a character context");
    try {
      await applyDeferredEdits(scope.dataDir, scope.workspace, ctx.thread);
    } catch (e) {
      throw internalError(`Failed to refresh active prompt snapshot: ${message(e)}`);
    }
    ctx.runtime.notifyPromptSnapshotRefreshed(scope.character);
    promptsRefreshed = true;
  }

  adopt(ctx, fresh);

  return {
    applied: true,
    ...(restart.length === 0 ? {} : { restart_required: restart }),
    config_path: ctx.configPath,
    character: character ?? null,
    changed_prompt_files: changed,
    prompts_refreshed: promptsRefreshed,
  };
}

function adopt(ctx: ConfigContext, fresh: LoadedConfig, inUse = fresh): void {
  fresh.adoptEnvironment?.();
  ctx.runtime.adoptGlobalConfig(fresh);
  ctx.config = inUse;
}

interface EditedConfig {
  fresh: LoadedConfig;
  inUse: LoadedConfig;
}

function loadEdited(ctx: ConfigContext): EditedConfig {
  const fresh = loadConfig(ctx.configPath, loaderOptions(ctx));
  const own = ctx.characterName === undefined ? undefined : loadCharacterConfig(fresh, ctx.characterName, () => {});
  return { fresh, inUse: own ?? fresh };
}
