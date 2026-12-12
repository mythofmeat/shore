import { required } from "../util/required.ts";
import { nanogptTransportError } from "../llm/providers/nanogpt_config.ts";
import { keepaliveTtlWarning } from "../llm/cache_capability.ts";
import { parseCacheKeepalive } from "../config/keepalive.ts";

import {
  EffectiveCatalogError,
  findEffectiveModel,
  listEffectiveModels,
  type EffectiveModel,
} from "../config/effective_catalog.ts";
import { firstChatModel, resolvedModelToWire, sdkFromWire, type ResolvedModel, type Sdk } from "../config/models.ts";
import type { LoadedConfig } from "../config/loader.ts";
import {
  applySamplerOverlay,
  BACKGROUND_TASKS,
  backgroundPreference,
  characterPreferencesPath,
  emptyPreferences,
  configView,
  globalPreferencesPath,
  loadForCharacter,
  loadPreferences,
  modelPreference,
  preferenceKey,
  resolveBackgroundSampler,
  resolveBackgroundScopes,
  resolveChatModelForCharacter,
  resolveSamplerSettings,
  resolveSamplerScopes,
  threadSampler,
  addFavorite,
  isFavorite,
  removeFavorite,
  samplerIsEmpty,
  saveCharacterPreferences,
  saveGlobalPreferences,
  SAMPLER_KEYS,
  type BackgroundTask,
  type ModelPreferences,
  type SamplerScopes,
  type SamplerSettings,
  type ThreadChoice,
} from "../config/preferences.ts";
import { resolveBackgroundModelName } from "../config/app.ts";
import { SETTING_STORAGE_FIELDS, applySamplerValue, parsedSettingValue, samplerToWire, settingSchema } from "../llm/settings.ts";
import type { Env } from "../config/dirs.ts";
import {
  clearConfigKey,
  setConfigKey,
  type ConfigContext,
  type ConfigRuntime,
} from "./config.ts";
import { capabilityCheck } from "./model_settings.ts";
import { internalError, invalidRequest, notFound, type CommandError } from "./errors.ts";

import type { OperationInput, OperationResult } from "../operations/types.ts";
import type { ModelOverviewRole as OverviewRole, ModelRole, ModelSettingsDetail, ModelSettingsOverview, ModelSummary, SavedModelSetting as OverviewSetting } from "../protocol/operations.ts";
type Args = OperationInput<"model_info">;

export interface ModelsContext {
  preferences?: readonly [ModelPreferences, ModelPreferences];
  config: LoadedConfig;
  dataDir: string;
  characterName: string | undefined;
  activeModel: string | undefined;
  thread?: string;
  threadModel?: string;
  threadEffort?: string;
  homeThreadModel?: string;
  configPath?: string;
  runtime?: ConfigRuntime;
  env?: Env;
}

const asStr = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const asBool = (v: unknown): boolean | undefined => (typeof v === "boolean" ? v : undefined);

const asName = (v: unknown): string | undefined => {
  const s = asStr(v);
  return s === undefined || s === "" ? undefined : s;
};

function catalogError(e: unknown): CommandError {
  if (!(e instanceof EffectiveCatalogError)) {
    return internalError(e instanceof Error ? e.message : String(e));
  }
  return e.kind === "ambiguous" ? invalidRequest(e.message) : notFound(e.message);
}

function resolve(ctx: ModelsContext, name: string, includeHidden: boolean): ResolvedModel {
  try {
    return findEffectiveModel(configView(ctx.config), ctx.config.dirs.cache, name, includeHidden);
  } catch (e) {
    throw catalogError(e);
  }
}

const findEffective = (config: ReturnType<typeof configView>, cacheDir: string, name: string, includeHidden: boolean) =>
  findEffectiveModel(config, cacheDir, name, includeHidden);

function requireCharacter(ctx: ModelsContext): string {
  if (ctx.characterName === undefined) {
    throw invalidRequest("this command requires an attached character");
  }
  return ctx.characterName;
}

