import type { Sdk, ToolDefinition } from "./types.ts";

export const HARNESS_TOOLS: Readonly<Partial<Record<Sdk, ReadonlyMap<string, string>>>> = {
  claude_agent: new Map([["bash", "Bash"], ["read", "Read"]]),
  agy: new Map([["bash", "run_command"], ["read", "read_file"]]),
};

export function isHarness(sdk: Sdk): boolean {
  return HARNESS_TOOLS[sdk] !== undefined;
}

export function harnessToolFor(tools: ReadonlyMap<string, string>, def: ToolDefinition): string | undefined {
  return def.shore_runs === true ? undefined : tools.get(def.name);
}

export function harnessToolsOf(tools: ReadonlyMap<string, string>, defs: readonly ToolDefinition[]): string[] {
  return defs.flatMap((def) => harnessToolFor(tools, def) ?? []);
}

export function servedByShore(tools: ReadonlyMap<string, string>, defs: readonly ToolDefinition[]): ToolDefinition[] {
  return defs.filter((def) => harnessToolFor(tools, def) === undefined);
}
