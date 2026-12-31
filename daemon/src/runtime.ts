import { closeStorageConnections } from "./storage/store.ts";
import { initializeDatabase } from "./storage/database.ts";
import { useImageCacheFor } from "./storage/image_blobs.ts";
import { evictCachedImages, setImageCacheLimit } from "./storage/image_cache.ts";
import { useWorkspacesFor } from "./storage/image_locations.ts";
import { closeProviderCaches } from "./storage/provider_cache.ts";
import { startDiagnosticRetention } from "./storage/retention.ts";
import { shoreLog } from "./log.ts";

import { mkdirSync, rmSync } from "node:fs";

import { KeepaliveService, startKeepaliveTimer } from "./cache/keepalive.ts";
import { LastRequestCache, type KeepaliveReprime } from "./cache/last_request.ts";
import { CachedRequestRefresher } from "./cache/refresh.ts";
import { AutonomyService, startAutonomyTimer } from "./autonomy/service.ts";
import { ReminderClock, type ReminderClockDeps } from "./autonomy/reminder_clock.ts";
import { deriveContentFromBlocks } from "./engine/message_store.ts";
import { CallStore, capturesPath } from "./call_store.ts";
import { CharacterRegistry } from "./characters.ts";
import {
  characterCacheDir,
  characterWorkspaceDir,
  pluginsDir,
  discoverCharacters,
  rustJoin,
  threadDataDir,
  MAIN_THREAD,
} from "./config/dirs.ts";
import { moveToProjects } from "./engine/move_to_projects.ts";
import { adoptAlarms } from "./engine/reminders.ts";
import { wakeStanding } from "./engine/wake_standing.ts";
import { HISTORY_DB_FILE } from "./engine/history_store.ts";
import { latestNews, unreadSince } from "./engine/threads.ts";
import { mcpBearerToken, type McpServerConfig } from "./config/app.ts";
import type { LoadedConfig } from "./config/loader.ts";
import type { HistoryListener } from "./engine/conversation.ts";
import type { Message } from "./engine/types.ts";
import type { ServerMessage } from "./protocol/server.ts";
import type { ToolTurn } from "./handler/generation.ts";
import { wakePause } from "./handler/wake_pause.ts";
import type { ToolContextDeps } from "./handler/tool_context.ts";
import { Diagnostics } from "./diagnostics.ts";
import { closeWorkspaceHelpers } from "./tools/character_workspace.ts";
import { backfillLedgerCosts } from "./ledger/usage.ts";
import { setNanoGptSubscription, setSubscriptionProviders } from "./ledger/store.ts";
import { claudeLoginSettingsOf, DEFAULT_SUBSCRIPTION_PROVIDERS } from "./config/providers.ts";
import { setNanoGptSubscriptionCacheDir } from "./ledger/record.ts";
import { closeLedgers, setCallObserver } from "./ledger/record.ts";
import { configureClaudePlanLimits, type ClaudePlanLimitsOptions } from "./ledger/plan_limits.ts";
import { closeSignIns } from "./llm/sign_in.ts";
import { configureAgyAccount } from "./llm/agy_account.ts";
import { closeAgy } from "./llm/providers/agy_connection.ts";
import { configureSecretStore } from "./llm/secret_store.ts";
import { configureCredentialStanding } from "./llm/credential_standing.ts";
import { captureProviders } from "./llm/capture.ts";
import { logCacheUse, withResolvedCredential, withWorkspaceDir } from "./llm/generate.ts";
import type { SidecarProvider, SidecarRequest } from "./llm/types.ts";
import { installWireCapture } from "./llm/wire_capture.ts";
import { prefixFingerprint } from "./cache/keepalive.ts";
import { McpClient, type McpServerSpec } from "./mcp/client.ts";
import { NotificationService, type Browsers } from "./notifications.ts";
import {
  McpRegistry,
  type McpRegistryOptions,
  type McpServerConfigView,
} from "./tools/mcp_registry.ts";
import { McpHolder, mcpServerKey, type WantedMcpServer } from "./tools/mcp_holder.ts";
import { compareByCodePoint } from "./util/sort.ts";
import { threadLabel } from "./util/thread_names.ts";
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
  browsers?: Browsers | undefined;
}

