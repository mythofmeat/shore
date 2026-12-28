import { shoreLog } from "../log.ts";
import { MODEL_FIELDS } from "./surface.ts";

import { settingApplicability, thinkingOff, validateSetting, withoutRefusedEfforts } from "../llm/settings.ts";
import type { DiscoveredModel, DiscoveredModelSupport } from "../llm/discovery.ts";
import { discoveredMediaInputs, mediaSupportFor, type MediaInputs } from "../llm/media_support.ts";
import { isGeminiThinkingMode, SDK_VARIANTS, sdkFromWire, type GeminiThinkingMode, type Sdk } from "../llm/types.ts";
import type { ParseResult } from "./duration.ts";
import { placed, within } from "./failure.ts";
import type { CacheKeepaliveSetting } from "./keepalive.ts";
import { DEFAULT_MAX_CONTEXT_TOKENS, DEFAULT_MAX_OUTPUT_TOKENS } from "./model_defaults.ts";
export {
  keepaliveToString,
  parseCacheKeepalive,
  type CacheKeepaliveSetting,
} from "./keepalive.ts";
import { sortedKeys } from "../util/sort.ts";
import type { ThinkingReplay } from "../llm/types.ts";
import type { ResolvedModel as RequestResolvedModel } from "../llm/request.ts";
import {
  isZaiProvider,
  zaiBaseUrl,
  ZAI_API_PROVIDER,
  ZAI_SUB_PROVIDER,
} from "../llm/providers/zai_config.ts";
import { NANOGPT_BASE_URL, NANOGPT_PROVIDER, nanogptTransportError } from "../llm/providers/nanogpt_config.ts";

export type { Sdk };
export { sdkFromWire };

function deserializeSdk(raw: string): ParseResult<Sdk> {
  const sdk = sdkFromWire(raw);
  if (sdk === undefined) {
    const expected = SDK_VARIANTS.map((v) => `\`${v}\``).join(", ");
    return { err: `unknown variant \`${raw}\`, expected one of ${expected}` };
  }
  return { ok: sdk };
}

export interface ModelConfigFields {
  reasoningReplay?: ThinkingReplay;
  maxToolRounds?: number;
  sdk?: Sdk;
  apiKeyEnv?: string;
  baseUrl?: string;
  maxContextTokens?: number;
  maxOutputTokens?: number;
  temperature?: number;
  topP?: number;
  reasoningEffort?: string;
  reasoningBudgetTokens?: number;
  cacheTtl?: string;
  openrouterRouting?: unknown;
  geminiThinkingMode?: GeminiThinkingMode;
  zaiClearReasoning?: boolean;
  supportsImages?: boolean;
}

const FIELD_KEYS = [
  "reasoningReplay",
  "maxToolRounds",
  "sdk",
  "apiKeyEnv",
  "baseUrl",
  "maxContextTokens",
  "maxOutputTokens",
  "temperature",
  "topP",
  "reasoningEffort",
  "reasoningBudgetTokens",
  "cacheTtl",
  "openrouterRouting",
  "geminiThinkingMode",
  "zaiClearReasoning",
  "supportsImages",
] as const satisfies readonly (keyof ModelConfigFields)[];

function mergeFrom(target: ModelConfigFields, overlay: { readonly [K in keyof ModelConfigFields]?: ModelConfigFields[K] | undefined }): void {
  for (const key of FIELD_KEYS) {
    const value = overlay[key];
    if (value !== undefined) {
      (target as Record<string, unknown>)[key] = value;
    }
  }
}

export interface ProviderConfig {
  fields: ModelConfigFields;
}



export interface ResolvedModel {
  name: string;
  qualifiedName: string;
  category: string;
  providerKey: string;
  sdk: Sdk;
  modelId: string;
  upstreamModelId?: string;
  apiKeyEnv?: string;
  baseUrl?: string;
  maxContextTokens?: number;
  contextWindowGuessed?: true;
  maxOutputTokens?: number;
  temperature?: number;
  topP?: number;
  reasoningEffort?: string;
  reasoningBudgetTokens?: number;
  cacheTtl?: string;
  cacheKeepalive?: CacheKeepaliveSetting;
  cacheKeepalivePings?: number;
  openrouterRouting?: unknown;
  geminiThinkingMode?: GeminiThinkingMode;
  zaiClearReasoning?: boolean;
  reasoningReplay?: ThinkingReplay;
  maxToolRounds?: number;
  support?: DiscoveredModelSupport;
  discoveredSupportsImages?: boolean;
  discoveredMedia?: MediaInputs;
  supportsImages?: boolean;
}