export function effectiveChatModel(
  config: LoadedConfig,
  character: string | undefined,
  thread: ThreadChoice = {},
  preferences?: readonly [ModelPreferences, ModelPreferences],
): ResolvedModel | undefined {
  if (character === undefined) return undefined;
  return resolveChatModelForCharacter(configView(config), character, findEffective, thread, preferences);
}

export function sessionThread(ctx: Pick<ModelsContext, "threadModel" | "threadEffort">): ThreadChoice {
  return {
    ...modelChoice(ctx.threadModel),
    ...(ctx.threadEffort === undefined ? {} : { effort: ctx.threadEffort }),
  };
}

function modelChoice(model: string | undefined): ThreadChoice {
  return model === undefined ? {} : { model };
}

export function threadEffortValue(ctx: ModelsContext, threadModel: string | undefined, effort: string): string {
  const model = effectiveChatModel(ctx.config, requireCharacter(ctx), modelChoice(threadModel), ctx.preferences);
  if (model === undefined) throw invalidRequest("no chat model resolves for this thread, so there is no reasoning effort to set");
  const failure = capabilityCheck(model.sdk, EFFORT_KEY, effort, model.support, model.modelId);
  if (failure !== undefined) throw failure;
  const sampler: SamplerSettings = {};
  applySamplerValue(sampler, EFFORT_KEY, effort);
  return required(sampler.reasoningEffort);
}

const EFFORT_KEY = "reasoning_effort";

function resolveActiveModel(ctx: ModelsContext): ResolvedModel {
  const resolved = effectiveChatModel(ctx.config, ctx.characterName, sessionThread(ctx), ctx.preferences);
  if (resolved !== undefined) return resolved;

  const fallback = ctx.config.app.chat.model;
  if (fallback !== undefined) return resolve(ctx, fallback, true);

  const first = firstChatModel(ctx.config.models);
  if (first === undefined) throw invalidRequest("No model specified and no active model set");
  return first;
}

function backgroundTask(selector: string): BackgroundTask {
  if (selector === "all" || selector === "wake") return "wake";
  throw invalidRequest(`unknown background task: ${selector}; expected all or wake`);
}

function backgroundTargetModel(ctx: ModelsContext, task: BackgroundTask): ResolvedModel {
  const pinned = resolveBackgroundModelName(ctx.config.app, task);
  if (pinned !== undefined) return resolve(ctx, pinned, true);

  const inherited = ctx.characterName === undefined
    ? resolveActiveModel(ctx)
    : resolveChatModelForCharacter(
      configView(ctx.config), ctx.characterName, findEffective,
      modelChoice(ctx.homeThreadModel), ctx.preferences,
    );
  if (inherited === undefined) {
    throw notFound(
      `${task} has no configured model and the catalog has no chat model to inherit`,
    );
  }
  return inherited;
}

function backgroundSettingTarget(ctx: ModelsContext, selector: string): SettingTarget {
  const task = backgroundTask(selector);
  return { kind: "background", task, model: backgroundTargetModel(ctx, task) };
}

type SettingTarget =
  | { kind: "model"; model: ResolvedModel; thread?: SamplerSettings }
  | { kind: "background"; task: BackgroundTask; model: ResolvedModel };

function settingTarget(ctx: ModelsContext, args: Args): SettingTarget {
  const selector = asStr(args["background_task"]);
  if (selector !== undefined) return backgroundSettingTarget(ctx, selector);

  const name = asName(args["name"]);
  if (name !== undefined) return { kind: "model", model: resolve(ctx, name, true) };

  return chatTarget(ctx);
}

function chatTarget(ctx: ModelsContext): SettingTarget {
  const model = resolveActiveModel(ctx);
  return { kind: "model", model, thread: threadSampler(sessionThread(ctx), model) };
}

function qualify(ctx: ModelsContext, name: string): string {
  try {
    return findEffectiveModel(configView(ctx.config), ctx.config.dirs.cache, name, true)
      .qualifiedName;
  } catch {
    return name;
  }
}

