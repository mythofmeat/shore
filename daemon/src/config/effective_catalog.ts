import { canonicalModelName, CatalogError, findModel, modelOf, providerIsOff, type ModelCatalog, type ModelSources, type ResolvedModel } from "./models.ts";
import { isVisible } from "./providers.ts";
import type { LoadedConfigView } from "./preferences.ts";
import { withLearnedContextSize } from "../llm/context_sizes.ts";
import { cachePath, readCacheSync, type DiscoveredModel } from "../llm/discovery.ts";
import { readLearnedImageSupport } from "../llm/image_support.ts";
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
    if (providerIsOff(config.providers, model.providerKey)) throw EffectiveCatalogError.notFound(name);
    return configuredModel(config, cacheDir, model);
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
      hits.push({ provider: providerKey, resolved: configuredModel(config, cacheDir, staticMatch), hidden: false });
      continue;
    }
    if (!entry.discover) continue;

    const disc = readProviderDiscovery(cacheDir, providerKey, name);
    if (disc === undefined) continue;
    hits.push({
      provider: providerKey,
      resolved: modelOf(providerKey, entry, name, config.models, { listed: disc, ...learnedFrom(cacheDir, providerKey)(name) }),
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
  const out: EffectiveModel[] = [...config.models.chat.values()].filter((model) => !providerIsOff(config.providers, model.providerKey)).map((model) => ({
    source: "static" as const,
    resolved: configuredModel(config, cacheDir, model),
    hidden: false,
    ...optionalSubscription(readProviderDiscovery(cacheDir, model.providerKey, model.modelId)),
  }));

  for (const [providerKey, entry] of config.providers.entries()) {
    if (!entry.enabled || !entry.discover) continue;
    const cache = readCacheSync(cachePath(cacheDir, providerKey));
    if (cache === undefined) continue;

    const discovered = [...cache.models].sort((a, b) => compareBytes(a.model_id, b.model_id));
    const learned = learnedFrom(cacheDir, providerKey);
    for (const disc of discovered) {
      if (findStaticByUpstream(config.models, providerKey, disc.model_id) !== undefined) continue;
      const hidden = !isVisible(entry.ignoreModels, disc.model_id);
      if (hidden && !includeHidden) continue;
      out.push({
        source: "discovered",
        resolved: modelOf(providerKey, entry, disc.model_id, config.models, { listed: disc, ...learned(disc.model_id) }),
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

function learnedFrom(cacheDir: string, providerKey: string): (modelId: string) => Pick<ModelSources, "refused" | "takesImages"> {
  const levels = readRefusedThinkingLevels(cacheDir, providerKey);
  const images = readLearnedImageSupport(cacheDir, providerKey);
  return (modelId) => ({ refused: levels[modelId] ?? [], takesImages: images[modelId] });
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
      return modelOf(provider, entry, modelId, config.models, { listed: disc, ...learnedFrom(cacheDir, provider)(modelId) });
    }
    if (!isVisible(entry.ignoreModels, modelId) && !includeHidden) {
      return EffectiveCatalogError.hidden(name, provider);
    }
  }

  return modelOf(provider, entry, modelId, config.models, learnedFrom(cacheDir, provider)(modelId));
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

export function configuredModel(config: LoadedConfigView, cacheDir: string, model: ResolvedModel): ResolvedModel {
  const table = config.models.tables.get(model.qualifiedName);
  if (table === undefined) return model;
  const { providerKey, modelId } = model;
  const entry = config.providers.get(providerKey);
  return modelOf(providerKey, entry, modelId, config.models, {
    table,
    listed: entry?.discover === true ? readProviderDiscovery(cacheDir, providerKey, modelId) : undefined,
    ...learnedFrom(cacheDir, providerKey)(modelId),
  });
}
