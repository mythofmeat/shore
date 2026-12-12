import { join } from "node:path";
import { HISTORY_DB_FILE } from "../engine/history_store.ts";
import { firstUnreadReply } from "../engine/threads.ts";
import { onSegmentArchive } from "../memory/compaction/archive.ts";
import { SegmentLabels } from "../memory/compaction/label.ts";
import { ThreadTitles } from "./thread_title.ts";
import { shoreLog } from "../log.ts";

import { compactionGenerate } from "../autonomy/in_process.ts";
import type { InvalidationReason, LastRequestCache } from "../cache/last_request.ts";
import type { TurnAutonomyBridge } from "../autonomy/registration.ts";
import { CharacterError, type CharacterRegistry } from "../characters.ts";
import { ArchiveSpool } from "../commands/archive_spool.ts";
import type { CommandDeps } from "../commands/dispatch.ts";
import type { ThreadReads } from "../commands/threads.ts";
import type { ConfigRuntime } from "../commands/config.ts";
import {
  characterConfigDir,
  characterDataDir,
  discoverCharacters,
  rustJoin,
} from "../config/dirs.ts";
import { loadCharacterConfig, loadConfig, type LoadedConfig } from "../config/loader.ts";
import { restartRequiredChanges } from "../config/restart.ts";
import type { Diagnostics } from "../diagnostics.ts";
import {
  newlyCrossedBudgetWarnings,
  usageConfigView,
  type UsageBudgetWarningEvent,
  type UsageConfig,
} from "../ledger/budget.ts";
import { ledgerFor } from "../ledger/record.ts";
import { claudePlanLimitsState, newlyCrossedPlanLimitWarnings, type PlanCall, type PlanLimitWarningEvent } from "../ledger/plan_limits.ts";
import { newlyCrossedAgyPlanLimitWarnings } from "../ledger/agy_plan_limits.ts";
import { refreshAgyAccount } from "../llm/agy_account.ts";
import type { SidecarProvider, SidecarRequest } from "../llm/types.ts";
import { queueDeferredEdit } from "../memory/deferred_edits.ts";
import { compactionRunner } from "../memory/compaction/run.ts";
import type { Command } from "../protocol/client.ts";
import type { OperationDescriptor, RunningStatusReport } from "../protocol/operations.ts";
import type { ServerMessage } from "../protocol/server.ts";
import { commandCatalogue } from "../commands/registry.ts";
import { changesState, operationPolicy } from "../operations/policy.ts";
import {
  applySubscriptionProviders,
  mcpConfigView,
  sharedToolDeps,
  type ShoreRuntime,
} from "../runtime.ts";
import { McpRegistry } from "../tools/mcp_registry.ts";
import { pluginsDir } from "../config/dirs.ts";
import { startCharacterThread } from "./start_thread.ts";
import { editCharacterThread } from "./edit_thread.ts";
import { historyMessage, type HandshakeProvider } from "../swp/handshake.ts";
import type { SessionRouter } from "../swp/session.ts";
import { deferEditTo } from "../tools/dispatch.ts";
import { makeDispatchCommand, type CommandPathDeps } from "./commands.ts";
import type { DispatchRuntime, ReloadSummary } from "./command_dispatch.ts";
import { replyMessages, type ReplyMessages } from "./reply_messages.ts";
import {
  generationEngine,
  makeRunGeneration,
  type GenerationDeps,
  type GenerationRegistry,
  type ToolTurn,
} from "./generation.ts";
import type {
  GenerationParams,
  HandlerRegistry,
  MessageHandlerDeps,
  RunGeneration,
} from "./router.ts";
import type { ToolContextDeps } from "./tool_context.ts";
import { characterWorkspace } from "../tools/character_workspace.ts";
import { sharePictureFolders } from "../tools/picture_access.ts";

export interface GenerationAssembly {
  runtime: ShoreRuntime;
  providers: Partial<Record<SidecarRequest["sdk"], SidecarProvider>>;
  autonomy: TurnAutonomyBridge;
  emitEvent: (message: ServerMessage) => void;
  diagnostics: Diagnostics;
  env?: NodeJS.ProcessEnv | undefined;
  now?: (() => number) | undefined;
}

