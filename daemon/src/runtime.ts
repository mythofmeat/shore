import { closeStorageConnections } from "./storage/store.ts";
import { initializeDatabase } from "./storage/database.ts";
import { useImageCacheFor } from "./storage/image_blobs.ts";
import { evictCachedImages, setImageCacheLimit } from "./storage/image_cache.ts";
import { repointArchivedImages } from "./storage/archived_images.ts";
import { markOldClaudeAgentCallsAsSubscription } from "./storage/claude_agent_calls_migration.ts";
import { refileRecordedHeartbeatEvents, renameRecordedHeartbeatCalls } from "./storage/wake_names_migration.ts";
import { useWorkspacesFor } from "./storage/image_locations.ts";
import { moveImagesOutOfDatabase } from "./storage/image_db_migration.ts";
import { moveImagesToCache } from "./storage/image_migration.ts";
import { closeProviderCaches } from "./storage/provider_cache.ts";
import { startDiagnosticRetention } from "./storage/retention.ts";
import { shoreLog } from "./log.ts";

import { mkdirSync, rmSync } from "node:fs";

import { InProcessAutonomyExecutor } from "./autonomy/in_process.ts";
import { localWallClock } from "./autonomy/activity.ts";
import { KeepaliveService, startKeepaliveTimer } from "./cache/keepalive.ts";
import { LastRequestCache } from "./cache/last_request.ts";
import { CachedRequestRefresher } from "./cache/refresh.ts";
import { AutonomyService, startAutonomyTimer } from "./autonomy/service.ts";
import { startTriggerTimer, TriggerService } from "./autonomy/trigger_service.ts";
import { CallStore, capturesPath } from "./call_store.ts";
import { CharacterRegistry } from "./characters.ts";
import {
  characterCacheDir,
  characterWorkspaceDir,
  pluginsDir,
  rustJoin,
  threadDataDir,
  MAIN_THREAD,
  characterDataDir,
} from "./config/dirs.ts";
import { HISTORY_DB_FILE } from "./engine/history_store.ts";
import { mcpBearerToken, type McpServerConfig } from "./config/app.ts";
import type { LoadedConfig } from "./config/loader.ts";
import type { HistoryListener } from "./engine/conversation.ts";
import type { Message } from "./engine/types.ts";
import type { ServerMessage } from "./protocol/ServerMessage.ts";
import type { SubagentTurn } from "./handler/generation.ts";
import { startSealedThread } from "./handler/sealed_thread.ts";
import { startCharacterThread } from "./handler/start_thread.ts";
import { editCharacterThread } from "./handler/edit_thread.ts";
import type { ToolContextDeps } from "./handler/tool_context.ts";
import { Diagnostics } from "./diagnostics.ts";
import { closeWorkspaceHelpers } from "./tools/character_workspace.ts";
import type { ToolContext } from "./tools/dispatch.ts";
import { subagentRunner } from "./tools/subagent_loop.ts";
import { backfillLedgerCosts } from "./ledger/usage.ts";
import { setNanoGptSubscription, setSubscriptionProviders } from "./ledger/store.ts";
import { claudeLoginSettingsOf, DEFAULT_SUBSCRIPTION_PROVIDERS } from "./config/providers.ts";
import { ledgerFor, setNanoGptSubscriptionCacheDir } from "./ledger/record.ts";
import { closeLedgers, setCallObserver } from "./ledger/record.ts";
import { modelUsageSummary } from "./ledger/query.ts";
import { configureClaudePlanLimits, type ClaudePlanLimitsOptions } from "./ledger/plan_limits.ts";
import { closeSignIns } from "./llm/sign_in.ts";
import { configureSecretStore } from "./llm/secret_store.ts";
import { configureCredentialStanding } from "./llm/credential_standing.ts";
import { captureProviders } from "./llm/capture.ts";
import { withResolvedCredential, withWorkspaceDir } from "./llm/generate.ts";
import type { SidecarProvider, SidecarRequest } from "./llm/types.ts";
import { installWireCapture } from "./llm/wire_capture.ts";
import { prefixFingerprint } from "./cache/keepalive.ts";
import { McpClient, type McpServerSpec } from "./mcp/client.ts";
import { NotificationService, realSink, type NotificationPicture } from "./notifications.ts";
import { pushToUser } from "./autonomy/push.ts";
import {
  McpRegistry,
  type McpRegistryOptions,
  type McpServerConfigView,
} from "./tools/mcp_registry.ts";
import { McpHolder } from "./tools/mcp_holder.ts";
import { historyIndexPath } from "./memory/history_index.ts";
import { HistoryIndexService } from "./memory/history_index_service.ts";
import { SnapshotGate } from "./snapshot_gate.ts";
import { cachePath, readCacheSync } from "./llm/discovery.ts";
import {
  nanoGptSubscriptionPath,
  readNanoGptSubscriptionSync,
} from "./llm/nanogpt_subscription.ts";
import { NANOGPT_PROVIDER } from "./llm/providers/nanogpt_config.ts";
import { noteFirstTexts } from "./texts/seen.ts";
import { Halt, haltableProviders } from "./halt.ts";
import { Texts, useCharacterTexts } from "./texts/texts.ts";