function chatRole(ctx: ModelsContext): ModelRole {
  const resolved = effectiveChatModel(ctx.config, ctx.characterName, sessionThread(ctx), ctx.preferences);
  if (resolved !== undefined) {
    return {
      role: "chat",
      model: resolved.qualifiedName,
      source: ctx.threadModel === undefined ? "character" : `thread ${ctx.thread ?? ""}`.trim(),
    };
  }
  const fallback = ctx.config.app.chat.model;
  if (fallback !== undefined && fallback !== "") {
    return { role: "chat", model: qualify(ctx, fallback), source: "chat.model" };
  }
  const first = firstChatModel(ctx.config.models);
  if (first !== undefined) {
    return { role: "chat", model: first.qualifiedName, source: "first in catalog" };
  }
  return { role: "chat", model: null, source: null };
}

const BACKGROUND_MODEL_KEYS: Readonly<Record<BackgroundTask, string>> = { wake: "wakes.model" };

function backgroundRole(ctx: ModelsContext, task: BackgroundTask, home?: ModelRole): ModelRole {
  const perTask = resolveBackgroundModelName(ctx.config.app, task);
  if (perTask !== undefined) {
    return { role: task, model: qualify(ctx, perTask), source: BACKGROUND_MODEL_KEYS[task] };
  }
  const chat = home ?? homeChatRole(ctx);
  return { role: task, model: chat.model, source: chat.model === null ? null : "inherits chat" };
}

function inheritedChatRole(ctx: ModelsContext): ModelRole {
  const { threadModel: _threadModel, thread: _thread, ...character } = ctx;
  return chatRole(character);
}

function homeChatRole(ctx: ModelsContext, character?: ModelRole): ModelRole {
  if (ctx.homeThreadModel === undefined) return character ?? inheritedChatRole(ctx);
  const { thread: _thread, ...home } = ctx;
  return chatRole({ ...home, threadModel: ctx.homeThreadModel });
}

export function modelRoles(ctx: ModelsContext): ModelRole[] {
  const inherited = inheritedChatRole(ctx);
  const home = homeChatRole(ctx, inherited);
  return [
    chatRole(ctx),
    ...BACKGROUND_TASKS.map((task) => backgroundRole(ctx, task, home)),
  ];
}

function effectiveModelToJson(entry: EffectiveModel, favorites: ReadonlySet<string>): ModelSummary {
  const m = entry.resolved;
  return {
    name: m.name,
    qualified_name: m.qualifiedName,
    sdk: m.sdk,
    model_id: m.modelId,
    source: entry.source,
    hidden: entry.hidden,
    favorite: favorites.has(m.qualifiedName),
    ...(entry.subscriptionIncluded === undefined
      ? {}
      : { subscription_included: entry.subscriptionIncluded }),
  };
}

function modelsByProvider(
  entries: EffectiveModel[],
  favorites: ReadonlySet<string>,
): Record<string, ModelSummary[]> {
  const out: Record<string, ModelSummary[]> = {};
  for (const entry of entries) {
    (out[entry.resolved.providerKey] ??= []).push(effectiveModelToJson(entry, favorites));
  }
  return out;
}

function favoriteNames(ctx: ModelsContext): Set<string> {
  return new Set(loadGlobalPreferences(ctx).favorites);
}

function activeName(ctx: ModelsContext): string | undefined {
  const resolved = effectiveChatModel(ctx.config, ctx.characterName, sessionThread(ctx), ctx.preferences);
  if (resolved !== undefined) return resolved.qualifiedName;

  const fallback = ctx.config.app.chat.model;
  if (fallback === undefined || fallback === "") {
    return firstChatModel(ctx.config.models)?.qualifiedName;
  }
  try {
    return findEffectiveModel(configView(ctx.config), ctx.config.dirs.cache, fallback, true)
      .qualifiedName;
  } catch {
    return fallback;
  }
}