export function resolvedReasoningReplay(
  model: ResolvedModel,
  globalDefault: ThinkingReplay,
): ThinkingReplay {
  return model.reasoningReplay ?? globalDefault;
}

export function toRequestModel(model: ResolvedModel): RequestResolvedModel {
  return {
    name: model.name,
    qualified_name: model.qualifiedName,
    category: model.category,
    provider_key: model.providerKey,
    sdk: model.sdk,
    model_id: model.modelId,
    ...opt("api_key_env", model.apiKeyEnv),
    ...opt("base_url", model.baseUrl),
    ...opt("max_context_tokens", model.maxContextTokens),
    ...opt("max_output_tokens", model.maxOutputTokens),
    ...opt("temperature", model.temperature),
    ...opt("top_p", model.topP),
    ...opt("reasoning_effort", model.reasoningEffort),
    ...opt("reasoning_budget_tokens", model.reasoningBudgetTokens),
    ...opt("thinking_off", thinkingOff(model.support)),
    ...opt("cache_ttl", model.cacheTtl),
    ...opt("cache_keepalive", keepaliveString(model.cacheKeepalive)),
    ...opt("cache_keepalive_pings", model.cacheKeepalivePings),
    ...opt("openrouter_routing", model.openrouterRouting),
    ...opt("gemini_thinking_mode", model.geminiThinkingMode),
    ...opt("zai_clear_reasoning", model.zaiClearReasoning),
    ...opt("max_tool_rounds", model.maxToolRounds),
    ...opt("supports_images", effectiveSupportsImages(model)),
    media: mediaSupportFor(model.sdk, model.modelId, model.discoveredMedia),
  };
}

export function effectiveSupportsImages(model: ResolvedModel): boolean | undefined {
  return model.supportsImages ?? model.discoveredSupportsImages;
}

function opt<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: V };
}

function keepaliveString(setting: CacheKeepaliveSetting | undefined): string | undefined {
  if (setting === undefined) return undefined;
  return setting.kind === "off" ? "off" : setting.interval.toString();
}

export type Warn = (message: string) => void;

export function warnOnce({ warned }: Pick<ModelCatalog, "warned">): Warn {
  return (message) => {
    if (!warned.has(message)) shoreLog.warn(message);
    warned.add(message);
  };
}

export function leftOut(settingKey: string, sdk: Sdk, modelId: string): string {
  return `shore: dropping \`${settingKey}\` for model ${modelId} (sdk ${sdk}): the provider reports that this model does not accept it`;
}

