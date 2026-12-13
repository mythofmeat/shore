import type { LoadedConfig } from "../config/loader.ts";
import { toCredentialsEntry, type ProviderEntry as RegistryEntry } from "../config/providers.ts";
import {
  characterDataDir,
  rustJoin,
  threadDataDir,
  MAIN_THREAD,
} from "../config/dirs.ts";
import { HISTORY_DB_FILE } from "../engine/history_store.ts";
import type { ProviderEntry } from "../llm/credentials.ts";
import { historyIndexPath } from "../memory/history_index.ts";
import { resolveDisplayName } from "../config/app.ts";
import { characterWorkspace } from "../tools/character_workspace.ts";
import type { ToolContext } from "../tools/dispatch.ts";
import type { McpRegistry } from "../tools/mcp_registry.ts";
import { Texts } from "../texts/texts.ts";
import type { SelfActions } from "../tools/self_actions.ts";

export interface ToolConversation {
  thread: string;
  recordWorkspaceWrite?: ToolContext["recordWorkspaceWrite"];
}

export interface ToolContextDeps extends Partial<ToolConversation> {
  dryRun?: boolean;
  signal?: AbortSignal;
  mcpRegistry?: Pick<McpRegistry, "call">;
  mcpToolDefs?: McpRegistry["toolDefsFiltered"];
  deferEdit?: (path: string) => Promise<void> | void;
  historyUpToDate?: (character: string) => Promise<void>;
  self?: (character: string, from: string) => SelfActions;
}

export async function buildToolContext(
  config: LoadedConfig,
  dataDir: string,
  charName: string,
  deps: ToolContextDeps = {},
): Promise<ToolContext> {
  const charDataDir = characterDataDir(dataDir, charName);
  const configDir = config.dirs.config;
  const workspace = characterWorkspace(config, charName);

  const mcp = deps.mcpRegistry;
  const userName = resolveDisplayName(config.app.chat);

  const texts = Texts.of(config);
  const ctx: ToolContext = {
    texts,
    thread: deps.thread ?? MAIN_THREAD,
    ...(deps.dryRun === undefined ? {} : { dryRun: deps.dryRun }),
    ...(deps.signal === undefined ? {} : { signal: deps.signal }),
    images: config.app.images,
    cacheDir: config.dirs.cache,
    workspaceDir: workspace.dir,
    workspace,
    characterDataDir: charDataDir,
    conversationDir: threadDataDir(dataDir, charName, deps.thread ?? MAIN_THREAD),
    historyDbPath: rustJoin(dataDir, HISTORY_DB_FILE),
    characterName: charName,
    configDir,
    historyIndexPath: historyIndexPath(config.dirs.cache, charName),
    userName,
    ...(deps.historyUpToDate === undefined ? {} : { historyUpToDate: async () => { await deps.historyUpToDate?.(charName); } }),
    ...(deps.self === undefined ? {} : { self: deps.self(charName, deps.thread ?? MAIN_THREAD) }),
    ...(deps.deferEdit === undefined ? {} : { deferEdit: deps.deferEdit }),
    ...(mcp === undefined
      ? {}
      : {
          mcpCall: (name: string, input: unknown, signal?: AbortSignal) =>
            mcp.call(name, input, texts, signal),
        }),
  };

  return ctx;
}

export function credentialEntry(entry: RegistryEntry): ProviderEntry {
  return toCredentialsEntry(entry);
}
