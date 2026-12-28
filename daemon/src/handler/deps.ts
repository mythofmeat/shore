import { join } from "node:path";
import { HISTORY_DB_FILE } from "../engine/history_store.ts";
import { onSegmentArchive } from "../memory/compaction/archive.ts";
import { SegmentLabels } from "../memory/compaction/label.ts";
import { ThreadTitles, UnnamedThread } from "./thread_title.ts";
import { selfActions } from "./self_actions.ts";
import { shoreLog } from "../log.ts";

import { compactionGenerate, handoverGenerate } from "../autonomy/in_process.ts";
import type { InvalidationReason, LastRequestCache } from "../cache/last_request.ts";
import type { TurnAutonomyBridge } from "../autonomy/registration.ts";
import { CharacterError, type CharacterRegistry } from "../characters.ts";
import { ArchiveSpool } from "../commands/archive_spool.ts";
import type { CommandDeps } from "../commands/dispatch.ts";
import type { ThreadNamer, ThreadReads } from "../commands/threads.ts";
import { invalidRequest, notFound, providerError } from "../commands/errors.ts";
import type { Message } from "../engine/types.ts";
import { describeError } from "../llm/errors.ts";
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
import type { Command } from "../protocol/client.ts";
import type { OperationDescriptor, RunningStatusReport } from "../protocol/operations.ts";
import type { ServerMessage } from "../protocol/server.ts";
import { commandCatalogue } from "../commands/registry.ts";
import { changesState, operationPolicy } from "../operations/policy.ts";
import {
  applySubscriptionProviders,
  sharedToolDeps,
  type ShoreRuntime,
} from "../runtime.ts";
import { historyMessage, type HandshakeProvider } from "../swp/handshake.ts";
import type { SessionRouter } from "../swp/session.ts";
import { deferEditTo } from "../tools/dispatch.ts";
import { makeDispatchCommand, type CommandPathDeps } from "./commands.ts";
import type { DispatchRuntime, ReloadSummary } from "./command_dispatch.ts";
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
import type { AttachmentUploads } from "./attachment_uploads.ts";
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
  uploads: AttachmentUploads;
}

export function buildGenerationDeps(a: GenerationAssembly): GenerationDeps {
  const { runtime } = a;
  const dataDir = runtime.config.dirs.data;
  const ledgerPath = rustJoin(dataDir, "shore.db");
  const usage = (character: string) =>
    usageConfigView(runtime.registry.effectiveConfig(character).app);
  const titles = nameNewThreads(a);

  return {
    registry: generationRegistry(runtime.registry),
    dataDir,
    providers: a.providers,
    autonomy: turnAutonomy(a.autonomy, runtime.cache),
    warmedAt: (character, thread) => runtime.keepalive.warmedAt(character, thread),
    notifier: runtime.notifier,
    diagnostics: a.diagnostics,
    emitEvent: a.emitEvent,
    uploads: a.uploads,
    mcpRegistry: runtime.mcp,
    threadTitles: titles,
    newlyCrossedUsageBudgetWarnings: usageBudgetWarnings(ledgerPath, usage, a.now),
    newlyCrossedPlanLimitWarnings: planLimitWarnings(ledgerPath, usage, a.now),
    ledgerPath,
    tools: (charName, turn) => chatToolDeps(a, charName, turn, (character, thread, messages) => { titles.name(character, thread, messages); }),
    ...(a.env === undefined ? {} : { env: a.env }),
  };
}