const COST_BACKFILL_MS = 6 * 3_600_000;

export interface RuntimeOptions {
  providers: Partial<Record<SidecarRequest["sdk"], SidecarProvider>>;
  configPath?: string | undefined;
  config: LoadedConfig;
  env?: NodeJS.ProcessEnv | undefined;
  onHistory?: HistoryListener | undefined;
  emit?: ((character: string, revision: number, msg: Message, thread: string) => void) | undefined;
  emitEvent?: ((message: ServerMessage) => void) | undefined;
  connectMcp?: ((spec: McpServerSpec) => Promise<McpClient>) | undefined;
  mcpRegistryOptions?: Omit<McpRegistryOptions, "onToolsChanged"> | undefined;
  diagnostics?: Diagnostics | undefined;
}

export interface ShoreRuntime {
  readonly config: LoadedConfig;
  readonly configPath: string;
  readonly registry: CharacterRegistry;
  readonly cache: LastRequestCache;
  readonly cacheRefresh: CachedRequestRefresher;
  readonly mcp: McpHolder;
  readonly connectMcp: (spec: McpServerSpec) => Promise<McpClient>;
  readonly callStore: CallStore | undefined;
  readonly providers: Partial<Record<SidecarRequest["sdk"], SidecarProvider>>;
  readonly notifier: NotificationService;
  readonly keepalive: KeepaliveService;
  readonly autonomy: AutonomyService;
  readonly triggers: TriggerService;
  readonly historyIndex: HistoryIndexService;
  readonly snapshotGate: SnapshotGate;
  readonly halt: Halt;
  refreshHistoryIndexes(): Promise<void>;
  refreshMcpCaches(registry: McpRegistry): Promise<void>;
  shutdown(): Promise<void>;
}