function favoritesOutsideTheWalk(
  ctx: ModelsContext,
  view: ReturnType<typeof configView>,
  favorites: ReadonlySet<string>,
  walked: EffectiveModel[],
): EffectiveModel[] {
  const seen = new Set(walked.map((e) => e.resolved.qualifiedName));
  const out: EffectiveModel[] = [];
  for (const favorite of favorites) {
    try {
      const resolved = findEffectiveModel(view, ctx.config.dirs.cache, favorite, true);
      if (seen.has(resolved.qualifiedName)) continue;
      out.push({ source: "favorite", resolved, hidden: false });
    } catch {}
  }
  return out;
}

export function listModels(ctx: ModelsContext, args: OperationInput<"list_models">): OperationResult<"list_models"> {
  const favoritesOnly = asBool(args["favorites_only"]) ?? false;
  const includeHidden = asBool(args["include_hidden"]) ?? false;
  const view = configView(ctx.config);
  const favorites = favoriteNames(ctx);

  const walked = listEffectiveModels(view, ctx.config.dirs.cache, true);
  const all = [...walked, ...favoritesOutsideTheWalk(ctx, view, favorites, walked)];
  const shown = all.filter((e) => {
    const favorite = favorites.has(e.resolved.qualifiedName);
    if (favoritesOnly) return favorite;
    return includeHidden || !e.hidden || favorite;
  });
  const hiddenCount = all.filter(
    (e) => e.hidden && !favorites.has(e.resolved.qualifiedName),
  ).length;

  const { threadModel: _model, threadEffort: _effort, ...unthreaded } = ctx;
  const characterDefault = ctx.characterName === undefined ? undefined : activeName(unthreaded);
  return {
    models: modelsByProvider(shown, favorites),
    active: activeName(ctx) ?? null,
    ...(characterDefault === undefined ? {} : { character_default: characterDefault }),
    roles: modelRoles(ctx),
    include_hidden: includeHidden,
    favorites_only: favoritesOnly,
    favorite_count: favorites.size,
    hidden_count: hiddenCount,
  };
}

export function favoriteModel(ctx: ModelsContext, args: OperationInput<"favorite_model">): OperationResult<"favorite_model"> {
  const name = asName(args["name"]);
  if (name === undefined) throw invalidRequest("missing model name");

  const resolved = resolve(ctx, name, true);
  const prefs = loadGlobalPreferences(ctx);
  const want = asBool(args["favorite"]) ?? !isFavorite(prefs, resolved.qualifiedName);
  const changed = want
    ? addFavorite(prefs, resolved.qualifiedName)
    : removeFavorite(prefs, resolved.qualifiedName);
  if (changed) saveGlobal(ctx, prefs);

  return {
    qualified_name: resolved.qualifiedName,
    provider: resolved.providerKey,
    model_id: resolved.modelId,
    favorite: want,
    changed,
    favorites: [...prefs.favorites],
  };
}

const INFO_SCOPE_FIELDS = [
  ["temperature", "temperature"],
  ["top_p", "topP"],
  ["reasoning_effort", "reasoningEffort"],
  ["reasoning_budget_tokens", "reasoningBudgetTokens"],
  ["max_output_tokens", "maxOutputTokens"],
  ["cache_ttl", "cacheTtl"],
  ["cache_keepalive", "cacheKeepalive"],
  ["cache_keepalive_pings", "cacheKeepalivePings"],
  ["sdk", "sdk"],
  ["reasoning_replay", "reasoningReplay"],
  ["max_tool_rounds", "maxToolRounds"],
] as const satisfies readonly (readonly [string, keyof SamplerSettings])[];

function scopesJson(
  scopes: SamplerScopes,
  fields: readonly (readonly [string, keyof SamplerSettings])[],
): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const [key, field] of fields) out[key] = scopes[field] ?? null;
  return out;
}

function samplerJson(sampler: SamplerSettings): Record<string, unknown> {
  return samplerToWire(sampler, true);
}

function targetedRole(args: Args): boolean {
  return asStr(args["background_task"]) !== undefined;
}