export function buildGenerationDeps(a: GenerationAssembly): GenerationDeps {
  const { runtime } = a;
  const dataDir = runtime.config.dirs.data;
  const ledgerPath = rustJoin(dataDir, "shore.db");
  const usage = (character: string) =>
    usageConfigView(runtime.registry.effectiveConfig(character).app);

  return {
    registry: generationRegistry(runtime.registry),
    dataDir,
    providers: a.providers,
    autonomy: turnAutonomy(a.autonomy, runtime.cache),
    runningWake: (character) => runtime.autonomy.runningWake(character),
    scheduleNews: async (character, words) => await runtime.triggers.news(character, words),
    notifier: runtime.notifier,
    diagnostics: a.diagnostics,
    emitEvent: a.emitEvent,
    mcpRegistry: {
      toolDefsFiltered: (patterns) => runtime.mcp.current.toolDefsFiltered(patterns),
      ...runtime.mcp.callView(),
    },
    compaction: chatCompactionRunner(a),
    threadTitles: nameNewThreads(a),
    newlyCrossedUsageBudgetWarnings: usageBudgetWarnings(ledgerPath, usage, a.now),
    newlyCrossedPlanLimitWarnings: planLimitWarnings(ledgerPath, usage, a.now),
    ledgerPath,
    tools: (charName, turn) => chatToolDeps(a, charName, turn),
    ...(a.env === undefined ? {} : { env: a.env }),
  };
}

export function generationRegistry(registry: CharacterRegistry): GenerationRegistry {
  return {
    getOrCreate: async (name, thread) =>
      generationEngine(await registry.getOrCreate(name, thread)),
    effectiveConfig: (name) => registry.effectiveConfig(name),
    listThreads: (name) => registry.listThreads(name),
    wakesThread: (name) => registry.wakesThread(name),
    resumeThread: async (name, thread) => { await registry.setThreadOnHold(name, thread, false); },
  };
}

export function turnAutonomy(
  bridge: TurnAutonomyBridge,
  cache: Pick<LastRequestCache, "set">,
): GenerationDeps["autonomy"] {
  return {
    ensureState: (character, config) => bridge.ensureState(character, config),
    needsActivityBackfill: (character) => bridge.needsActivityBackfill(character),
    backfillActivity: (character, timestamps) => {
      bridge.backfillActivity(character, timestamps);
    },
    onUserMessage: (character, turnCount) => {
      bridge.onUserMessage(character, turnCount);
    },
    onUserActivityElsewhere: (character) => {
      bridge.onUserActivityElsewhere(character);
    },
    shouldCompactNow: (character, turnCount, contextTokens, crowded) =>
      bridge.shouldCompactNow(character, turnCount, contextTokens, crowded),
    onCompactionComplete: (character, retained) => {
      bridge.onCompactionComplete(character, retained);
    },
    onCompactionFailed: (character) => {
      bridge.onCompactionFailed(character);
    },
    notifyAssistantMessage: (character, turnCount) => {
      bridge.onAssistantMessage(character, turnCount);
    },
    notifyLastRequest: (character, request, keepalive, thread) => {
      cache.set(character, request as SidecarRequest, keepalive, true, thread);
    },
  };
}

export type ToolAssembly = Pick<
  GenerationAssembly,
  "runtime" | "providers" | "diagnostics" | "env"
> & Partial<Pick<GenerationAssembly, "emitEvent">>;

function runtimeToolDeps(a: ToolAssembly, turn?: ToolTurn): ToolContextDeps {
  const { runtime } = a;
  return sharedToolDeps(runtime.config, runtime.mcp, runtime.autonomy, {
    registry: runtime.registry,
    env: a.env,
    turn,
    historyIndex: () => runtime.historyIndex,
  }, runtime.triggers);
}

