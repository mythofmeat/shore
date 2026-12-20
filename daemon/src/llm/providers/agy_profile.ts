import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";

import { resolveShoreDirs } from "../../config/dirs.ts";
import { hostZone } from "../../ledger/zoned.ts";

export const AGY_AGENT = "shore";
export const AGY_MIN_VERSION = "1.5.32";
export const AGY_COMPACT_PERCENT = 80;
export const AGY_DATA_FOLDER = ".agy";
export const AGY_HOOKS_FILE = "hooks.json";

export interface AgyPaths {
  home: string;
  profile: string;
  agentFile: string;
  hooksFile: string;
  mcpConfig: string;
  cwd: string;
  log: string;
  stalledLog: string;
  sessions: string;
}

export function agyRoot(): string {
  return join(resolveShoreDirs().cache, "agy");
}

export function agyDataRoot(): string {
  return join(resolveShoreDirs().data, AGY_DATA_FOLDER);
}

const KEPT = ["home", "sessions.json"];

export function moveAgyState(from: string, to: string, rename: (from: string, to: string) => void = renameSync): void {
  for (const name of KEPT) {
    const old = join(from, name);
    const kept = join(to, name);
    if (!existsSync(old) || existsSync(kept)) continue;
    mkdirSync(to, { recursive: true });
    try {
      rename(old, kept);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
      const moving = `${kept}.moving`;
      rmSync(moving, { recursive: true, force: true });
      cpSync(old, moving, { recursive: true, verbatimSymlinks: true });
      renameSync(moving, kept);
      rmSync(old, { recursive: true });
    }
  }
}

export function agyPaths(root: string, data: string = root): AgyPaths {
  const home = join(data, "home");
  const profile = join(home, ".gemini");
  return {
    home,
    profile,
    agentFile: join(profile, "config", "agents", `${AGY_AGENT}.md`),
    hooksFile: join(profile, "config", AGY_HOOKS_FILE),
    mcpConfig: join(profile, "config", "mcp_config.json"),
    cwd: join(root, "empty"),
    log: join(root, "acp.log"),
    stalledLog: join(root, "acp.stalled.log"),
    sessions: join(data, "sessions.json"),
  };
}

export function agyCommand(agy: string, paths: AgyPaths): string[] {
  return [agy, "acp", "--gemini-dir", paths.profile, "--agent", AGY_AGENT, "--log-file", paths.log];
}

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CLEAN = ["conversations", "clean", "--yes"];

export function agyCleanUnusedCommand(agy: string): string[] {
  return [agy, ...CLEAN, "--older-than", "30d"];
}

export function agyCleanCommand(agy: string, sessionId: string): string[] | undefined {
  return SESSION_ID.test(sessionId) ? [agy, ...CLEAN, sessionId] : undefined;
}

export function agyBrain(paths: AgyPaths, sessionId: string): string | undefined {
  return SESSION_ID.test(sessionId) ? join(paths.profile, "antigravity-cli", "brain", sessionId) : undefined;
}

export function agyStrayBrains(paths: AgyPaths): string[] {
  const store = join(paths.profile, "antigravity-cli");
  try {
    return readdirSync(join(store, "brain")).filter((name) => SESSION_ID.test(name) && !existsSync(join(store, "conversations", `${name}.db`)));
  } catch {
    return [];
  }
}

export type AgyRun = (command: string[], env: Record<string, string | undefined>) => Promise<void>;

export const AGY_RUN_WITHIN_MS = 10_000;

export async function runAgy(command: string[], env: Record<string, string | undefined>, withinMs = AGY_RUN_WITHIN_MS): Promise<void> {
  await Bun.spawn(command, { env, stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: withinMs }).exited;
}

export function agyUsageCommand(agy: string): string[] {
  return [agy, "usage"];
}

export function agyLoginCommand(agy: string, paths: AgyPaths): string[] {
  return [agy, "acp", "--login", "--gemini-dir", paths.profile];
}

export interface AgyOutput {
  code: number;
  out: string;
  err: string;
}

export type AgyRead = (command: string[], env: Record<string, string | undefined>) => Promise<AgyOutput>;

export async function readAgy(command: string[], env: Record<string, string | undefined>, withinMs = AGY_RUN_WITHIN_MS): Promise<AgyOutput> {
  const child = Bun.spawn(command, { env, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: withinMs });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { code, out, err };
}

export function agyEnvironment(daemonEnv: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return { PATH: daemonEnv.PATH ?? "", HOME: daemonEnv.HOME ?? "", TZ: hostZone(), AGY_CLI_AUTO_COMPACT_OVERRIDE: `${String(AGY_COMPACT_PERCENT)}%` };
}

export function agentFile(systemPrompt: string, tools: readonly string[] = [], mcp = false): string {
  return [
    "---",
    `name: ${AGY_AGENT}`,
    "description: A Shore character.",
    "mainAgent: true",
    "subagent: false",
    "inheritCustomizations: false",
    `inheritMcp: ${String(mcp)}`,
    "excludeDefaultComponents: true",
    `tools: [${tools.join(", ")}]`,
    ...(tools.length === 0 ? [] : [`hooks: [../${AGY_HOOKS_FILE}]`]),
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