export function resolvedModelFromParts(
  name: string,
  qualifiedName: string,
  category: string,
  providerKey: string,
  modelId: string,
  sdkFallback: Sdk,
  fields: ModelConfigFields,
  support?: DiscoveredModelSupport,
  discoveredSupportsImages?: boolean,
  discoveredMedia?: MediaInputs,
  warn: Warn = shoreLog.warn,
): ResolvedModel {
  name = canonicalModelId(name);
  qualifiedName = canonicalModelName(qualifiedName);
  modelId = canonicalModelId(modelId);
  const merged: ModelConfigFields = { ...fields };

  const sdk: Sdk =
    merged.sdk ?? (modelId.startsWith("anthropic/") ? "anthropic" : sdkFallback);
  const transportError = nanogptTransportError(providerKey, sdk);
  if (transportError !== undefined) throw CatalogError.parseEntry(category, providerKey, name, transportError);

  if (merged.cacheTtl === undefined) {
    if (sdk === "anthropic") merged.cacheTtl = "1h";
  }

  stripRejectedSampler(sdk, modelId, "temperature", merged, "temperature", support, warn);
  stripRejectedSampler(sdk, modelId, "top_p", merged, "topP", support, warn);
  stripRejectedSampler(sdk, modelId, "reasoning_budget_tokens", merged, "reasoningBudgetTokens", support, warn);
  stripRejectedSampler(sdk, modelId, "reasoning_effort", merged, "reasoningEffort", support, warn);

  warnIgnoredFields(sdk, modelId, merged, support, warn);

  const resolved: ResolvedModel = {
    name,
    qualifiedName,
    category,
    providerKey,
    sdk,
    modelId,
  };
  assignIfPresent(resolved, "apiKeyEnv", merged.apiKeyEnv);
  assignIfPresent(resolved, "baseUrl", merged.baseUrl);
  assignIfPresent(resolved, "maxContextTokens", merged.maxContextTokens);
  assignIfPresent(resolved, "maxOutputTokens", merged.maxOutputTokens);
  assignIfPresent(resolved, "temperature", merged.temperature);
  assignIfPresent(resolved, "topP", merged.topP);
  assignIfPresent(resolved, "reasoningEffort", merged.reasoningEffort);
  assignIfPresent(resolved, "reasoningBudgetTokens", merged.reasoningBudgetTokens);
  assignIfPresent(resolved, "cacheTtl", merged.cacheTtl);
  assignIfPresent(resolved, "support", support);
  assignIfPresent(resolved, "discoveredSupportsImages", discoveredSupportsImages);
  assignIfPresent(resolved, "discoveredMedia", discoveredMedia);
  assignIfPresent(resolved, "openrouterRouting", merged.openrouterRouting);
  assignIfPresent(resolved, "geminiThinkingMode", merged.geminiThinkingMode);
  assignIfPresent(resolved, "zaiClearReasoning", merged.zaiClearReasoning);
  assignIfPresent(resolved, "supportsImages", merged.supportsImages);
  assignIfPresent(resolved, "reasoningReplay", merged.reasoningReplay);
  assignIfPresent(resolved, "maxToolRounds", merged.maxToolRounds);
  return resolved;
}

function assignIfPresent<K extends keyof ResolvedModel>(
  target: ResolvedModel,
  key: K,
  value: ResolvedModel[K] | undefined,
): void {
  if (value !== undefined) target[key] = value;
}

function stripRejectedSampler(
  sdk: Sdk,
  modelId: string,
  settingKey: string,
  fields: ModelConfigFields,
  key: "temperature" | "topP" | "reasoningBudgetTokens" | "reasoningEffort",
  support: DiscoveredModelSupport | undefined,
  warn: Warn,
): void {
  const value = fields[key];
  if (value === undefined) return;
  const rejected = settingApplicability(sdk, settingKey, support) === "rejected";
  const closedReasoning = settingKey === "reasoning_effort" &&
    validateSetting(sdk, settingKey, value, support) !== undefined;
  if (!rejected && !closedReasoning) return;
  warn(leftOut(settingKey, sdk, modelId));
  delete fields[key];
}

function warnIgnoredFields(
  sdk: Sdk,
  modelId: string,
  fields: ModelConfigFields,
  support: DiscoveredModelSupport | undefined,
  warn: Warn,
): void {
  const checks: readonly [string, boolean][] = [
    ["cache_ttl", fields.cacheTtl !== undefined],
    ["openrouter_routing", fields.openrouterRouting !== undefined],
    ["gemini_thinking_mode", fields.geminiThinkingMode !== undefined],
    ["zai_clear_reasoning", fields.zaiClearReasoning !== undefined],
  ];
  for (const [field, present] of checks) {
    if (present && settingApplicability(sdk, field, support, modelId) === "ignored") {
      warn(
        `shore: ignoring \`${field}\` for model ${modelId}: the \`${sdk}\` sdk does not honor it`,
      );
    }
  }
}

export interface ModelCatalog {
  chat: Map<string, ResolvedModel>;
  tables: Map<string, ModelConfigFields>;
  warned: Set<string>;
}

export function emptyCatalog(): ModelCatalog {
  return { chat: new Map(), tables: new Map(), warned: new Set() };
}

export type CatalogErrorKind =
  | "parse_entry"
  | "ambiguous_name"
  | "not_found";

export class CatalogError extends Error {
  constructor(
    readonly kind: CatalogErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "CatalogError";
  }

  static parseEntry(
    category: string,
    provider: string,
    name: string,
    source: string,
  ): CatalogError {
    return new CatalogError(
      "parse_entry",
      `failed to parse model entry [${category}.${provider}.${name}]: ${source}`,
    );
  }

  static ambiguousName(name: string, locations: string): CatalogError {
    return new CatalogError(
      "ambiguous_name",
      `ambiguous model name "${name}" — found in: ${locations}`,
    );
  }

