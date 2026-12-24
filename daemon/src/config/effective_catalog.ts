import {
  canonicalModelName,
  defaultSdk,
  findModel,
  hardcodedProviderDefaults,
  knownContextWindow,
  mergeFrom,
  resolvedModelFromParts,
  sdkFromWire,
  type ModelCatalog,
  type ModelConfigFields,
  type ResolvedModel,
  type Sdk,
} from "./models.ts";
import { CatalogError } from "./models.ts";
import { isVisible, type ProviderEntry } from "./providers.ts";
import type { LoadedConfigView } from "./preferences.ts";
import { withLearnedContextSize } from "../llm/context_sizes.ts";
import { cachePath, readCacheSync, type DiscoveredModel } from "../llm/discovery.ts";
import { discoveredMediaInputs } from "../llm/media_support.ts";
import { withoutRefusedEfforts } from "../llm/settings.ts";
import { readRefusedThinkingLevels } from "../llm/thinking_levels.ts";

export type EffectiveCatalogErrorKind = "not_found" | "ambiguous" | "hidden";

export class EffectiveCatalogError extends Error {
  constructor(
    readonly kind: EffectiveCatalogErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "EffectiveCatalogError";
  }

  static notFound(name: string): EffectiveCatalogError {
    return new EffectiveCatalogError(
      "not_found",
      `model ${JSON.stringify(name)} not found in static catalog or discovered models`,
    );
  }

  static ambiguous(name: string, locations: string): EffectiveCatalogError {
    return new EffectiveCatalogError(
      "ambiguous",
      `model name ${JSON.stringify(name)} is ambiguous across providers: ${locations}`,
    );
  }

  static hidden(name: string, provider: string): EffectiveCatalogError {
    return new EffectiveCatalogError(
      "hidden",
      `model ${JSON.stringify(name)} is hidden by providers.${provider}.ignore_models; ` +
        `pass include_hidden=true or update the ignore rules to allow it`,
    );
  }
}

import type { ModelSource as EffectiveSource } from "../protocol/operations.ts";

export interface EffectiveModel {
  source: EffectiveSource;
  resolved: ResolvedModel;
  hidden: boolean;
  subscriptionIncluded?: boolean;
}

export function findEffectiveModel(
  config: LoadedConfigView,
  cacheDir: string,
  name: string,
  includeHidden: boolean,
): ResolvedModel {
  return withLearnedContextSize(cacheDir, findConfiguredOrDiscovered(config, cacheDir, canonicalModelName(name), includeHidden));
}

function findConfiguredOrDiscovered(
  config: LoadedConfigView,
  cacheDir: string,
  name: string,
  includeHidden: boolean,
): ResolvedModel {
  try {
    const model = findModel(config.models, name);
    if (config.providers.get(model.providerKey)?.enabled === false) throw EffectiveCatalogError.notFound(name);
    return model;
  } catch (e) {
    if (!(e instanceof CatalogError)) throw e;
  }

  const colon = name.indexOf(":");
  if (colon >= 0) {
    const result = resolveProviderPrefixed(
      config,
      cacheDir,
      name,
      name.slice(0, colon),
      name.slice(colon + 1),
      includeHidden,
    );
    if (result !== undefined) {
      if (result instanceof EffectiveCatalogError) throw result;
      return result;
    }
  }

  const hits: { provider: string; resolved: ResolvedModel; hidden: boolean }[] = [];
  for (const [providerKey, entry] of config.providers.entries()) {
    if (!entry.enabled) continue;

    const staticMatch = findStaticByUpstream(config.models, providerKey, name);
    if (staticMatch !== undefined) {
      hits.push({ provider: providerKey, resolved: staticMatch, hidden: false });
      continue;
    }
    if (!entry.discover) continue;

    const disc = readProviderDiscovery(cacheDir, providerKey, name);
    if (disc === undefined) continue;
    hits.push({
      provider: providerKey,
      resolved: buildResolvedFromProvider(providerKey, entry, name, disc, refusedLevels(cacheDir, providerKey, name)),
      hidden: !isVisible(entry.ignoreModels, disc.model_id),
    });
  }

  const visible = includeHidden ? hits : hits.filter((h) => !h.hidden);
  const hiddenOnly = includeHidden ? [] : hits.filter((h) => h.hidden);

  if (visible.length === 1) return (visible[0] as (typeof visible)[number]).resolved;
  if (visible.length === 0) {
    const first = hiddenOnly[0];
    throw first === undefined
      ? EffectiveCatalogError.notFound(name)
      : EffectiveCatalogError.hidden(name, first.provider);
  }
  const locations = visible.map((h) => `${h.provider}:${h.resolved.modelId}`).join(", ");
  throw EffectiveCatalogError.ambiguous(name, locations);
}

export function listEffectiveModels(
  config: LoadedConfigView,
  cacheDir: string,
  includeHidden: boolean,
): EffectiveModel[] {
  const out: EffectiveModel[] = [...config.models.chat.values()].map((resolved) => ({
    source: "static" as const,
    resolved,
    hidden: false,
    ...optionalSubscription(readProviderDiscovery(cacheDir, resolved.providerKey, resolved.modelId)),
  }));

  for (const [providerKey, entry] of config.providers.entries()) {
    if (!entry.enabled || !entry.discover) continue;
    const cache = readCacheSync(cachePath(cacheDir, providerKey));
    if (cache === undefined) continue;

    const discovered = [...cache.models].sort((a, b) => compareBytes(a.model_id, b.model_id));
    const refused = readRefusedThinkingLevels(cacheDir, providerKey);
    for (const disc of discovered) {
      if (findStaticByUpstream(config.models, providerKey, disc.model_id) !== undefined) continue;
      const hidden = !isVisible(entry.ignoreModels, disc.model_id);
      if (hidden && !includeHidden) continue;
      out.push({
        source: "discovered",
        resolved: buildResolvedFromProvider(providerKey, entry, disc.model_id, disc, refused[disc.model_id] ?? []),
        hidden,
        ...optionalSubscription(disc),
      });
    }
  }
  return out.map((model) => ({ ...model, resolved: withLearnedContextSize(cacheDir, model.resolved) }));
}