export function modelInfo(ctx: ModelsContext, args: OperationInput<"model_info">): OperationResult<"model_info"> {
  const name = asName(args["name"]);
  const byRole = targetedRole(args);
  if (name !== undefined && byRole) {
    throw invalidRequest("name a model or name a role, not both");
  }

  const prepared = withPreferences(ctx);
  const target = settingTarget(prepared, args);
  const settings = modelSettingsDetail(prepared, args, target);
  const [global, savedCharacter] = prepared.preferences;
  const charPrefs = prepared.characterName === undefined ? undefined : savedCharacter;
  const data = resolvedModelToWire(applySamplerOverlay(target.model, targetSampler(target, global, charPrefs)));
  data["effective_sampler"] = settings.effective_sampler;
  data["scopes"] = Object.fromEntries(INFO_SCOPE_FIELDS.map(([key]) => [key, settings.scopes[key] ?? null]));
  return data;
}

function loadPreferencesFor(
  dataDir: string,
  character: string,
): [ModelPreferences, ModelPreferences] {
  try {
    return loadForCharacter(dataDir, character);
  } catch (e) {
    throw internalError(e instanceof Error ? e.message : String(e));
  }
}

function configContext(ctx: ModelsContext): ConfigContext {
  if (ctx.configPath === undefined || ctx.runtime === undefined) {
    throw internalError("background model changes need a config-backed session");
  }
  return ctx as ConfigContext & { configPath: string; runtime: ConfigRuntime };
}

function pinBackgroundModel(ctx: ModelsContext, selector: string, args: OperationInput<"switch_model">): OperationResult<"switch_model"> {
  const name = asName(args["name"]);
  if (name === undefined) throw invalidRequest("missing model name");

  const includeHidden = asBool(args["include_hidden"]) ?? false;
  const resolved = resolve(ctx, name, includeHidden);
  const config = configContext(ctx);

  const key = BACKGROUND_MODEL_KEYS[backgroundTask(selector)];
  const written = setConfigKey(config, key, resolved.qualifiedName);

  return {
    target: "role",
    active: resolved.qualifiedName,
    qualified_name: resolved.qualifiedName,
    provider: resolved.providerKey,
    model_id: resolved.modelId,
    changed: true,
    role: selector === "all" ? "background" : selector,
    config_key: key,
    cleared: [],
    file: written.file,
    restart_required: written.restart_required,
  };
}

function unpinBackgroundModel(ctx: ModelsContext, selector: string): OperationResult<"reset_model"> {
  const config = configContext(ctx);
  const task = backgroundTask(selector);
  const key = BACKGROUND_MODEL_KEYS[task];
  const removed = clearConfigKey(config, key);
  const role = backgroundRole(ctx, task);
  return {
    target: "role",
    active: role.model,
    role: selector === "all" ? "background" : selector,
    cleared: removed.action === "removed" ? [key] : [],
    source: role.source,
    file: removed.file,
    reset_to: role.source ?? "config default",
  };
}

export function qualifiedModelName(ctx: ModelsContext, name: string): string {
  return resolve(ctx, name, true).qualifiedName;
}

export function switchModel(ctx: ModelsContext, args: OperationInput<"switch_model">): OperationResult<"switch_model"> {
  const selector = asStr(args["background_task"]);
  if (selector !== undefined) return pinBackgroundModel(ctx, selector, args);

  const name = asStr(args["name"]);
  if (name === undefined) {
    return {
      target: "current",
      active:
        effectiveChatModel(ctx.config, ctx.characterName, sessionThread(ctx), ctx.preferences)?.qualifiedName ?? null,
    };
  }

  const includeHidden = asBool(args["include_hidden"]) ?? false;
  const resolved = resolve(ctx, name, includeHidden);

  const character = requireCharacter(ctx);
  const prefs = loadCharacterPreferences(ctx, character);
  prefs.selected.provider = resolved.providerKey;
  prefs.selected.modelId = resolved.modelId;
  saveCharacter(ctx, character, prefs);

  return {
    target: "character",
    active: resolved.qualifiedName,
    qualified_name: resolved.qualifiedName,
    provider: resolved.providerKey,
    model_id: resolved.modelId,
    changed: true,
    ...(ctx.threadModel === undefined ? {} : { shadowed_by_thread: ctx.thread ?? null }),
  };
}