  static notFound(name: string): CatalogError {
    return new CatalogError("not_found", `model "${name}" not found`);
  }
}



export interface ProviderRegistryView {
  get(name: string): ProviderRegistryEntry | undefined;
}

export interface ProviderRegistryEntry {
  enabled?: boolean;
  sdk?: Sdk;
  baseUrl?: string;
  defaults: ModelConfigFields;
}

export function catalogFromSections(chat: Record<string, unknown> = {}, providers?: ProviderRegistryView): ModelCatalog {
  const catalog = emptyCatalog();
  for (const key of sortedKeys(chat)) {
    const [provider = "", ...rest] = key.split(":");
    const modelId = rest.join(":");
    const value = chat[key];
    if (provider === "" || modelId === "" || !isTable(value)) throw CatalogError.parseEntry("chat", provider, modelId, "expected a provider:model_id settings table");
    if (value.model_id !== undefined || value.api_key_env !== undefined || value.base_url !== undefined) throw CatalogError.parseEntry("chat", provider, modelId, "model identity belongs in the table key; credentials and base_url belong in providers");
    const parsed = readModelConfigFields(value);
    if ("err" in parsed) throw new CatalogError("parse_entry", placed(parsed, ["chat", key]));
    const model = modelOf(provider, providers?.get(provider), modelId, catalog, { table: parsed.ok });
    catalog.chat.set(key, model);
    if (!catalog.tables.has(model.qualifiedName)) catalog.tables.set(model.qualifiedName, parsed.ok);
  }
  return catalog;
}

export interface ModelSources {
  table?: ModelConfigFields | undefined;
  listed?: DiscoveredModel | undefined;
  refused?: readonly string[];
}

export function modelOf(
  providerKey: string,
  entry: ProviderRegistryEntry | undefined,
  modelId: string,
  catalog: Pick<ModelCatalog, "warned">,
  { table = {}, listed, refused = [] }: ModelSources = {},
): ResolvedModel {
  const known = hardcodedProviderDefaults(providerKey).fields;
  const sdk: Sdk =
    table.sdk ??
    entry?.sdk ??
    (providerKey === NANOGPT_PROVIDER ? known.sdk : undefined) ??
    (modelId.startsWith("anthropic/") ? "anthropic" : undefined) ??
    known.sdk ??
    (listed === undefined ? undefined : sdkFromWire(listed.sdk)) ??
    defaultSdk(providerKey);
  const upstream = upstreamModelId(modelId, listed);
  const reported = asU32(listed?.context_length);
  const window = reported === undefined ? knownContextWindow(sdk, modelId, upstream) : undefined;

  const fields: ModelConfigFields = { ...known };
  mergeFrom(fields, {
    sdk,
    baseUrl: entry?.baseUrl ?? listed?.base_url,
    maxContextTokens: reported ?? window,
    maxOutputTokens: asU32(listed?.max_output_tokens),
  });
  mergeFrom(fields, entry?.defaults ?? {});
  mergeFrom(fields, table);

  const made = resolvedModelFromParts(
    modelId,
    `${providerKey}:${modelId}`,
    "chat",
    providerKey,
    modelId,
    sdk,
    fields,
    withoutRefusedEfforts(sdk, listed?.support, refused),
    listed?.supports_images,
    discoveredMediaInputs(listed?.raw_provider_metadata),
    warnOnce(catalog),
  );
  const named = upstream === made.modelId ? made : { ...made, upstreamModelId: upstream };
  const guessed = window !== undefined && entry?.defaults.maxContextTokens === undefined && table.maxContextTokens === undefined;
  return guessed ? { ...named, contextWindowGuessed: true } : named;
}

function upstreamModelId(modelId: string, listed: DiscoveredModel | undefined): string {
  const metadata = listed?.raw_provider_metadata;
  if (typeof metadata !== "object" || metadata === null) return modelId;
  const resolved = (metadata as { resolvedModel?: unknown }).resolvedModel;
  return typeof resolved === "string" && resolved !== "" ? resolved : modelId;
}

function asU32(value: number | undefined | null): number | undefined {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 0xffff_ffff) return undefined;
  return value;
}

