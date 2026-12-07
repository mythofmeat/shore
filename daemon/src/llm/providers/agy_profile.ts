import { join } from "node:path";

import { resolveShoreDirs } from "../../config/dirs.ts";
import { hostZone } from "../../ledger/zoned.ts";

export const AGY_AGENT = "shore";
export const AGY_MIN_VERSION = "1.5.22";

export interface AgyPaths {
  profile: string;
  agentFile: string;
  cwd: string;
  log: string;
  sessions: string;
}

export function agyRoot(): string {
  return join(resolveShoreDirs().cache, "agy");
}

export function agyPaths(root: string): AgyPaths {
  const profile = join(root, "profile");
  return {
    profile,
    agentFile: join(profile, "config", "agents", `${AGY_AGENT}.md`),
    cwd: join(root, "empty"),
    log: join(root, "acp.log"),
    sessions: join(root, "sessions.json"),
  };
}

export function agyCommand(paths: AgyPaths): string[] {
  return ["agy", "acp", "--gemini-dir", paths.profile, "--app-data-dir", "shore", "--agent", AGY_AGENT, "--log-file", paths.log];
}

export function agyEnvironment(daemonEnv: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return { PATH: daemonEnv.PATH ?? "", HOME: daemonEnv.HOME ?? "", TZ: hostZone() };
}

export function agentFile(systemPrompt: string, tools: readonly string[]): string {
  return [
    "---",
    `name: ${AGY_AGENT}`,
    "description: A Shore character.",
    "mainAgent: true",
    "subagent: false",
    "inheritCustomizations: false",
    "inheritMcp: false",
    "excludeDefaultComponents: true",
    `tools: [${tools.join(", ")}]`,
    "---",
    "",
    `# ${AGY_AGENT}`,
    "",
    systemPrompt,
    "",
  ].join("\n");
}

export function versionAtLeast(version: string, least: string): boolean {
  const have = version.split(".").map(Number);
  const want = least.split(".").map(Number);
  for (const [index, part] of want.entries()) {
    const mine = have[index] ?? 0;
    if (mine > part) return true;
    if (mine < part) return false;
  }
  return true;
}