export async function createRuntime(options: RuntimeOptions): Promise<ShoreRuntime> {
  const config = options.config;

  createRuntimeDirs(config);
  closeProviderCaches(config.dirs.cache);
  initializeDatabase(config.dirs.data);
  setImageCacheLimit(config.app.daemon.image_cache_bytes);
  useImageCacheFor(config.dirs.data, config.dirs.cache);
  useWorkspacesFor(config.dirs.data, (character) => characterWorkspaceDir(config.dirs.config, character, config.dirs.workspace));
  moveImagesToCache(config.dirs.data, config.dirs.cache);
  moveImagesOutOfDatabase(config.dirs.data, config.dirs.cache);
  repointArchivedImages(config.dirs.data);
  evictCachedImages(config.dirs.cache);

  const notifier = new NotificationService(config.app.notifications);
  const snapshotGate = new SnapshotGate();
  const callStore = openCallStore(config);
  const halt = Halt.load(config.dirs.data);

  const providers = haltableProviders(captureProviders(options.providers, callStore), halt);
  const uninstallWireCapture = installCallStoreWireCapture(callStore);

  let historyIndex: HistoryIndexService | undefined;
  const registry = await CharacterRegistry.create(
    config.dirs.config,
    config.dirs.data,
    config,
    (history) => {
      const character = history.selected_character;
      if (character !== undefined) {
        historyIndex?.noteMutation(character);
      }
      options.onHistory?.(history);
    },
  );

  applySubscriptionProviders(registry);
  markOldClaudeAgentCallsAsSubscription(config.dirs.data);
  renameRecordedHeartbeatCalls(config.dirs.data);
  refileRecordedHeartbeatEvents(config.dirs.data);
  for (const character of registry.availableCharacters()) removeWorkspaceIndex(config.dirs.cache, character);
  configureClaudePlanLimits({
    cacheDir: config.dirs.cache,
    settings: () => claudeLoginSettingsOf(registry.globalConfig().providers),
    ...claudePlanFetcher(options.providers.claude_agent),
  });
  configureSecretStore(config.dirs.data);
  configureCredentialStanding(config.dirs.cache);

  useCharacterTexts((character) => Texts.of(registry.effectiveConfig(character)));
  noteFirstTexts(config.dirs.data);
  historyIndex = new HistoryIndexService();
  const refreshHistoryIndexes = async () => {
    const available = new Set(registry.availableCharacters());
    for (const character of historyIndex?.registeredCharacters() ?? []) {
      if (!available.has(character)) historyIndex?.unregister(character);
    }
    for (const character of available) {
      const effective = registry.effectiveConfig(character);
      historyIndex?.register({
        character,
        conversationDir: threadDataDir(
          effective.dirs.data,
          character,
          MAIN_THREAD,
        ),
        dbPath: rustJoin(effective.dirs.data, HISTORY_DB_FILE),
        indexPath: historyIndexPath(effective.dirs.cache, character),
      });
    }
  };
  await refreshHistoryIndexes();
  await historyIndex.start();

  const keepalive = new KeepaliveService(
    (req) => {
      const provider = providers[req.sdk];
      if (!provider) throw new Error(`unsupported sdk: ${req.sdk}`);
      return provider.generate(
        withResolvedCredential(withWorkspaceDir(req, config), config, options.env ?? process.env),
      );
    },
    () => Date.now(),
    {
      ledgerPath: rustJoin(config.dirs.data, "shore.db"),
      runActivity: async (run) => await snapshotGate.withActivity(run),
      paused: () => halt.halted,
    },
  );
  halt.onChange((state) => { if (state.halted) keepalive.disarmAll(); });
  const cache = new LastRequestCache(keepalive);

  const connectMcp = options.connectMcp ?? McpClient.connect;
  const refreshMcpCaches = async (mcpRegistry: McpRegistry): Promise<void> => {
    await refreshMcpPromptCaches(cache, registry, config.dirs.data, mcpRegistry, options.env);
  };
  const mcp = new McpHolder(
    await connectMcpRegistry(
      config,
      connectMcp,
      refreshMcpCaches,
      options.mcpRegistryOptions,
      options.env,
    ),
  );

  const cacheRefresh = new CachedRequestRefresher({
    disarm: (character) => { keepalive.disarm(character); },
    invalidate: (character, reason) => { cache.invalidate(character, reason); },
    changesTo: (character) => cache.changesTo(character),
    rebuild: async (character, thread) => await snapshotGate.withActivity(async () => await cache.reprimeFromDisk(
      character,
      config.dirs.data,
      registry.effectiveConfig(character),
      {
        mcpRegistry: { toolDefsFiltered: (patterns) => mcp.current.toolDefsFiltered(patterns) },
        ...(thread === undefined ? {} : { thread }),
        ...(options.env === undefined ? {} : { env: options.env }),
      },
    )),
  });

  const autonomy: AutonomyService = new AutonomyService(
    new InProcessAutonomyExecutor({
      registry,
      cache,
      providers,
      tools: {
        ...sharedToolDeps(config, mcp, {
          activityStats: (character, localAt, days) => autonomy.activityStats(character, localAt, days),
          wakesMayRun: (character) => autonomy.wakesMayRun(character),
          requestWake: (character, firing, overwrite) => autonomy.requestWake(character, firing, overwrite),
          callOffWake: (character, thread, from) => autonomy.callOffWake(character, thread, from),
        }, {
          providers,
          registry,
          callStore,
          env: options.env,
        }, { view: (character) => triggers.view(character) }),
        startThread: (character, request) => startCharacterThread(
          { registry, dataDir: config.dirs.data, emitEvent: options.emitEvent },
          character,
          request,
        ),
        editThread: (character, request) => editCharacterThread(
          { registry, emitEvent: options.emitEvent },
          character,
          request,
        ),
      },
      rebuild: {
        env: options.env,
        mcpRegistry: {
          toolDefsFiltered: (patterns) => mcp.current.toolDefsFiltered(patterns),
        },
      },
      callStore,
      ...(options.emit === undefined ? {} : { emit: options.emit }),
      ...(options.emitEvent === undefined ? {} : { emitEvent: options.emitEvent }),
      ...(options.env === undefined ? {} : { env: options.env }),
      notifyAutonomousMessage: autonomousMessageNotifier(notifier),
      notifyCompactionComplete: compactionCompleteNotifier(notifier),
      beginForeground: () => historyIndex.beginForeground(),
      runActivity: async (run) => await snapshotGate.withActivity(run),
    }),
  );
  autonomy.attachKeepalive(keepalive);
  autonomy.pauseWhile(() => halt.halted);
  const triggers = new TriggerService({ autonomy, config: (character) => registry.effectiveConfig(character), halt });

  return {
    config,
    configPath: options.configPath ?? rustJoin(config.dirs.config, "config.toml"),
    registry,
    cache,
    cacheRefresh,
    mcp,
    connectMcp,
    callStore,
    providers,
    notifier,
    keepalive,
    autonomy,
    triggers,
    historyIndex,
    snapshotGate,
    halt,
    refreshHistoryIndexes,
    refreshMcpCaches,
    async shutdown() {
      triggers.stop();
      await cacheRefresh.stop();
      closeSignIns();
      await historyIndex.shutdown();
      await mcp.current.shutdown();
      await registry.close();
      closeWorkspaceHelpers();
      closeStorageConnections();
      uninstallWireCapture();
      callStore?.close();
      closeLedgers();
      setNanoGptSubscriptionCacheDir(undefined);
      useCharacterTexts(() => new Texts());
    },
  };
}