export function findModel(catalog: ModelCatalog, name: string): ResolvedModel {
  for (const model of catalog.chat.values()) {
    if (model.qualifiedName === name) return model;
  }

  const matches = [...catalog.chat.values()].filter((m) => m.name === name);
  if (matches.length === 0) throw CatalogError.notFound(name);
  if (matches.length === 1) return matches[0] as ResolvedModel;
  throw CatalogError.ambiguousName(name, matches.map((m) => m.qualifiedName).join(", "));
}

export const NO_CHAT_MODELS_MESSAGE =
  "No chat models configured. Add a [providers.*] entry and set " +
  "chat.model to a provider:model_id.";

export function providerIsOff(providers: ProviderRegistryView, name: string): boolean {
  return providers.get(name)?.enabled === false;
}

export function firstChatModel({ models, providers }: { models: ModelCatalog; providers: ProviderRegistryView }): ResolvedModel | undefined {
  return [...models.chat.values()].find((model) => !providerIsOff(providers, model.providerKey));
}

function baseProviderDefaults(): ModelConfigFields {
  return { maxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS, maxContextTokens: DEFAULT_MAX_CONTEXT_TOKENS };
}

const MILLION_TOKEN_CLAUDE =
  /^claude-(?:(?:fable|mythos|opus|sonnet)-5(?:-\d+)?|(?:opus|sonnet)-4-[6-9]|haiku-5-[5-9])(?:-\d{8})?$/;

const MILLION_TOKEN_TAG = "[1m]";

const MILLION_TOKEN_UNTAGGED =
  /^claude-(?:(?:fable|mythos|opus|sonnet)-5(?:-\d+)?|opus-4-[7-9]|haiku-5-[5-9])(?:-\d{8})?$/;

export function canonicalModelId(modelId: string): string {
  if (!modelId.endsWith(MILLION_TOKEN_TAG)) return modelId;
  const untagged = modelId.slice(0, -MILLION_TOKEN_TAG.length);
  return MILLION_TOKEN_UNTAGGED.test(untagged) ? untagged : modelId;
}

export function canonicalModelName(name: string): string {
  const colon = name.indexOf(":");
  return colon < 0 ? canonicalModelId(name) : name.slice(0, colon + 1) + canonicalModelId(name.slice(colon + 1));
}

export function modelNames(model: Pick<ResolvedModel, "qualifiedName" | "providerKey" | "upstreamModelId">): string[] {
  return model.upstreamModelId === undefined ? [model.qualifiedName] : [model.qualifiedName, `${model.providerKey}:${model.upstreamModelId}`];
}

export function knownContextWindow(sdk: Sdk | undefined, ...modelIds: string[]): number | undefined {
  if (sdk !== "claude_agent" && sdk !== "anthropic") return undefined;
  if (modelIds.some((id) => id.endsWith("[1m]") || MILLION_TOKEN_CLAUDE.test(id))) return 1_000_000;
  return modelIds.some((id) => id.startsWith("claude-")) ? 200_000 : undefined;
}

export function hardcodedProviderDefaults(providerKey: string): ProviderConfig {
  const base = baseProviderDefaults();
  switch (providerKey) {
    case "claude_agent":
      return { fields: { sdk: "claude_agent" } };
    case "agy":
      return { fields: { sdk: "agy" } };
    case "anthropic":
      return { fields: { ...base, sdk: "anthropic", apiKeyEnv: "ANTHROPIC_API_KEY" } };
    case "openrouter":
      return {
        fields: {
          ...base,
          sdk: "openrouter",
          apiKeyEnv: "OPENROUTER_API_KEY",
          baseUrl: "https://openrouter.ai/api/v1",
        },
      };
    case "deepseek":
      return {
        fields: {
          ...base,
          sdk: "deepseek",
          apiKeyEnv: "DEEPSEEK_API_KEY",
          baseUrl: "https://api.deepseek.com/v1",
        },
      };
    case "moonshot":
    case "moonshotai":
      return {
        fields: {
          ...base,
          sdk: "moonshot",
          apiKeyEnv: "MOONSHOT_API_KEY",
          baseUrl: "https://api.moonshot.ai/v1",
        },
      };
    case "gemini":
      return { fields: { ...base, sdk: "gemini", apiKeyEnv: "GEMINI_API_KEY" } };
    case "xai":
      return {
        fields: {
          ...base,
          sdk: "openai",
          apiKeyEnv: "XAI_API_KEY",
          baseUrl: "https://api.x.ai/v1",
        },
      };
    case "zhipuai":
      return {
        fields: {
          ...base,
          sdk: "openai",
          apiKeyEnv: "ZAI_API_KEY",
          baseUrl: "https://open.bigmodel.cn/api/paas/v4",
        },
      };
    case ZAI_API_PROVIDER:
    case ZAI_SUB_PROVIDER:
      return {
        fields: {
          ...base,
          sdk: "zai",
          apiKeyEnv: "ZAI_API_KEY",
          baseUrl: zaiBaseUrl(providerKey),
          zaiClearReasoning: false,
        },
      };
    case NANOGPT_PROVIDER:
      return {
        fields: {
          ...base,
          sdk: "nanogpt",
          apiKeyEnv: "NANOGPT_API_KEY",
          baseUrl: NANOGPT_BASE_URL,
        },
      };
    case "opencode-go":
      return {
        fields: {
          ...base,
          apiKeyEnv: "OPENCODE_API_KEY",
          baseUrl: "https://opencode.ai/zen/go/v1",
        },
      };
    default:
      return { fields: {} };
  }
}

