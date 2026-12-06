import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface ClaudeCodePin {
  readonly version: string;
  readonly integrity: Readonly<Record<string, string>>;
}

const SDK = "@anthropic-ai/claude-agent-sdk";

export function pinFromLock(lock: string): ClaudeCodePin {
  const packages = (Bun.JSONC.parse(lock) as { packages: Record<string, readonly unknown[]> }).packages;
  const resolved = packages[SDK]?.[0];
  if (typeof resolved !== "string") throw new Error(`bun.lock has no ${SDK}`);
  const version = resolved.slice(SDK.length + 1);
  const integrity: Record<string, string> = {};
  for (const [name, entry] of Object.entries(packages)) {
    if (name.startsWith(`${SDK}-`) && entry[0] === `${name}@${version}`) integrity[name.slice(SDK.length + 1)] = String(entry[3]);
  }
  return { version, integrity };
}

export function claudeCodePin(lockfile: string = join(import.meta.dir, "..", "..", "..", "bun.lock")): ClaudeCodePin {
  return pinFromLock(readFileSync(lockfile, "utf8"));
}