export function chatToolDeps(
  a: ToolAssembly,
  charName: string,
  turn: ToolTurn,
): ToolContextDeps {
  const { runtime } = a;
  return {
    ...runtimeToolDeps(a, turn),
    deferEdit: deferEditTo(
      characterDataDir(runtime.config.dirs.data, charName),
      (dir, path) => queueDeferredEdit(dir, path, turn.thread),
    ),
    startThread: (character, request) => startCharacterThread(
      { registry: runtime.registry, dataDir: runtime.config.dirs.data, emitEvent: a.emitEvent },
      character,
      request,
    ),
    editThread: (character, request) => editCharacterThread(
      { registry: runtime.registry, emitEvent: a.emitEvent },
      character,
      request,
    ),
  };
}

export function chatCompactionRunner(a: GenerationAssembly): GenerationDeps["compaction"] {
  const { runtime } = a;
  const runner = compactionRunner({
    ...(a.env === undefined ? {} : { env: a.env }),
    cache: runtime.cache,
    rebuild: { mcpRegistry: runtime.mcp.current },
    tools: runtimeToolDeps(a),
  });
  return {
    ...runner,
    run: async (character, config, thread) => await runtime.snapshotGate.withActivity(async () => await runner.run(character, config, thread)),
  };
}

export function labelNewSegments(a: GenerationAssembly): { stop: () => void; settled: () => Promise<void> } {
  const { runtime } = a;
  const labels = new SegmentLabels(() => ({
    config: runtime.registry.globalConfig(),
    generate: compactionGenerate({
      providers: a.providers,
      config: runtime.config,
      ...(a.env === undefined ? {} : { env: a.env }),
    }),
    ...(a.env === undefined ? {} : { env: a.env }),
  }));
  return { stop: onSegmentArchive(join(runtime.config.dirs.data, HISTORY_DB_FILE), labels.hook), settled: () => labels.settled() };
}

export function nameNewThreads(a: GenerationAssembly): ThreadTitles {
  const { runtime } = a;
  return new ThreadTitles(() => ({
    config: (character) => runtime.registry.effectiveConfig(character),
    generate: compactionGenerate({
      providers: a.providers,
      config: runtime.config,
      ...(a.env === undefined ? {} : { env: a.env }),
    }),
    label: async (character, thread, label) => {
      const named = await runtime.registry.setAutoLabel(character, thread, label);
      if (named !== undefined) a.emitEvent({ type: "threads_changed", character, thread });
      return named !== undefined;
    },
    ...(a.env === undefined ? {} : { env: a.env }),
  }));
}

export function usageBudgetWarnings(
  ledgerPath: string,
  usage: (character: string) => UsageConfig | undefined,
  now: (() => number) | undefined,
): (character: string) => Promise<UsageBudgetWarningEvent[]> {
  const clock = now ?? (() => Date.now());
  return (character) => {
    const config = usage(character);
    if (config === undefined || (config.budgets ?? []).length === 0) {
      return Promise.resolve([]);
    }
    const ledger = ledgerFor(ledgerPath);
    if (ledger === null) return Promise.resolve([]);
    return Promise.resolve(newlyCrossedBudgetWarnings(ledger.database, config, clock()));
  };
}

export function planLimitWarnings(
  ledgerPath: string,
  usage: (character: string) => UsageConfig | undefined,
  now: (() => number) | undefined,
): (character: string, call: PlanCall) => Promise<PlanLimitWarningEvent[]> {
  const clock = now ?? (() => Date.now());
  return async (character, call) => {
    if (call.sdk === "agy") await refreshAgyAccount(0, clock());
    else if (claudePlanLimitsState() === undefined) return [];
    const ledger = ledgerFor(ledgerPath);
    if (ledger === null) return [];
    return call.sdk === "agy"
      ? newlyCrossedAgyPlanLimitWarnings(ledger.database, usage(character), clock(), call.model)
      : newlyCrossedPlanLimitWarnings(ledger.database, usage(character), clock());
  };
}

export interface HandlerAssembly
  extends Omit<GenerationAssembly, "emitEvent">,
    Omit<CommandAssembly, "runtime" | "autonomy" | "diagnostics" | "providers" | "env"> {
  runtime: ShoreRuntime;
  emitEvent: (message: ServerMessage) => void;
  log?: MessageHandlerDeps["log"];
}