type Waker = Pick<ReminderClockDeps, "wake" | "failed">;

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
  readonly reminders: ReminderClock;
  readonly historyIndex: HistoryIndexService;
  readonly snapshotGate: SnapshotGate;
  readonly halt: Halt;
  refreshHistoryIndexes(): Promise<void>;
  refreshMcpCaches(): Promise<void>;
  reconnectMcp(): Promise<boolean>;
  wakeWith(waker: Waker): void;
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
  evictCachedImages(config.dirs.cache);
  await moveCharactersToProjects(config);

  const notifier = new NotificationService({
    settings: (character) => registry.effectiveConfig(character).app.notifications,
    threads: {
      name: ({ character, thread }) => threadLabel(registry.listThreads(character).find(({ id }) => id === thread) ?? { id: thread }),
      latest: ({ character, thread }) => latestNews(config.dirs.data, character, thread),
      unreadSince: ({ character, thread }, at) => unreadSince(config.dirs.data, character, thread, at),
    },
    browsers: options.browsers,
  });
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
  for (const character of registry.availableCharacters()) removeWorkspaceIndex(config.dirs.cache, character);
  configureClaudePlanLimits({
    cacheDir: config.dirs.cache,
    settings: () => claudeLoginSettingsOf(registry.globalConfig().providers),
    ...claudePlanFetcher(options.providers.claude_agent),
  });
  configureSecretStore(config.dirs.data);
  configureCredentialStanding(config.dirs.cache);
  const agy = options.providers.agy;
  configureAgyAccount(agy?.agyAccount?.bind(agy), agy?.agyLogins);

  useCharacterTexts((character) => Texts.of(registry.effectiveConfig(character)));
  noteFirstTexts(config.dirs.data);
  historyIndex = new HistoryIndexService();
  const refreshHistoryIndexes = async () => {
    const available = new Set(registry.availableCharacters());
    for (const character of historyIndex?.registeredCharacters() ?? []) {
      if (!available.has(character)) historyIndex?.unregister(character);
    }
    const { dirs } = registry.globalConfig();
    for (const character of available) {
      historyIndex?.register({
        character,
        conversationDir: threadDataDir(dirs.data, character, MAIN_THREAD),
        dbPath: rustJoin(dirs.data, HISTORY_DB_FILE),
        indexPath: historyIndexPath(dirs.cache, character),
      });
    }
  };
  await refreshHistoryIndexes();
  await historyIndex.start();

  const keepalive = new KeepaliveService(
    (req) => {
      const provider = providers[req.sdk];
      if (!provider) throw new Error(`unsupported sdk: ${req.sdk}`);
      const character = req.context?.character;
      const settings = character === undefined ? registry.globalConfig() : registry.effectiveConfig(character);
      logCacheUse(req, settings);
      return provider.generate(
        withResolvedCredential(withWorkspaceDir(req, settings), settings, options.env ?? process.env),
      );
    },
    () => Date.now(),
    {
      ledgerPath: rustJoin(config.dirs.data, "shore.db"),
      runActivity: async (run) => await snapshotGate.withActivity(run),
      paused: () => halt.halted,
      rebuild: async (character, thread) => { await reprime(character, thread); },
    },
  );
  halt.onChange((state) => { if (state.halted) keepalive.disarmAll(); });
  const cache = new LastRequestCache(keepalive);

  const connectMcp = options.connectMcp ?? McpClient.connect;
  const mcp = new McpHolder(new Map());
  const refreshMcpCaches = async (): Promise<void> => {
    await refreshMcpPromptCaches(cache, registry, config.dirs.data, mcp, options.env);
  };
  const reconnectMcp = async (): Promise<boolean> => await reconnectMcpServers(mcp, registry, {
    connect: connectMcp,
    options: {
      ...options.mcpRegistryOptions,
      onToolsChanged: async (changed) => {
        if (mcp.holds(changed)) await refreshMcpCaches();
      },
    },
    ...(options.env === undefined ? {} : { env: options.env }),
  });
  await reconnectMcp();

  const reprime = async (character: string, thread: string | undefined): Promise<KeepaliveReprime> => await cache.reprimeFromDisk(
    character,
    config.dirs.data,
    registry.effectiveConfig(character),
    { mcpRegistry: mcp, thread, env: options.env },
  );

  const cacheRefresh = new CachedRequestRefresher({
    disarm: (character) => { keepalive.disarm(character); },
    invalidate: (character, reason) => { cache.invalidate(character, reason); },
    changesTo: (character) => cache.changesTo(character),
    rebuild: async (character, thread) => await snapshotGate.withActivity(async () => await reprime(character, thread)),
  });

  let waker: Waker | undefined;
  const emitEvent = options.emitEvent;
  const reminders = new ReminderClock({
    config: (character) => registry.effectiveConfig(character),
    threads: (character) => registry.listThreads(character),
    createThread: async (character, id, threadOptions) => { await registry.createThread(character, id, threadOptions); },
    paused: async (character, thread) => await wakePause(registry.effectiveConfig(character), character, thread, options.env),
    wake: async (character, thread, text, limitMs, again) => {
      if (waker === undefined) throw new Error("Shore can't start a wake before it takes messages");
      return await waker.wake(character, thread, text, limitMs, again);
    },
    failed: (character, thread, why) => { waker?.failed(character, thread, why); },
    ready: async (character, thread, opener) => await (await registry.getOrCreate(character, thread)).readyForAnotherWake(opener),
    standing: async (character, thread) => wakeStanding((await registry.getOrCreate(character, thread)).messages()),
    wrote: async (character, thread) => {
      const written = (await registry.getOrCreate(character, thread)).messages()
        .filter((message) => message.role === "assistant")
        .map((message) => deriveContentFromBlocks(message.content_blocks, false))
        .filter((text) => text !== "");
      return written.length === 0 ? undefined : written.join("\n\n");
    },
    notice: async (character, thread, wrote) => {
      await registry.noticeThread(character, thread);
      notifier.notifyUnread(["autonomous_message"], { character, thread, body: wrote });
    },
    changed: (character, thread) => {
      if (thread === undefined) emitEvent?.({ type: "reminders_changed", character });
      else emitEvent?.({ type: "threads_changed", character, thread });
    },
    env: options.env,
  });
  const autonomy = new AutonomyService({
    ringReminders: async (character, now) => { if (registry.configProblem(character) === undefined) await reminders.ring(character, now); },
  });
  autonomy.attachKeepalive(keepalive);
  autonomy.pauseWhile(() => halt.halted);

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
    reminders,
    historyIndex,
    snapshotGate,
    halt,
    refreshHistoryIndexes,
    refreshMcpCaches,
    reconnectMcp,
    wakeWith(next) {
      waker = next;
    },
    async shutdown() {
      notifier.close();
      await cacheRefresh.stop();
      closeSignIns();
      closeAgy();
      await historyIndex.shutdown();
      await mcp.shutdown();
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
      setCallObserver(undefined);
      await Promise.all([costBackfill.stop(), retention.stop()]);
    },
  };
}

