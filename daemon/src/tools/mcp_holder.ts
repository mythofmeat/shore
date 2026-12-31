import type { McpServerConfig } from "../config/app.ts";
import type { ToolDefinition } from "../llm/types.ts";
import type { Texts } from "../texts/texts.ts";
import { compareByCodePoint } from "../util/sort.ts";
import { InvalidArgs } from "./errors.ts";
import { toToolDef, type McpRegistry, type McpServerConfigView, type McpServerStatus, type McpToolDef } from "./mcp_registry.ts";
import { toolPatternMatches } from "./registry.ts";

export type McpServers = ReadonlyMap<string, McpServerConfig>;

export interface McpTools {
  toolDefsFiltered(patterns: readonly string[], servers: McpServers): ToolDefinition[];
  call(fullName: string, args: unknown, texts: Texts, servers: McpServers, signal?: AbortSignal): Promise<unknown>;
}

export interface WantedMcpServer {
  name: string;
  view: McpServerConfigView;
}

export interface McpServerUse {
  who: string;
  name: string;
  key: string;
}

function sortedEntries(map: ReadonlyMap<string, string>): [string, string][] {
  return [...map].sort(([a], [b]) => compareByCodePoint(a, b));
}

export function mcpServerKey(name: string, server: McpServerConfig): string {
  return JSON.stringify([
    name,
    server.command ?? null,
    server.args,
    sortedEntries(server.env),
    server.working_dir ?? null,
    server.user ?? null,
    server.url ?? null,
    sortedEntries(server.headers),
    server.bearer_token_env ?? null,
  ]);
}

export class McpHolder implements McpTools {
  #registries: ReadonlyMap<string, McpRegistry>;
  #uses: readonly McpServerUse[] = [];

  constructor(registries: ReadonlyMap<string, McpRegistry>) {
    this.#registries = registries;
  }

  get registries(): ReadonlyMap<string, McpRegistry> {
    return this.#registries;
  }

  holds(registry: McpRegistry): boolean {
    return [...this.#registries.values()].includes(registry);
  }

  replace(next: ReadonlyMap<string, McpRegistry>, uses: readonly McpServerUse[] = []): McpRegistry[] {
    this.#uses = uses;
    const kept = new Set(next.values());
    const dropped = [...this.#registries.values()].filter((registry) => !kept.has(registry));
    this.#registries = next;
    return dropped;
  }

  keepFor(uses: readonly McpServerUse[]): void {
    const kept = new Map(this.#registries);
    for (const { who, name, key } of uses) {
      const before = this.#uses.find((use) => use.who === who && use.name === name);
      const registry = before === undefined ? undefined : this.#registries.get(before.key);
      if (registry !== undefined && !kept.has(key)) kept.set(key, registry);
    }
    this.#registries = kept;
    this.#uses = uses;
  }

  #servedBy(servers: McpServers): [string, McpRegistry][] {
    const served: [string, McpRegistry][] = [];
    for (const [name, server] of servers) {
      const registry = this.#registries.get(mcpServerKey(name, server));
      if (registry !== undefined) served.push([name, registry]);
    }
    return served;
  }

  tools(servers: McpServers): McpToolDef[] {
    return this.#servedBy(servers)
      .flatMap(([, registry]) => registry.allTools())
      .sort((a, b) => compareByCodePoint(a.full_name, b.full_name));
  }

  toolDefsFiltered(patterns: readonly string[], servers: McpServers): ToolDefinition[] {
    return this.tools(servers)
      .filter((tool) => patterns.some((pattern) => toolPatternMatches(pattern, tool.full_name)))
      .map(toToolDef);
  }

  async call(fullName: string, args: unknown, texts: Texts, servers: McpServers, signal?: AbortSignal): Promise<unknown> {
    const owner = this.#servedBy(servers)
      .filter(([name]) => fullName.startsWith(`mcp__${name}__`))
      .sort(([a], [b]) => b.length - a.length)[0];
    if (owner === undefined) throw new InvalidArgs(texts.always("tool_not_implemented", { tool: fullName }));
    return await owner[1].call(fullName, args, texts, signal);
  }

  serverStatus(servers: McpServers): McpServerStatus[] {
    return this.#servedBy(servers)
      .flatMap(([, registry]) => registry.serverStatus())
      .sort((a, b) => compareByCodePoint(a.name, b.name));
  }

  async shutdown(): Promise<void> {
    await Promise.all([...this.#registries.values()].map(async (registry) => { await registry.shutdown(); }));
  }
}