export function buildRunGeneration(a: GenerationAssembly): RunGeneration {
  const deps = buildGenerationDeps(a);
  return async (params) => {
    const sent: ReplyMessages[] = [];
    await makeRunGeneration({
      ...deps,
      tools: (charName, turn) => {
        const tools = chatToolDeps(a, charName, turn);
        const messages = replyMessages(a, charName, turn, tools.push);
        sent.push(messages);
        return { ...tools, sendMessage: messages.send };
      },
    })(params);
    for (const messages of sent) await messages.deliver();
  };
}

const EXCLUSIVE_COMMANDS = new Set([
  "export_character",
  "export_backup",
  "import_character",
  "import_archive",
  "delete_character",
  "fork_thread",
]);

export function buildMessageHandlerDeps(a: HandlerAssembly): MessageHandlerDeps {
  async function runGenerationInForeground(params: GenerationParams): Promise<void> {
    await a.runtime.snapshotGate.withActivity(async () => {
      const endForeground = a.runtime.historyIndex.beginForeground();
      const endAutonomyForeground = a.runtime.autonomy.beginForeground(params.charName);
      try {
        await runGeneration(params);
      } finally {
        endAutonomyForeground();
        endForeground();
      }
    });
  }

  const runGeneration = buildRunGeneration(a);
  const dispatchCommand = makeDispatchCommand(buildCommandPathDeps(a));
  return {
    router: a.router,
    registry: handlerRegistry(a.runtime.registry),
    commandChangesState,
    commandOnlyReads,
    halted: () => a.runtime.halt.halted,
    notifier: a.runtime.notifier,
    dispatchCommand: async (command, meta, signal) => {
      const run = async () => {
        signal.throwIfAborted();
        const endForeground = a.runtime.historyIndex.beginForeground();
        try {
          return await dispatchCommand(command, meta, signal);
        } finally {
          endForeground();
        }
      };
      return EXCLUSIVE_COMMANDS.has(command.name) || command.name === "halt"
        ? await run()
        : await a.runtime.snapshotGate.withActivity(run);
    },
    runGeneration: runGenerationInForeground,
    ...(a.log === undefined ? {} : { log: a.log }),
  };
}

export function handlerRegistry(
  registry: Pick<CharacterRegistry, "resolveCharacter"> & Partial<Pick<CharacterRegistry, "homeThread" | "listThreads">>,
): HandlerRegistry {
  return {
    resolveCharacter: (selected) => {
      try {
        return { name: registry.resolveCharacter(selected ?? undefined) };
      } catch (e) {
        return { error: e instanceof CharacterError ? e.message : String(e) };
      }
    },
    resolveThread: (character, selected) => {
      if (registry.listThreads === undefined || registry.homeThread === undefined) return selected;
      if (selected !== null && registry.listThreads(character).some((thread) => thread.id === selected)) return selected;
      return registry.homeThread(character);
    },
  };
}

const commandDescriptors = new Map<string, OperationDescriptor>(commandCatalogue().map((operation) => [operation.name, operation]));

export function commandChangesState(cmd: Command): boolean {
  const descriptor = commandDescriptors.get(cmd.name);
  if (descriptor === undefined) return true;
  return changesState(descriptor, commandInput(cmd));
}

export function commandOnlyReads(cmd: Command): boolean {
  const descriptor = commandDescriptors.get(cmd.name);
  if (descriptor === undefined) return false;
  return operationPolicy(descriptor, commandInput(cmd)).effects.every((effect) => effect === "read");
}

function commandInput(cmd: Command): Record<string, unknown> {
  return typeof cmd.args === "object" && cmd.args !== null && !Array.isArray(cmd.args) ? cmd.args as Record<string, unknown> : {};
}