export interface RuntimeClockIntervals {
  keepaliveMs?: number | undefined;
  diagnosticRetentionMs?: number | undefined;
  costBackfillMs?: number | undefined;
}

export function startRuntimeClocks(
  runtime: ShoreRuntime,
  intervals: RuntimeClockIntervals = {},
): { stop: () => Promise<void> } {
  setCallObserver((ctx, model, callType, req, usage) => {
    runtime.keepalive.observe(
      ctx.character,
      model,
      callType,
      prefixFingerprint(req),
      usage,
      req,
    );
  });
  const keepaliveTimer = startKeepaliveTimer(runtime.keepalive, intervals.keepaliveMs);
  const autonomyTimer = startAutonomyTimer(runtime.autonomy);
  const triggerTimer = startTriggerTimer(runtime.triggers);
  const retention = startDiagnosticRetention(runtime.config.dirs.data, capturesPath(runtime.config.dirs.cache), runtime.snapshotGate, intervals.diagnosticRetentionMs);
  const costBackfill = startCostBackfill(
    rustJoin(runtime.config.dirs.data, "shore.db"),
    runtime.snapshotGate,
    intervals.costBackfillMs,
  );

  return {
    stop: async () => {
      keepaliveTimer.stop();
      autonomyTimer.stop();
      triggerTimer.stop();
      setCallObserver(undefined);
      await Promise.all([costBackfill.stop(), retention.stop()]);
    },
  };
}

export function autonomousMessageNotifier(
  notifier: Pick<NotificationService, "notify">,
): (title: string, body: string, picture?: NotificationPicture) => void {
  return (title, body, picture) => notifier.notify("autonomous_message", title, body, picture);
}

export function compactionCompleteNotifier(
  notifier: Pick<NotificationService, "notify">,
): (title: string, body: string) => void {
  return (title, body) => notifier.notify("compaction_complete", title, body);
}

function createRuntimeDirs(config: LoadedConfig): void {
  for (const dir of [
    config.dirs.data,
    pluginsDir(config.dirs.data),
    config.dirs.cache,
    config.dirs.runtime,
  ]) {
    mkdirSync(dir, { recursive: true });
  }
}

function removeWorkspaceIndex(cacheDir: string, character: string): void {
  for (const suffix of ["", "-wal", "-shm"]) {
    rmSync(rustJoin(characterCacheDir(cacheDir, character), `workspace_index.db${suffix}`), { force: true });
  }
}

function openCallStore(config: LoadedConfig): CallStore {
  const path = capturesPath(config.dirs.cache);
  const store = CallStore.open(path);
  shoreLog.info(`shore: call payload store enabled at ${path}`);
  return store;
}

function installCallStoreWireCapture(store: CallStore): () => void {
  return installWireCapture((exchange) => {
    store.recordHttpCall(exchange);
  });
}