export function generationRegistry(registry: CharacterRegistry): GenerationRegistry {
  return {
    getOrCreate: async (name, thread) =>
      generationEngine(await registry.getOrCreate(name, thread)),
    effectiveConfig: (name) => registry.effectiveConfig(name),
    listThreads: (name) => registry.listThreads(name),
    noticeThread: async (name, thread) => { await registry.noticeThread(name, thread); },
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
    onUserMessage: (character) => {
      bridge.onUserMessage(character);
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
  return sharedToolDeps(runtime.mcp, {
    turn,
    historyIndex: () => runtime.historyIndex,
  });
}

export function chatToolDeps(
  a: ToolAssembly,
  charName: string,
  turn: ToolTurn,
  nameThread?: (character: string, thread: string, messages: readonly Message[]) => void,
): ToolContextDeps {
  const { runtime } = a;
  return {
    ...runtimeToolDeps(a, turn),
    deferEdit: deferEditTo(
      characterDataDir(runtime.config.dirs.data, charName),
      (dir, path) => queueDeferredEdit(dir, path, turn.thread),
    ),
    self: (character, from) => selfActions({ registry: runtime.registry, dataDir: runtime.config.dirs.data, emitEvent: a.emitEvent, nameThread }, character, from),
  };
}

function warmThread(runtime: ShoreRuntime, character: string): string | undefined {
  return runtime.cacheRefresh.targetThread(character) ?? runtime.keepalive.warmThread(character);
}

async function repointAfterCompaction(a: Pick<GenerationAssembly, "runtime" | "env">, character: string, config: LoadedConfig, thread: string): Promise<void> {
  const { runtime } = a;
  if (thread !== (warmThread(runtime, character) ?? runtime.registry.latestThread(character))) return;
  runtime.cache.invalidate(character, "compaction");
  await runtime.cache.reprimeFromDisk(character, config.dirs.data, config, {
    mcpRegistry: runtime.mcp,
    thread,
    ...(a.env === undefined ? {} : { env: a.env }),
  });
}

export function labelNewSegments(a: GenerationAssembly): { stop: () => void; settled: () => Promise<void> } {
  const { runtime } = a;
  const labels = new SegmentLabels(() => ({
    config: runtime.registry.globalConfig(),
    generate: compactionGenerate({
      providers: a.providers,
      config: (character) => runtime.registry.effectiveConfig(character),
      ...(a.env === undefined ? {} : { env: a.env }),
    }),
    ...(a.env === undefined ? {} : { env: a.env }),
  }));
  return { stop: onSegmentArchive(join(runtime.config.dirs.data, HISTORY_DB_FILE), labels.hook), settled: () => labels.settled() };
}

export function nameNewThreads(a: Pick<GenerationAssembly, "runtime" | "providers" | "env"> & { emitEvent?: ((message: ServerMessage) => void) | undefined }): ThreadTitles {
  const { runtime } = a;
  return new ThreadTitles(() => ({
    config: (character) => runtime.registry.effectiveConfig(character),
    generate: compactionGenerate({
      providers: a.providers,
      config: (character) => runtime.registry.effectiveConfig(character),
      env: a.env,
    }),
    label: async (character, thread, label) => {
      if (await runtime.registry.setAutoLabel(character, thread, label) !== undefined) a.emitEvent?.({ type: "threads_changed", character, thread });
    },
    env: a.env,
  }));
}

export function renameThreads(runtime: ShoreRuntime, titles: Pick<ThreadTitles, "rename">): ThreadNamer {
  return {
    rename: async (character, thread, signal) => {
      if (!runtime.registry.listThreads(character).some((record) => record.id === thread)) throw notFound(`Thread not found: ${thread}`);
      const engine = await runtime.registry.getOrCreate(character, thread);
      let title: string;
      try {
        title = await titles.rename(character, thread, engine.messages());
      } catch (error) {
        throw error instanceof UnnamedThread ? invalidRequest(error.message) : providerError(`The model couldn't name the thread: ${describeError(error)}`);
      }
      return await runtime.registry.setModelLabel(character, thread, title, signal);
    },
  };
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
  return makeRunGeneration(buildGenerationDeps(a));
}

const EXCLUSIVE_COMMANDS = new Set([
  "export_character",
  "export_backup",
  "import_character",
  "import_archive",
  "delete_character",
  "fork_thread",
]);

function failedBecause(why: string): string {
  return `Response failed: ${why}`;
}

export function buildMessageHandlerDeps(a: HandlerAssembly): MessageHandlerDeps {
  async function runGenerationInForeground(params: GenerationParams): Promise<void> {
    await a.runtime.snapshotGate.withActivity(async () => {
      const endForeground = a.runtime.historyIndex.beginForeground();
      try {
        await runGeneration(params);
      } finally {
        endForeground();
      }
    });
  }

  const noteFailure = (what: "reply" | "wake", character: string, thread: string, why: string): void => {
    a.diagnostics.errors.push({ timestamp: new Date().toISOString(), error_type: what, message: why, context: `${character}/${thread}` });
  };

  const runGeneration = buildRunGeneration(a);
  const dispatchCommand = makeDispatchCommand(buildCommandPathDeps(a));
  return {
    router: a.router,
    registry: handlerRegistry(a.runtime.registry),
    commandChangesState,
    commandOnlyReads,
    halted: () => a.runtime.halt.halted,
    failures: {
      reply: (character, thread, why) => {
        noteFailure("reply", character, thread, why);
        a.reads?.replyFailed(character, thread);
        a.runtime.notifier.notifyUnread(["message_complete", "error"], { character, thread, body: failedBecause(why) });
      },
      wake: (character, thread, why) => {
        noteFailure("wake", character, thread, why);
        a.runtime.notifier.notifyOf("error", { character, thread, body: failedBecause(why) });
      },
    },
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
    ...(a.runningChanged === undefined ? {} : { generationsChanged: a.runningChanged }),
    ...(a.log === undefined ? {} : { log: a.log }),
  };
}

export function handlerRegistry(
  registry: Pick<CharacterRegistry, "resolveCharacter"> & Partial<Pick<CharacterRegistry, "latestThread" | "listThreads">>,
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
      if (registry.listThreads === undefined || registry.latestThread === undefined) return selected;
      if (selected !== null && registry.listThreads(character).some((thread) => thread.id === selected)) return selected;
      return registry.latestThread(character);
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
  runningChanged?: () => void;
  compacting?: (character: string, thread: string) => () => void;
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
    adoptGlobalConfig: (fresh) => {
      runtime.registry.setGlobalConfig(fresh);
    },
    notifyPromptSnapshotRefreshed: (character) => {
      runtime.cache.invalidate(character, "prompt_reload");
      void runtime.cache
        .reprimeFromDisk(character, runtime.config.dirs.data, runtime.registry.effectiveConfig(character), {
          mcpRegistry: runtime.mcp,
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

    latestThread: (character) => runtime.registry.latestThread(character),

    cachedCharacters: () => runtime.cache.cachedCharacters(),

    warmThread: (character) => warmThread(runtime, character),

    threadsChanged: (character, thread) => {
      a.emitEvent?.({ type: "threads_changed", character, thread });
    },

    refreshCachedRequest: (character, reason = "model_change", thread) => {
      runtime.cacheRefresh.refresh(character, reason, thread ?? warmThread(runtime, character));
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
  await sharePictureFolders(config, a.runtime.registry.configuredCharacters());
  await reconnectMcpIfChanged(a, config);
  await pushHistorySnapshots(a);
  return {
    characterDiscoveryChanged: summary.characterDiscoveryChanged,
    droppedEngines: summary.droppedEngines,
  };
}

async function reconnectMcpIfChanged(a: CommandAssembly, config: LoadedConfig): Promise<void> {
  if (!await a.runtime.reconnectMcp()) return;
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
        { mcpRegistry: runtime.mcp, ...(a.env === undefined ? {} : { env: a.env }) },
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
  runtime.registry.release(character);
}

function commandDeps(a: CommandAssembly): CommandDeps {
  const { runtime } = a;
  const ledgerPath = rustJoin(runtime.config.dirs.data, "shore.db");
  return {
    titles: renameThreads(runtime, nameNewThreads(a)),
    threads: runtime.registry,
    ...(a.reads === undefined ? {} : { reads: a.reads }),
    halt: runtime.halt,
    autonomy: runtime.autonomy,
    diagnostics: a.diagnostics,
    callStore: runtime.callStore,
    ledgerPath,
    onCharacterCreated: async (character) => {
      await applyReloadedConfig(a, runtime.registry.globalConfig());
      a.autonomy.ensureState(character, runtime.registry.globalConfig());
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
      handover: {
        ...(a.env === undefined ? {} : { env: a.env }),
        mcpRegistry: runtime.mcp,
        tools: (charName, turn) => chatToolDeps(a, charName, turn),
        generate: handoverGenerate({
          providers: a.providers,
          config: (character) => runtime.registry.effectiveConfig(character),
          ...(a.env === undefined ? {} : { env: a.env }),
        }),
      },
      label: compactionGenerate({
        providers: a.providers,
        config: (character) => runtime.registry.effectiveConfig(character),
        ...(a.env === undefined ? {} : { env: a.env }),
      }, { foreground: true }),
      repoint: async (character, config, thread) => { await repointAfterCompaction(a, character, config, thread); },
      ...(a.compacting === undefined ? {} : { underWay: a.compacting }),
    },
    keepalive: {
      keepalive: runtime.keepalive,
      lastRequest: runtime.cache,
      rebuild: { mcpRegistry: runtime.mcp, ...(a.env === undefined ? {} : { env: a.env }) },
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
      mcpTools: (servers) => runtime.mcp.tools(servers),
    },
    mcpStatus: (servers) => runtime.mcp.serverStatus(servers),
    ...(a.running === undefined ? {} : { running: a.running }),
    ...(a.emitEvent === undefined ? {} : {
      threadsChanged: (character: string, thread: string) => a.emitEvent?.({ type: "threads_changed", character, thread }),
      characterChanged: (character: string, what: "projects" | "reminders") => a.emitEvent?.({ type: what === "projects" ? "projects_changed" : "reminders_changed", character }),
    }),
    historyIndex: {
      progressFor: (character) => runtime.historyIndex.progress(character),
      noteMutation: (character) => {
        runtime.historyIndex.noteMutation(character);
      },
    },
  };
}