export interface CommandAssembly {
  runtime: ShoreRuntime;
  autonomy: TurnAutonomyBridge;
  diagnostics: Diagnostics;
  router: SessionRouter;
  handshake: HandshakeProvider;
  reads?: ThreadReads;
  providers: Partial<Record<SidecarRequest["sdk"], SidecarProvider>>;
  env?: NodeJS.ProcessEnv | undefined;
  running?: () => RunningStatusReport;
  emitEvent?: (message: ServerMessage) => void;
  transfers?: ArchiveSpool;
}

export function buildCommandPathDeps(a: CommandAssembly): CommandPathDeps {
  const { runtime } = a;
  return {
    registry: runtime.registry,
    globalConfig: () => runtime.registry.globalConfig(),
    configPath: runtime.configPath,
    dataDir: runtime.config.dirs.data,
    halt: runtime.halt,
    commands: commandDeps(a),
    runtime: configRuntime(a),
    dispatchRuntime: dispatchRuntime(a),
    router: a.router,
    handshake: a.handshake,
    ...(a.env === undefined ? {} : { env: a.env }),
  };
}

function configRuntime(a: CommandAssembly): ConfigRuntime {
  const { runtime } = a;
  return {
    globalConfig: () => runtime.registry.globalConfig(),
    reloadRuntimeConfig: () => {
      a.autonomy.reloadConfig((name) => runtime.registry.effectiveConfig(name));
    },
    adoptGlobalConfig: (fresh) => {
      runtime.registry.setGlobalConfig(fresh);
    },
    notifyPromptSnapshotRefreshed: (character) => {
      runtime.cache.invalidate(character, "prompt_reload");
      void runtime.cache
        .reprimeFromDisk(character, runtime.config.dirs.data, runtime.registry.effectiveConfig(character), {
          mcpRegistry: runtime.mcp.current,
          ...(a.env === undefined ? {} : { env: a.env }),
        })
        .catch((e: unknown) => {
          shoreLog.warn(`shore: keepalive reprime failed for ${character}: ${String(e)}`);
        });
    },
  };
}

function dispatchRuntime(a: CommandAssembly): DispatchRuntime {
  const { runtime } = a;
  return {
    globalConfig: () => runtime.registry.globalConfig(),

    reloadGlobalConfig: () => {
      try {
        return loadConfig(runtime.configPath, { ...(a.env === undefined ? {} : { env: a.env }), deferEnvironment: true });
      } catch (e) {
        shoreLog.warn(`shore: could not re-read ${runtime.configPath}: ${String(e)}`);
        return undefined;
      }
    },

    setEffectiveConfig: (character, config) => {
      runtime.registry.setRuntimeEffectiveConfig(character, config);
    },

    reloadRuntimeConfig: () => {
      a.autonomy.reloadConfig((name) => runtime.registry.effectiveConfig(name));
    },

    homeThread: (character) => runtime.registry.homeThread(character),

    cachedCharacters: () => runtime.cache.cachedCharacters(),

    warmThread: (character) => runtime.cacheRefresh.targetThread(character) ?? runtime.keepalive.warmThread(character),

    threadsChanged: (character, thread) => {
      a.emitEvent?.({ type: "threads_changed", character, thread });
    },

    refreshCachedRequest: (character, reason = "model_change", thread) => {
      runtime.cacheRefresh.refresh(character, reason, thread);
    },

    applyReloadedConfig: async (config) => await applyReloadedConfig(a, config),
  };
}

export async function applyReloadedConfig(
  a: CommandAssembly,
  config: LoadedConfig,
): Promise<ReloadSummary> {
  const summary = await a.runtime.registry.reloadRuntimeState(config);
  config.adoptEnvironment?.();
  applySubscriptionProviders(a.runtime.registry);
  await a.runtime.refreshHistoryIndexes();
  await sharePictureFolders(config, a.runtime.registry.availableCharacters());
  await reconnectMcpIfChanged(a, config);
  a.autonomy.reloadConfig((name) => a.runtime.registry.effectiveConfig(name));
  await pushHistorySnapshots(a);
  return {
    characterDiscoveryChanged: summary.characterDiscoveryChanged,
    droppedEngines: summary.droppedEngines,
  };
}