function optionalSubscription(
  model: DiscoveredModel | undefined,
): { subscriptionIncluded?: boolean } {
  return model?.subscription_included === undefined
    ? {}
    : { subscriptionIncluded: model.subscription_included };
}

function compareBytes(a: string, b: string): number {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  return Buffer.compare(ab, bb);
}

function refusedLevels(cacheDir: string, providerKey: string, modelId: string): string[] {
  return readRefusedThinkingLevels(cacheDir, providerKey)[modelId] ?? [];
}

function readProviderDiscovery(
  cacheDir: string,
  providerKey: string,
  modelId: string,
): DiscoveredModel | undefined {
  const cache = readCacheSync(cachePath(cacheDir, providerKey));
  return cache?.models.find((m) => m.model_id === modelId) ?? cache?.models.find((m) => claudeCodeAlias(m) === modelId);
}

function claudeCodeAlias(model: DiscoveredModel): unknown {
  return model.sdk === "claude_agent" ? (model.raw_provider_metadata as { value?: unknown } | undefined)?.value : undefined;
}

function resolveProviderPrefixed(
  config: LoadedConfigView,
  cacheDir: string,
  name: string,
  provider: string,
  modelId: string,
  includeHidden: boolean,
): ResolvedModel | EffectiveCatalogError | undefined {
  if (provider === "" || modelId === "") return undefined;
  const entry = config.providers.get(provider);
  if (entry === undefined) return undefined;

  if (!entry.enabled) return undefined;

  if (entry.discover) {
    const disc = readProviderDiscovery(cacheDir, provider, modelId);
    if (disc !== undefined) {
      if (!isVisible(entry.ignoreModels, disc.model_id) && !includeHidden) {
        return EffectiveCatalogError.hidden(name, provider);
      }
      return buildResolvedFromProvider(provider, entry, modelId, disc, refusedLevels(cacheDir, provider, modelId));
    }
    if (!isVisible(entry.ignoreModels, modelId) && !includeHidden) {
      return EffectiveCatalogError.hidden(name, provider);
    }
  }

  return buildResolvedFromProvider(provider, entry, modelId, undefined, refusedLevels(cacheDir, provider, modelId));
}

function findStaticByUpstream(
  catalog: ModelCatalog,
  provider: string,
  modelId: string,
): ResolvedModel | undefined {
  for (const model of catalog.chat.values()) {
    if (model.providerKey === provider && model.modelId === modelId) return model;
  }
  return undefined;
}

function buildResolvedFromProvider(
  providerKey: string,
  entry: ProviderEntry,
  modelId: string,
  disc: DiscoveredModel | undefined,
  refused: readonly string[],
): ResolvedModel {
  const providerDefaults = hardcodedProviderDefaults(providerKey).fields;

  const sdk: Sdk =
    entry.sdk ??
    (providerKey === "nanogpt" ? providerDefaults.sdk : undefined) ??
    (modelId.startsWith("anthropic/") ? "anthropic" : undefined) ??
    providerDefaults.sdk ??
    (disc === undefined ? undefined : sdkFromWire(disc.sdk)) ??
    defaultSdk(providerKey);

  const baseUrl = entry.baseUrl ?? disc?.base_url ?? providerDefaults.baseUrl;
  const reported = asU32(disc?.context_length);
  const upstream = upstreamModelId(modelId, disc);
  const known = reported === undefined ? knownContextWindow(sdk, modelId, upstream) : undefined;
  const maxContextTokens = reported ?? known ?? providerDefaults.maxContextTokens;
  const maxOutputTokens = asU32(disc?.max_output_tokens) ?? providerDefaults.maxOutputTokens;

  const fields: ModelConfigFields = { sdk };
  if (baseUrl !== undefined) fields.baseUrl = baseUrl;
  if (maxContextTokens !== undefined) fields.maxContextTokens = maxContextTokens;
  if (maxOutputTokens !== undefined) fields.maxOutputTokens = maxOutputTokens;
  if (providerDefaults.zaiClearReasoning !== undefined) {
    fields.zaiClearReasoning = providerDefaults.zaiClearReasoning;
  }

  mergeFrom(fields, entry.defaults);

  const sdkFallback = fields.sdk ?? sdk;

  const resolved = resolvedModelFromParts(
    modelId,
    `${providerKey}:${modelId}`,
    "chat",
    providerKey,
    modelId,
    sdkFallback,
    fields,
    withoutRefusedEfforts(sdkFallback, disc?.support, refused),
    disc?.supports_images,
    discoveredMediaInputs(disc?.raw_provider_metadata),
  );
  const named = upstream === resolved.modelId ? resolved : { ...resolved, upstreamModelId: upstream };
  const guessed = known !== undefined && entry.defaults.maxContextTokens === undefined;
  return guessed ? { ...named, contextWindowGuessed: true } : named;
}

function upstreamModelId(modelId: string, disc: DiscoveredModel | undefined): string {
  const metadata = disc?.raw_provider_metadata;
  if (typeof metadata !== "object" || metadata === null) return modelId;
  const resolved = (metadata as { resolvedModel?: unknown }).resolvedModel;
  return typeof resolved === "string" && resolved !== "" ? resolved : modelId;
}

function asU32(value: number | undefined | null): number | undefined {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 0xffff_ffff) return undefined;
  return value;
}
