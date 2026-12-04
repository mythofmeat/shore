import { shoreLog } from "../log.ts";

import fs from "node:fs";
import path from "node:path";

import { makeProviderCacheFolderSync, providerCacheDir } from "../storage/provider_cache.ts";
import { describeError } from "./errors.ts";
import type { SidecarRequest } from "./types.ts";

const LEARNED_VERSION = 1;

interface LearnedFile {
  version: number;
  models: Record<string, string[]>;
}

export function refusedThinkingLevelsPath(cacheDir: string, providerKey: string): string {
  return path.join(providerCacheDir(cacheDir, providerKey), "thinking_levels.json");
}

export function readRefusedThinkingLevels(
  cacheDir: string,
  providerKey: string,
): Record<string, string[]> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(refusedThinkingLevelsPath(cacheDir, providerKey), "utf8"));
  } catch {
  }

  const models = (parsed as { models?: unknown } | null | undefined)?.models;
  if (typeof models !== "object" || models === null) return {};

  const out: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(models as Record<string, unknown>)) {
    const levels = Array.isArray(value) ? value.filter((level): level is string => typeof level === "string") : [];
    if (levels.length > 0) out[key] = levels;
  }
  return out;
}

export function recordRefusedThinkingLevel(
  cacheDir: string,
  providerKey: string,
  modelId: string,
  level: string,
): void {
  const existing = readRefusedThinkingLevels(cacheDir, providerKey);
  const known = existing[modelId] ?? [];
  if (known.includes(level)) return;

  const next: LearnedFile = {
    version: LEARNED_VERSION,
    models: { ...existing, [modelId]: [...known, level] },
  };
  const target = refusedThinkingLevelsPath(cacheDir, providerKey);
  try {
    makeProviderCacheFolderSync(target);
    fs.writeFileSync(target, `${JSON.stringify(next, null, 2)}\n`);
  } catch (e) {
    shoreLog.warn(
      `shore: could not record that ${providerKey}/${modelId} refuses thinking level ${level}: ${String(e)}`,
    );
    return;
  }
  shoreLog.warn(
    `shore: ${providerKey}/${modelId} refused thinking level ${level}; ` +
      `no longer offering it for this model, and a saved choice of it now falls back to the model's default`,
  );
}

const REFUSAL = /thinking level (\w+) is not supported/i;

export function refusedThinkingLevel(error: unknown): string | undefined {
  const level = REFUSAL.exec(describeError(error))?.[1];
  if (level === undefined) return undefined;
  const status = (error as { status?: unknown } | null | undefined)?.status;
  if (typeof status === "number" && (status < 400 || status >= 500)) return undefined;
  return level.toLowerCase();
}

export function noteRefusedThinkingLevel(cacheDir: string, request: SidecarRequest, error: unknown): void {
  if (request.sdk !== "gemini") return;
  const level = refusedThinkingLevel(error);
  if (level === undefined) return;
  recordRefusedThinkingLevel(cacheDir, request.provider_key ?? request.sdk, request.model, level);
}