async function reconnectMcpIfChanged(a: CommandAssembly, config: LoadedConfig): Promise<void> {
  const servers = mcpConfigView(config, a.env ?? process.env);
  if (a.runtime.mcp.current.matchesConfig(servers)) return;

  const next = await McpRegistry.fromConfig(
    servers,
    pluginsDir(config.dirs.data),
    a.runtime.connectMcp,
    undefined,
    {
      onToolsChanged: async (registry) => {
        if (a.runtime.mcp.current !== registry) return;
        await a.runtime.refreshMcpCaches(registry);
      },
    },
  );

  if (Object.keys(servers).length > 0 && next.connectedServers() === 0) {
    shoreLog.error(
      "shore: [mcp] reload connected none of the configured servers; " +
        "keeping the running ones",
    );
    await next.shutdown();
    return;
  }

  await a.runtime.mcp.replace(next).shutdown();
  await repointCachedRequests(a, config, "mcp_reload");
  shoreLog.info("shore: [mcp] changed; reconnected servers and swapped the tool surface");
}

async function repointCachedRequests(
  a: CommandAssembly,
  config: LoadedConfig,
  reason: InvalidationReason,
): Promise<void> {
  const { runtime } = a;
  for (const character of runtime.cache.cachedCharacters()) {
    runtime.cache.invalidate(character, reason);
    try {
      await runtime.cache.reprimeFromDisk(
        character,
        config.dirs.data,
        runtime.registry.effectiveConfig(character),
        { mcpRegistry: runtime.mcp.current, ...(a.env === undefined ? {} : { env: a.env }) },
      );
    } catch (e) {
      shoreLog.warn(`shore: keepalive reprime failed for ${character}: ${String(e)}`);
    }
  }
}

export interface ConfigReloadAssembly extends CommandAssembly {
  emitEvent: (message: ServerMessage) => void;
}

function configWarning(
  path: string,
  character: string | undefined,
  cause: unknown,
): ServerMessage {
  return {
    type: "config_warning",
    path,
    ...(character === undefined ? {} : { character }),
    message: cause instanceof Error ? cause.message : String(cause),
  };
}

export function configReloader(
  a: ConfigReloadAssembly,
): (changedPaths: readonly string[]) => Promise<void> {
  return async (changedPaths) => {
    const where = `${a.runtime.configPath} (changed: ${changedPaths.join(", ")})`;

    let config: LoadedConfig;
    try {
      config = loadConfig(a.runtime.configPath, { ...(a.env === undefined ? {} : { env: a.env }), deferEnvironment: true });
    } catch (e) {
      shoreLog.warn(
        `shore: config hot reload failed, keeping the running config — ${where}: ${String(e)}`,
      );
      a.emitEvent(configWarning(a.runtime.configPath, undefined, e));
      return;
    }

    for (const name of discoverCharacters(config.dirs.config)) {
      try {
        loadCharacterConfig(config, name);
      } catch (e) {
        shoreLog.warn(
          `shore: config hot reload failed on ${name}'s overlay, keeping the running config — ` +
            `${where}: ${String(e)}`,
        );
        a.emitEvent(
          configWarning(rustJoin(characterConfigDir(config.dirs.config, name), "config.toml"), name, e),
        );
        return;
      }
    }

    const restart = restartRequiredChanges(a.runtime.registry.globalConfig(), config);
    if (restart.length > 0) {
      shoreLog.warn(
        `shore: config hot reload saw startup-owned changes (${restart.join(", ")}); ` +
          `restart the daemon to apply them`,
      );
    }

    await applyReloadedConfig(a, config);
    shoreLog.info(`shore: config hot reload applied — ${where}`);
  };
}

async function pushHistorySnapshots(a: CommandAssembly): Promise<void> {
  for (const [sessionId, character] of a.router.sessions()) {
    if (character === null) continue;
    try {
      const snapshot = await a.handshake.history(character, a.router.threadFor(sessionId) ?? undefined);
      await a.router.sendToSession(sessionId, historyMessage(snapshot, undefined));
    } catch (e) {
      shoreLog.warn(`shore: could not push history to session ${sessionId}: ${String(e)}`);
    }
  }
}