async function moveCharactersToProjects(config: LoadedConfig): Promise<void> {
  for (const character of discoverCharacters(config.dirs.config)) {
    try {
      const adopted = adoptAlarms(config.dirs.data, character);
      if (adopted !== undefined) shoreLog.info(`shore: moved ${character}'s ${String(adopted)} alarms to reminders.json; alarms.json is kept under retired/`);
    } catch (error) {
      shoreLog.error(`shore: couldn't move ${character}'s alarms to reminders.json: ${String(error)}`);
    }
    try {
      const moved = await moveToProjects(config.dirs.data, character);
      if (moved === undefined) continue;
      shoreLog.info(`shore: moved ${character} to projects and reminders: ${String(moved.projects)} projects, ${String(moved.reminders)} reminders, ${String(moved.archived.length)} threads archived${moved.skipped.length === 0 ? "" : `; left as they were: ${moved.skipped.join(", ")}`}`);
    } catch (error) {
      shoreLog.error(`shore: couldn't move ${character} to projects and reminders: ${String(error)}`);
    }
  }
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
  for (const [name, server] of config.app.mcp) servers[name] = mcpServerView(name, server, env);
  return servers;
}

export function mcpServerView(
  name: string,
  server: McpServerConfig,
  env: Record<string, string | undefined>,
): McpServerConfigView {
  return {
    ...(server.command === undefined ? {} : { command: server.command }),
    args: server.args,
    env: Object.fromEntries(server.env),
    ...(server.working_dir === undefined ? {} : { cwd: server.working_dir }),
    ...(server.user === undefined ? {} : { user: server.user }),
    ...(server.url === undefined ? {} : { url: server.url }),
    headers: mcpHeaders(name, server, env),
  };
}

