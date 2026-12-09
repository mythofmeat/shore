import type { LoadedConfig } from "./loader.ts";
import { serializeConfigValue } from "./serialize.ts";

const RESTART_REQUIRED_SECTIONS = ["daemon", "notifications"] as const;

export function requiresRestart(key: string): boolean {
  return RESTART_REQUIRED_SECTIONS.some((section) => key === section || key.startsWith(`${section}.`));
}

export function restartRequiredChanges(old: LoadedConfig, fresh: LoadedConfig): string[] {
  return RESTART_REQUIRED_SECTIONS
    .filter((section) => !Bun.deepEquals(serializeConfigValue(old.app[section]), serializeConfigValue(fresh.app[section])))
    .map((section) => `[${section}]`);
}