async function releaseCharacter(a: CommandAssembly, character: string): Promise<void> {
  const { runtime } = a;
  runtime.keepalive.disarm(character);
  a.autonomy.forget(character);
  await runtime.autonomy.unregister(character);
  runtime.cache.invalidate(character, "character_deleted");
  runtime.callStore?.forgetCharacter(character);
  for (const [sessionId, selected] of a.router.sessions()) {
    if (selected === character) a.router.setSelectedCharacter(sessionId, null);
  }
}

function commandDeps(a: CommandAssembly): CommandDeps {
  const { runtime } = a;
  const ledgerPath = rustJoin(runtime.config.dirs.data, "shore.db");
  return {
    threads: runtime.registry,
    ...(a.reads === undefined ? {} : { reads: a.reads }),
    presenceChanged: async () => { await runtime.triggers.statusChanged(); },
    feed: {
      threads: (character) => runtime.registry.listThreads(character),
      messages: async (character, thread) => (await runtime.registry.getOrCreate(character, thread)).messages(),
      firstUnread: (character, thread, messages) => firstUnreadReply(runtime.config.dirs.data, character, thread, messages),
    },
    halt: runtime.halt,
    autonomy: runtime.autonomy,
    triggers: runtime.triggers,
    diagnostics: a.diagnostics,
    callStore: runtime.callStore,
    ledgerPath,
    onCharacterCreated: async (character) => {
      await applyReloadedConfig(a, runtime.registry.globalConfig());
      a.autonomy.ensureState(character, runtime.registry.effectiveConfig(character));
      await a.autonomy.settled(character);
    },
    archive: {
      dirs: runtime.config.dirs,
      spool: a.transfers ?? new ArchiveSpool(rustJoin(runtime.config.dirs.cache, "archive-transfers")),
      characters: () => runtime.registry.availableCharacters(),
      hasCharacter: (character) => runtime.registry.hasCharacter(character),
      withSnapshot: async (run) => await runtime.snapshotGate.withSnapshot(run),
      refreshDiscovery: async () => {
        await applyReloadedConfig(a, runtime.registry.globalConfig());
      },
      releaseCharacter: async (character) => await releaseCharacter(a, character),
      workspace: (character) => characterWorkspace(runtime.registry.globalConfig(), character, { fresh: true }),
    },
    compaction: {
      run: {
        ...(a.env === undefined ? {} : { env: a.env }),
        tools: runtimeToolDeps(a),
      },
      label: compactionGenerate({
        providers: a.providers,
        config: runtime.config,
        ...(a.env === undefined ? {} : { env: a.env }),
      }, { foreground: true }),
      repoint: async (character, config) => {
        runtime.cache.invalidate(character, "compaction");
        await runtime.cache.reprimeFromDisk(character, config.dirs.data, config, {
          mcpRegistry: runtime.mcp.current,
          ...(a.env === undefined ? {} : { env: a.env }),
        });
      },
    },
    keepalive: {
      keepalive: runtime.keepalive,
      lastRequest: runtime.cache,
      rebuild: { mcpRegistry: runtime.mcp.current, ...(a.env === undefined ? {} : { env: a.env }) },
    },
    activate: {
      register: async (character, config) => {
        const created = a.autonomy.ensureState(character, config);
        await a.autonomy.settled(character);
        return created;
      },
    },
    runTool: {
      tools: (charName, turn) => chatToolDeps(a, charName, turn),
      mcpTools: () => runtime.mcp.current.allTools(),
    },
    mcpStatus: () => runtime.mcp.current.serverStatus(),
    ...(a.running === undefined ? {} : { running: a.running }),
    ...(a.emitEvent === undefined ? {} : { threadsChanged: (character: string, thread: string) => a.emitEvent?.({ type: "threads_changed", character, thread }) }),
    historyIndex: {
      progressFor: (character) => runtime.historyIndex.progress(character),
      noteMutation: (character) => {
        runtime.historyIndex.noteMutation(character);
      },
    },
  };
}