export function wantedMcpServers(
  configs: readonly LoadedConfig[],
  env: Record<string, string | undefined> = process.env,
): Map<string, WantedMcpServer> {
  const wanted = new Map<string, WantedMcpServer>();
  for (const config of configs) {
    for (const [name, server] of config.app.mcp) {
      const key = mcpServerKey(name, server);
      if (!wanted.has(key)) wanted.set(key, { name, view: mcpServerView(name, server, env) });
    }
  }
  return wanted;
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

export interface McpConnecting {
  connect: (spec: McpServerSpec) => Promise<McpClient>;
  options: McpRegistryOptions;
  env?: NodeJS.ProcessEnv;
}

export async function reconnectMcpServers(
  holder: McpHolder,
  registry: Pick<CharacterRegistry, "globalConfig" | "configuredCharacters" | "effectiveConfig">,
  connecting: McpConnecting,
): Promise<boolean> {
  const global = registry.globalConfig();
  const configs: [string, LoadedConfig][] = [["", global], ...registry.configuredCharacters().map((character): [string, LoadedConfig] => [character, registry.effectiveConfig(character)])];
  const wanted = wantedMcpServers(configs.map(([, config]) => config), connecting.env ?? process.env);
  const uses = configs.flatMap(([who, config]) => [...config.app.mcp].map(([name, server]) => ({ who, name, key: mcpServerKey(name, server) })));
  const running = holder.registries;
  const fresh: McpRegistry[] = [];
  const next = new Map<string, McpRegistry>();
  for (const [key, { name, view }] of [...wanted].sort(([a], [b]) => compareByCodePoint(a, b))) {
    const source = { [name]: view };
    const current = running.get(key);
    if (current?.matchesConfig(source) === true) {
      next.set(key, current);
      continue;
    }
    const connected = await McpRegistry.fromConfig(source, pluginsDir(global.dirs.data), connecting.connect, undefined, connecting.options);
    fresh.push(connected);
    next.set(key, connected);
  }
  if (fresh.length === 0 && next.size === running.size) return false;
  const reached = (registries: ReadonlyMap<string, McpRegistry>): boolean => [...registries.values()].some((each) => each.connectedServers() > 0);
  if (next.size > 0 && reached(running) && !reached(next)) {
    shoreLog.error("shore: [mcp] reload connected none of the configured servers; keeping the running ones");
    holder.keepFor(uses);
    await Promise.all(fresh.map(async (each) => { await each.shutdown(); }));
    return false;
  }
  await Promise.all(holder.replace(next, uses).map(async (each) => { await each.shutdown(); }));
  return true;
}

async function refreshMcpPromptCaches(
  cache: Pick<LastRequestCache, "cachedCharacters" | "invalidate" | "reprimeFromDisk">,
  registry: Pick<CharacterRegistry, "effectiveConfig">,
  dataDir: string,
  mcpRegistry: Pick<McpHolder, "toolDefsFiltered">,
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

export interface SharedToolDeps {
  historyIndex?: (() => Pick<HistoryIndexService, "bringUpToDate"> | undefined) | undefined;
  turn?: ToolTurn | undefined;
}

export function sharedToolDeps(mcp: McpHolder, shared: SharedToolDeps): ToolContextDeps {
  const { turn } = shared;
  return {
    ...(shared.historyIndex === undefined ? {} : { historyUpToDate: async (character: string) => { await shared.historyIndex?.()?.bringUpToDate(character); } }),
    ...(turn === undefined ? {} : { signal: turn.signal }),
    ...(turn?.thread === undefined ? {} : { thread: turn.thread }),
    mcpRegistry: mcp,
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
  setSubscriptionProviders(policy(registry.globalConfig()), registry.configuredCharacters().map(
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