export function mcpConfigView(
  config: LoadedConfig,
  env: Record<string, string | undefined> = process.env,
): Record<string, McpServerConfigView> {
  const servers: Record<string, McpServerConfigView> = {};
  for (const [name, server] of config.app.mcp) {
    servers[name] = {
      ...(server.command === undefined ? {} : { command: server.command }),
      args: server.args,
      env: Object.fromEntries(server.env),
      ...(server.working_dir === undefined ? {} : { cwd: server.working_dir }),
      ...(server.user === undefined ? {} : { user: server.user }),
      ...(server.url === undefined ? {} : { url: server.url }),
      headers: mcpHeaders(name, server, env),
    };
  }
  return servers;
}

function mcpHeaders(
  name: string,
  server: McpServerConfig,
  env: Record<string, string | undefined>,
): Record<string, string> {
  const headers = Object.fromEntries(server.headers);
  if (server.bearer_token_env === undefined) return headers;
  const token = mcpBearerToken(server, env);
  if (token === undefined) {
    shoreLog.warn(
      `shore: mcp.${name}.bearer_token_env names $${server.bearer_token_env}, which is not set; ` +
        "connecting without credentials",
    );
    return headers;
  }
  return { ...headers, Authorization: `Bearer ${token}` };
}

async function connectMcpRegistry(
  config: LoadedConfig,
  connect: (spec: McpServerSpec) => Promise<McpClient>,
  onToolsChanged: (registry: McpRegistry, server: string) => Promise<void>,
  options: Omit<McpRegistryOptions, "onToolsChanged"> = {},
  env: NodeJS.ProcessEnv = process.env,
): Promise<McpRegistry> {
  return await McpRegistry.fromConfig(
    mcpConfigView(config, env),
    pluginsDir(config.dirs.data),
    connect,
    undefined,
    { ...options, onToolsChanged },
  );
}

async function refreshMcpPromptCaches(
  cache: Pick<LastRequestCache, "cachedCharacters" | "invalidate" | "reprimeFromDisk">,
  registry: Pick<CharacterRegistry, "effectiveConfig">,
  dataDir: string,
  mcpRegistry: Pick<McpRegistry, "toolDefsFiltered">,
  env?: NodeJS.ProcessEnv,
): Promise<void> {
  for (const character of cache.cachedCharacters()) {
    cache.invalidate(character, "mcp_recovery");
    try {
      await cache.reprimeFromDisk(character, dataDir, registry.effectiveConfig(character), {
        mcpRegistry,
        ...(env === undefined ? {} : { env }),
      });
    } catch (e) {
      shoreLog.warn(`shore: mcp recovery cache refresh failed for ${character}: ${String(e)}`);
    }
  }
}

export interface SubagentToolDeps {
  providers: Partial<Record<SidecarRequest["sdk"], SidecarProvider>>;
  registry: Pick<CharacterRegistry, "effectiveConfig" | "listThreads" | "sealThread" | "sealedThreads" | "wakesThread">;
  callStore?: CallStore | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  turn?: SubagentTurn | undefined;
}