export function resetModel(ctx: ModelsContext, args: OperationInput<"reset_model"> = {}): OperationResult<"reset_model"> {
  const selector = asStr(args["background_task"]);
  if (selector !== undefined) return unpinBackgroundModel(ctx, selector);

  const character = requireCharacter(ctx);
  const prefs = loadCharacterPreferences(ctx, character);
  const previous = { ...prefs.selected };
  prefs.selected = {};
  saveCharacter(ctx, character, prefs);

  return {
    target: "character",
    previous_provider: previous.provider ?? null,
    previous_model_id: previous.modelId ?? null,
    active: null,
    reset_to: "config default",
  };
}

function loadCharacterPreferences(ctx: ModelsContext, character: string): ModelPreferences {
  try {
    return loadPreferences(characterPreferencesPath(ctx.dataDir, character));
  } catch (e) {
    throw internalError(`Failed to load preferences: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function saveCharacter(ctx: ModelsContext, character: string, prefs: ModelPreferences): void {
  try {
    saveCharacterPreferences(ctx.dataDir, character, prefs);
  } catch (e) {
    throw internalError(`Failed to save preferences: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export function setModelSetting(ctx: ModelsContext, args: OperationInput<"set_model_setting">): OperationResult<"set_model_setting"> {
  const rawKey = asStr(args["key"]);
  if (rawKey === undefined) throw invalidRequest("missing key");
  const key = rawKey.trim();
  if (!SAMPLER_KEYS.includes(key)) {
    throw invalidRequest(`unknown setting key: ${key}; supported: ${SAMPLER_KEYS.join(", ")}`);
  }

  const value = args.value ?? null;
  const scope = asStr(args["scope"]) ?? "character";
  if (scope !== "character" && scope !== "global") {
    throw invalidRequest(`scope must be "character" or "global", got ${JSON.stringify(scope)}`);
  }

  const target = settingTarget(ctx, args);
  const model = target.model;
  const character = scope === "character" ? requireCharacter(ctx) : undefined;
  const prefs =
    character === undefined ? loadGlobalPreferences(ctx) : loadCharacterPreferences(ctx, character);
  const global = character === undefined ? prefs : loadGlobalPreferences(ctx);
  const charPrefs = character === undefined ? undefined : prefs;
  const current = targetSampler(target, global, charPrefs);
  const sdk = sdkFromWire(current.sdk ?? model.sdk) ?? model.sdk;
  const failure = capabilityCheck(sdk, key, value, model.support, model.modelId);
  if (failure !== undefined) throw failure;
  if (key === "sdk") {
    const error = nanogptTransportError(model.providerKey, value as Sdk);
    if (error !== undefined) throw invalidRequest(error);
  }
  const warning = keepaliveWarningAfter(sdk, model.modelId, current, key, value);

  const write = <K>(slot: Map<K, { sampler: SamplerSettings }>, entryKey: K): void => {
    const entry = slot.get(entryKey) ?? { sampler: {} };
    applySamplerValue(entry.sampler, key, value);
    if (samplerIsEmpty(entry.sampler)) slot.delete(entryKey);
    else slot.set(entryKey, entry);
  };
  const modelKey = preferenceKey(model.providerKey, model.modelId);
  switch (target.kind) {
    case "background":
      write(prefs.background, target.task);
      break;
    case "model":
      write(prefs.models, modelKey);
      break;
  }

  if (character === undefined) saveGlobal(ctx, prefs);
  else saveCharacter(ctx, character, prefs);

  return {
    changed: true,
    scope,
    model: model.qualifiedName,
    provider: model.providerKey,
    model_id: model.modelId,
    ...(target.kind === "background" ? { background_task: target.task } : {}),
    key,
    value,
    ...(warning === undefined ? {} : { warning }),
  };
}

function keepaliveWarningAfter(
  sdk: Sdk,
  modelId: string,
  current: SamplerSettings,
  key: string,
  value: unknown,
): string | undefined {
  if (key !== "cache_keepalive" && key !== "cache_ttl") return undefined;
  const cadence = key === "cache_keepalive"
    ? typeof value === "string" ? parseCacheKeepalive(value) : undefined
    : current.cacheKeepalive === undefined ? undefined : { ok: current.cacheKeepalive };
  if (cadence === undefined || "err" in cadence || cadence.ok.kind === "off") return undefined;
  const parsedTtl = key === "cache_ttl" ? parsedSettingValue(key, value) : undefined;
  const ttl = parsedTtl === undefined
    ? current.cacheTtl
    : "value" in parsedTtl && typeof parsedTtl.value === "string" ? parsedTtl.value : undefined;
  return keepaliveTtlWarning(sdk, modelId, ttl, cadence.ok.interval.asMillis());
}

function loadGlobalPreferences(ctx: ModelsContext): ModelPreferences {
  try {
    return loadPreferences(globalPreferencesPath(ctx.dataDir));
  } catch (e) {
    throw internalError(e instanceof Error ? e.message : String(e));
  }
}

function saveGlobal(ctx: ModelsContext, prefs: ModelPreferences): void {
  try {
    saveGlobalPreferences(ctx.dataDir, prefs);
  } catch (e) {
    throw internalError(e instanceof Error ? e.message : String(e));
  }
}

const SETTINGS_SCOPE_FIELDS = SETTING_STORAGE_FIELDS.map(
  ([field, key]) => [key, field] as const,
);

interface OverviewSlot {
  role: string;
  flag: string;
  source: string | null;
  resolve: () => SettingTarget;
}

function preferenceEntryFor(
  target: SettingTarget,
  prefs: ModelPreferences,
): { sampler: SamplerSettings } | undefined {
  switch (target.kind) {
    case "background":
      return backgroundPreference(prefs, target.task);
    case "model":
      return modelPreference(prefs, target.model.providerKey, target.model.modelId);
  }
}

function targetSampler(
  target: SettingTarget,
  global: ModelPreferences,
  charPrefs: ModelPreferences | undefined,
): SamplerSettings {
  const { model } = target;
  switch (target.kind) {
    case "background":
      return resolveBackgroundSampler(global, charPrefs, target.task, model.providerKey, model.modelId, model);
    case "model":
      return resolveSamplerSettings(global, charPrefs, model.providerKey, model.modelId, model, target.thread);
  }
}

function targetScopes(
  target: SettingTarget,
  global: ModelPreferences,
  charPrefs: ModelPreferences | undefined,
): SamplerScopes {
  const { model } = target;
  switch (target.kind) {
    case "background":
      return resolveBackgroundScopes(global, charPrefs, target.task, model.providerKey, model.modelId, model);
    case "model":
      return resolveSamplerScopes(global, charPrefs, model.providerKey, model.modelId, model, target.thread);
  }
}

function savedSettingsFor(
  target: SettingTarget,
  global: ModelPreferences,
  charPrefs: ModelPreferences | undefined,
): OverviewSetting[] {
  const found = new Map<string, OverviewSetting>();
  const collect = (prefs: ModelPreferences | undefined, scope: "character" | "global"): void => {
    if (prefs === undefined) return;
    const entry = preferenceEntryFor(target, prefs);
    if (entry === undefined) return;
    const wire = samplerToWire(entry.sampler);
    for (const key of SAMPLER_KEYS) {
      const value = wire[key];
      if (value !== undefined) found.set(key, { key, value, scope });
    }
  };
  collect(global, "global");
  collect(charPrefs, "character");
  return [...found.keys()].sort().map((key) => required(found.get(key)));
}

function overviewSlots(ctx: ModelsContext): OverviewSlot[] {
  const chat = chatRole(ctx);
  const characterChat = inheritedChatRole(ctx);
  const home = homeChatRole(ctx, characterChat);
  const slots: OverviewSlot[] = [
    {
      role: "chat",
      flag: "--chat",
      source: chat.source,
      resolve: () => chatTarget(ctx),
    },
  ];

  for (const task of BACKGROUND_TASKS) {
    slots.push({
      role: task,
      flag: `--${task}`,
      source: backgroundRole(ctx, task, home).source,
      resolve: () => ({ kind: "background", task, model: backgroundTargetModel(ctx, task) }),
    });
  }

  return slots;
}

function modelSettingsOverview(ctx: ModelsContext): ModelSettingsOverview {
  const character = ctx.characterName;
  const [global, charPrefs] =
    character === undefined
      ? [loadGlobalPreferences(ctx), undefined]
      : loadPreferencesFor(ctx.dataDir, character);

  const roles: OverviewRole[] = [];

  for (const slot of overviewSlots(ctx)) {
    let target: SettingTarget | undefined;
    let error: string | null = null;
    try {
      target = slot.resolve();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }

    roles.push({
      role: slot.role,
      flag: slot.flag,
      model: target?.model.qualifiedName ?? null,
      source: slot.source,
      inherited: slot.source === null || slot.source.startsWith("inherits"),
      settings: target === undefined ? [] : savedSettingsFor(target, global, charPrefs),
      error,
    });
  }

  const worthShowing = (row: OverviewRole): boolean =>
    row.role === "chat" || row.error !== null || !row.inherited || row.settings.length > 0;

  const shown = roles.filter(worthShowing);
  return {
    overview: true,
    character: character ?? null,
    roles: shown,
    inherited_count: roles.length - shown.length,
  };
}

function requestedKey(args: OperationInput<"model_settings">): string | undefined {
  const raw = asName(args["key"]);
  if (raw === undefined) return undefined;
  const key = raw.trim();
  if (SAMPLER_KEYS.includes(key)) return key;
  throw invalidRequest(`unknown setting key: ${key}; supported: ${SAMPLER_KEYS.join(", ")}`);
}

export function modelSettings(ctx: ModelsContext, args: OperationInput<"model_settings">): OperationResult<"model_settings"> {
  if (asBool(args["overview"]) === true) return modelSettingsOverview(ctx);
  return modelSettingsDetail(ctx, args);
}

function withPreferences(ctx: ModelsContext): ModelsContext & { preferences: readonly [ModelPreferences, ModelPreferences] } {
  return { ...ctx, preferences: ctx.preferences ?? (ctx.characterName === undefined
    ? [loadGlobalPreferences(ctx), emptyPreferences()]
    : loadPreferencesFor(ctx.dataDir, ctx.characterName)) };
}

function modelSettingsDetail(ctx: ModelsContext, args: OperationInput<"model_settings">, selected?: SettingTarget): ModelSettingsDetail {
  const only = requestedKey(args);
  const prepared = withPreferences(ctx);
  const target = selected ?? settingTarget(prepared, args);
  const model = target.model;
  const character = ctx.characterName;
  const [global, savedCharacter] = prepared.preferences;
  const charPrefs = character === undefined ? undefined : savedCharacter;

  const sampler = targetSampler(target, global, charPrefs);
  const scopes = targetScopes(target, global, charPrefs);
  const saved = (prefs: ModelPreferences | undefined): Record<string, unknown> | null => {
    if (prefs === undefined) return null;
    const entry = preferenceEntryFor(target, prefs);
    return entry === undefined ? null : samplerJson(entry.sampler);
  };

  return {
    model: model.qualifiedName,
    provider: model.providerKey,
    model_id: model.modelId,
    ...(only === undefined ? {} : { key: only }),
    effective_sampler: samplerJson(sampler),
    saved_global: saved(global),
    saved_character: saved(charPrefs),
    setting_schema: settingSchema(sdkFromWire(sampler.sdk ?? model.sdk) ?? model.sdk, model.support, model.modelId),
    scopes: scopesJson(scopes, SETTINGS_SCOPE_FIELDS),
  };
}