export function defaultSdk(providerKey: string): Sdk {
  switch (providerKey) {
    case "claude_agent":
      return "claude_agent";
    case "agy":
      return "agy";
    case "anthropic":
      return "anthropic";
    case "openrouter":
      return "openrouter";
    case "gemini":
      return "gemini";
    case "deepseek":
      return "deepseek";
    case "moonshot":
    case "moonshotai":
      return "moonshot";
    case "nanogpt":
      return "nanogpt";
    default:
      return isZaiProvider(providerKey) ? "zai" : "openai";
  }
}

function isTable(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function tomlTypeName(value: unknown): string {
  if (typeof value === "string") return "string";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "floating point";
  if (Array.isArray(value)) return "sequence";
  if (isTable(value)) return "map";
  return "unit";
}

function tomlValueRepr(value: unknown): string | undefined {
  if (Array.isArray(value) || isTable(value)) return undefined;
  return typeof value === "string" ? `"${value}"` : `\`${String(value)}\``;
}

export function invalidType(value: unknown, expected: string): string {
  const repr = tomlValueRepr(value);
  const got = repr === undefined ? tomlTypeName(value) : `${tomlTypeName(value)} ${repr}`;
  return `invalid type: ${got}, expected ${expected}`;
}

function readString(table: Record<string, unknown>, key: string): ParseResult<string | undefined> {
  const value = table[key];
  if (value === undefined) return { ok: undefined };
  if (typeof value !== "string") return within(key, { err: invalidType(value, "string") });
  return { ok: value };
}

function readBool(table: Record<string, unknown>, key: string): ParseResult<boolean | undefined> {
  const value = table[key];
  if (value === undefined) return { ok: undefined };
  if (typeof value !== "boolean") return within(key, { err: invalidType(value, "boolean") });
  return { ok: value };
}

function readU32(table: Record<string, unknown>, key: string): ParseResult<number | undefined> {
  const value = table[key];
  if (value === undefined) return { ok: undefined };
  if (typeof value !== "number" || !Number.isInteger(value)) {
    return within(key, { err: invalidType(value, "integer") });
  }
  if (value < 0 || value > 0xffff_ffff) {
    return within(key, { err: `invalid value: integer \`${value}\`, expected an integer from 0 to 4294967295` });
  }
  return { ok: value };
}

function readF64(table: Record<string, unknown>, key: string): ParseResult<number | undefined> {
  const value = table[key];
  if (value === undefined) return { ok: undefined };
  if (typeof value !== "number") return within(key, { err: invalidType(value, "number") });
  return { ok: value };
}

export function readModelConfigFields(table: Record<string, unknown>): ParseResult<ModelConfigFields> {
  const unknown = denyUnknown(table, [...MODEL_FIELDS, "sdk", "api_key_env", "base_url"]);
  if (unknown !== undefined) return { err: unknown };
  const out: ModelConfigFields = {};

  const sdkRaw = readString(table, "sdk");
  if ("err" in sdkRaw) return sdkRaw;
  if (sdkRaw.ok !== undefined) {
    const sdk = deserializeSdk(sdkRaw.ok);
    if ("err" in sdk) return within("sdk", sdk);
    out.sdk = sdk.ok;
  }

  const strings: [keyof ModelConfigFields, string][] = [
    ["apiKeyEnv", "api_key_env"],
    ["baseUrl", "base_url"],
    ["reasoningEffort", "reasoning_effort"],
    ["cacheTtl", "cache_ttl"],
  ];
  for (const [field, key] of strings) {
    const read = readString(table, key);
    if ("err" in read) return read;
    if (read.ok !== undefined) (out as Record<string, unknown>)[field] = read.ok;
  }

  const u32s: [keyof ModelConfigFields, string][] = [
    ["maxContextTokens", "max_context_tokens"],
    ["maxOutputTokens", "max_output_tokens"],
    ["reasoningBudgetTokens", "reasoning_budget_tokens"],
    ["maxToolRounds", "max_tool_rounds"],
  ];
  for (const [field, key] of u32s) {
    const read = readU32(table, key);
    if ("err" in read) return read;
    if (read.ok !== undefined) (out as Record<string, unknown>)[field] = read.ok;
  }

  const floats: [keyof ModelConfigFields, string][] = [
    ["temperature", "temperature"],
    ["topP", "top_p"],
  ];
  for (const [field, key] of floats) {
    const read = readF64(table, key);
    if ("err" in read) return read;
    if (read.ok !== undefined) (out as Record<string, unknown>)[field] = read.ok;
  }

  const bools: [keyof ModelConfigFields, string][] = [
    ["zaiClearReasoning", "zai_clear_reasoning"],
    ["supportsImages", "supports_images"],
  ];
  for (const [field, key] of bools) {
    const read = readBool(table, key);
    if ("err" in read) return read;
    if (read.ok !== undefined) (out as Record<string, unknown>)[field] = read.ok;
  }

  if (table["openrouter_routing"] !== undefined) {
    out.openrouterRouting = table["openrouter_routing"];
  }
  if (out.maxToolRounds === 0) return within("max_tool_rounds", { err: "must be positive" });
  if (table.reasoning_replay !== undefined) {
    const replay = table.reasoning_replay;
    if (replay === "all") out.reasoningReplay = "all";
    else if (replay === "none") out.reasoningReplay = "none";
    else return within("reasoning_replay", { err: "must be all or none" });
  }
  const mode = table["gemini_thinking_mode"];
  if (mode !== undefined) {
    if (!isGeminiThinkingMode(mode)) return within("gemini_thinking_mode", { err: "must be auto, budget, or level" });
    out.geminiThinkingMode = mode;
  }

  return { ok: out };
}

function denyUnknown(table: Record<string, unknown>, known: readonly string[]): string | undefined {
  for (const key of sortedKeys(table)) {
    if (!known.includes(key)) {
      return `unknown field \`${key}\`, expected ${expectedList(known)}`;
    }
  }
  return undefined;
}

function expectedList(known: readonly string[]): string {
  const head = known.slice(0, -1).map((k) => `\`${k}\``).join(", ");
  return `one of ${head}, \`${known[known.length - 1]}\``;
}

export function resolvedModelToWire(model: ResolvedModel): import("../protocol/operations.ts").ModelInfoResult {
  const or = <T>(v: T | undefined): T | null => v ?? null;
  return {
    name: model.name,
    qualified_name: model.qualifiedName,
    category: model.category,
    provider_key: model.providerKey,
    sdk: model.sdk,
    model_id: model.modelId,
    api_key_env: or(model.apiKeyEnv),
    base_url: or(model.baseUrl),
    max_context_tokens: or(model.maxContextTokens),
    max_output_tokens: or(model.maxOutputTokens),
    temperature: or(model.temperature),
    top_p: or(model.topP),
    reasoning_effort: or(model.reasoningEffort),
    reasoning_budget_tokens: or(model.reasoningBudgetTokens),
    cache_ttl: or(model.cacheTtl),
    cache_keepalive: or(keepaliveString(model.cacheKeepalive)),
    cache_keepalive_pings: or(model.cacheKeepalivePings),
    openrouter_routing: or(model.openrouterRouting),
    gemini_thinking_mode: or(model.geminiThinkingMode),
    zai_clear_reasoning: or(model.zaiClearReasoning),
    reasoning_replay: or(model.reasoningReplay),
    max_tool_rounds: or(model.maxToolRounds),
    supports_images: or(effectiveSupportsImages(model)),
  };
}