export function sharedToolDeps(
  config: LoadedConfig,
  mcp: McpHolder,
  autonomy: Pick<AutonomyService, "activityStats" | "wakesMayRun" | "requestWake" | "callOffWake">,
  subagent: SubagentToolDeps,
  triggers?: Pick<TriggerService, "view">,
): ToolContextDeps {
  const { registry, turn } = subagent;
  return {
    ...(triggers === undefined ? {} : { triggersView: (character: string) => triggers.view(character) }),
    push: async (character, message) => {
      const notifications = registry.effectiveConfig(character).app.notifications;
      const env = subagent.env ?? process.env;
      return await pushToUser(characterDataDir(config.dirs.data, character), `Shore - ${character}`, message, {
        url: notifications.url,
        topic: notifications.push_topic,
        token: notifications.token_env === undefined ? "" : env[notifications.token_env] ?? "",
        everyMs: notifications.push_every.asMillis(),
      }, Date.now(), async (delivery, title, body) => { await realSink.ntfy(delivery, title, body); });
    },
    activityStats: (character, days) => autonomy.activityStats(character, localWallClock(Date.now()), days),
    wakeInThread: (character, from, request) => {
      if (!autonomy.wakesMayRun(character)) return { kind: "off" };
      const known = [...registry.listThreads(character), ...registry.sealedThreads(character)].some((record) => record.id === request.thread);
      if (!known) return { kind: "no_thread" };
      if (request.thread === registry.wakesThread(character)) return { kind: "wakes_thread" };
      const most = registry.effectiveConfig(character).app.triggers.max_wake_limit.asMillis();
      const limitMs = request.limitMs === undefined ? undefined : Math.min(request.limitMs, most);
      const asked = autonomy.requestWake(character, { name: "", from, reason: request.reason, at: Date.now(), thread: request.thread, limitMs, startsAt: request.startsAt }, request.overwrite);
      return asked.kind === "waiting" ? asked : { kind: "queued", limitMs, replaced: asked.replaced };
    },
    callOffWake: (character, from, thread) => autonomy.callOffWake(character, thread, from),
    sealThread: async (character, request) => {
      const { sealed, filesDir } = await startSealedThread(registry, character, request);
      return { unsealAt: sealed.unseal_at, filesDir };
    },
    ...(turn === undefined ? {} : { signal: turn.signal, conversation: turn.conversation }),
    ...(turn?.thread === undefined ? {} : { thread: turn.thread }),
    mcpRegistry: mcp.callView(),
    mcpToolDefs: (patterns) => mcp.current.toolDefsFiltered(patterns),
    runSubagent: (parent: ToolContext) => subagentRunner({
      config: registry.effectiveConfig(parent.characterName),
      ctx: parent,
      conversation: parent.conversation,
      providers: subagent.providers,
      ...(subagent.callStore === undefined ? {} : { callStore: subagent.callStore }),
      mcpRegistry: mcp.current,
      ...(subagent.env === undefined ? {} : { env: subagent.env }),
      ...(turn === undefined
        ? {}
        : {
            sendDirect: turn.send,
            ...(turn.rid === undefined ? {} : { rid: turn.rid }),
            now: turn.now,
            newMessageId: turn.newMessageId,
          }),
    }),
    modelHistoryQuery: (character, since, until) => {
      const ledger = ledgerFor(rustJoin(config.dirs.data, "shore.db"));
      if (ledger === null) throw new Error("the ledger is unavailable");
      return Promise.resolve(
        modelUsageSummary(ledger.database, {
          character,
          ...(since === undefined ? {} : { since }),
          ...(until === undefined ? {} : { until }),
        }),
      );
    },
  };
}

function claudePlanFetcher(provider: SidecarProvider | undefined): Pick<ClaudePlanLimitsOptions, "fetch" | "signIn"> {
  return provider === undefined ? {} : {
    fetch: (account) => provider.planLimits?.(account) ?? Promise.resolve({ status: "unavailable" }),
    signIn: (configDir) => provider.signIn?.(configDir) ?? Promise.reject(new Error("this daemon can't sign Claude logins in")),
  };
}

export function applySubscriptionProviders(registry: CharacterRegistry): void {
  const policy = (config: LoadedConfig): Set<string> => {
    const providers = new Set<string>(DEFAULT_SUBSCRIPTION_PROVIDERS);
    for (const [name, subscription] of config.providers.subscriptionSettings()) {
      if (subscription) providers.add(name);
      else providers.delete(name);
    }
    return providers;
  };
  setSubscriptionProviders(policy(registry.globalConfig()), registry.availableCharacters().map(
    (character) => [character, policy(registry.effectiveConfig(character))] as const,
  ));
  const config = registry.globalConfig();
  const models = readCacheSync(cachePath(config.dirs.cache, NANOGPT_PROVIDER));
  const state = readNanoGptSubscriptionSync(nanoGptSubscriptionPath(config.dirs.cache));
  setNanoGptSubscription(
    (models?.models ?? [])
      .filter((model) => model.subscription_included === true)
      .map((model) => model.model_id),
    state,
  );
  setNanoGptSubscriptionCacheDir(config.dirs.cache);
}

function startCostBackfill(ledgerPath: string, gate: SnapshotGate, intervalMs = COST_BACKFILL_MS): { stop: () => Promise<void> } {
  let running: Promise<void> | undefined;
  const sweep = async () => {
    try {
      const result = await gate.withActivity(async () => await backfillLedgerCosts(ledgerPath));
      if (result.updated > 0) {
        shoreLog.info(
          `shore: priced ${result.updated} of ${result.total} ledger rows that had no cost`,
        );
      }
    } catch (e) {
      shoreLog.warn(`shore: ledger cost backfill failed: ${String(e)}`);
    }
  };
  const due = (): void => {
    if (running !== undefined) return;
    running = sweep().finally(() => { running = undefined; });
  };

  due();
  const timer = setInterval(due, intervalMs);
  timer.unref?.();
  return { stop: async () => { clearInterval(timer); await running; } };
}
