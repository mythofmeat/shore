import { shoreLog } from "../log.ts";

import fs from "node:fs";
import path from "node:path";

import type { ResolvedModel } from "../config/models.ts";
import { makeProviderCacheFolderSync, providerCacheDir } from "../storage/provider_cache.ts";
import { describeError } from "./errors.ts";

const LEARNED_VERSION = 1;

export function learnedContextSizesPath(cacheDir: string, providerKey: string): string {
  return path.join(providerCacheDir(cacheDir, providerKey), "context_sizes.json");
}

function isSize(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

export function readLearnedContextSizes(cacheDir: string, providerKey: string): Record<string, number> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(learnedContextSizesPath(cacheDir, providerKey), "utf8"));
  } catch {
  }

  const models = (parsed as { models?: unknown } | null | undefined)?.models;
  if (typeof models !== "object" || models === null) return {};

  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(models as Record<string, unknown>)) {
    if (isSize(value)) out[key] = value;
  }
  return out;
}

export function withLearnedContextSize(cacheDir: string, model: ResolvedModel): ResolvedModel {
  if (model.maxContextTokens !== undefined && model.contextWindowGuessed !== true) return model;
  const learned = readLearnedContextSizes(cacheDir, model.providerKey)[model.modelId];
  if (learned === undefined) return model;
  const { contextWindowGuessed: _guess, ...rest } = model;
  return { ...rest, maxContextTokens: learned };
}

export function recordContextSize(cacheDir: string, providerKey: string, modelId: string, size: unknown): void {
  if (!isSize(size)) return;
  const existing = readLearnedContextSizes(cacheDir, providerKey);
  if (existing[modelId] === size) return;

  const target = learnedContextSizesPath(cacheDir, providerKey);
  try {
    makeProviderCacheFolderSync(target);
    fs.writeFileSync(target, `${JSON.stringify({ version: LEARNED_VERSION, models: { ...existing, [modelId]: size } }, null, 2)}\n`);
  } catch (e) {
    shoreLog.warn(`shore: could not record the context size of ${providerKey}/${modelId}: ${describeError(e)}`);
    return;
  }
  shoreLog.info(`shore: ${providerKey}/${modelId} reported a context size of ${String(size)} tokens; Shore uses it from the next turn on`);
}
