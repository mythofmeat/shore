import { shoreLog } from "../log.ts";

import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";

import { TurnAutonomyBridge } from "../autonomy/registration.ts";
import { Diagnostics } from "../diagnostics.ts";
import { emitNewMessageEvent } from "../handler/persistence.ts";
import { createDefaultConfig } from "../config/loader.ts";
import { ArchiveSpool } from "../commands/archive_spool.ts";
import { AttachmentUploads } from "../handler/attachment_uploads.ts";
import { archiveKey, rustJoin } from "../config/dirs.ts";
import { buildMessageHandlerDeps, configReloader, labelNewSegments } from "../handler/deps.ts";
import { MessageHandler } from "../handler/router.ts";
import { ThreadUnreadTracker } from "../handler/thread_unread.ts";
import { ensureAndBackfillAutonomy } from "../handler/turn.ts";
import { Instances, type InstanceInfo } from "./instances.ts";
import type { SidecarProvider, SidecarRequest } from "../llm/types.ts";
import {
  createRuntime,
  startRuntimeClocks,
  type RuntimeClockIntervals,
  type ShoreRuntime,
} from "../runtime.ts";
import { DEFAULT_PROVIDERS } from "../llm/providers/table.ts";
import type { ServerMessage } from "../protocol/server";
import type { Logger } from "../swp/handshake.ts";
import { buildHandshakeProvider } from "../swp/handshake.ts";
import { Server } from "../swp/server.ts";
import type { RunningWebServer } from "../web/server.ts";
import { localRfc3339 } from "../util/time.ts";
import { startAutoDiscovery } from "./auto_discovery.ts";
import { acquireDataDirectoryLease } from "./data_directory_lease.ts";
import { startConfigWatcher } from "./hot_reload.ts";
import { describeWork, RunningCompactions, runningReport, type ShutdownWindowState } from "./running.ts";
import { parseArgs, resolveStartup, StartupError } from "./startup.ts";
import { OutdatedDatabaseError } from "../storage/database.ts";
import { findSentPicture } from "../storage/sent_pictures.ts";
import { imageBlobDir } from "../storage/image_blobs.ts";
import { findLinkedPicture } from "../engine/linked_pictures.ts";
import { characterMetadata } from "../commands/navigation.ts";
import type { CharacterRegistry } from "../characters.ts";
import { characterInits } from "../tools/character_init.ts";
import { sharePictureFolders } from "../tools/picture_access.ts";
import { settleBackgroundPushes } from "../memory/compaction/background.ts";

const SHUTDOWN_TIMEOUT_MS = 10_000;

async function registerKnownCharacters(
  runtime: ShoreRuntime,
  bridge: TurnAutonomyBridge,
  log: Logger | undefined,
): Promise<void> {
  const characters = runtime.registry.availableCharacters();
  for (const character of characters) {
    bridge.ensureState(character, runtime.registry.globalConfig());
    const problem = runtime.registry.configProblem(character);
    if (problem !== undefined) shoreLog.warn(`shore: ${character} can't be used until its config is corrected: ${problem.message}`);
  }
  await Promise.all(characters.map((character) => bridge.settled(character)));
  if (characters.length > 0) {
    log?.info?.("Autonomy started for known characters", {
      characters: characters.join(", "),
    });
  }
}

async function seedActivity(
  runtime: ShoreRuntime,
  bridge: TurnAutonomyBridge,
  log: Logger | undefined,
): Promise<void> {
  for (const character of runtime.registry.availableCharacters()) {
    if (!bridge.needsActivityBackfill(character)) continue;
    const started = performance.now();
    try {
      const engine = await runtime.registry.getOrCreate(character);
      await ensureAndBackfillAutonomy(
        { autonomy: bridge },
        engine,
        character,
        runtime.registry.globalConfig(),
      );
      log?.info?.("Seeded activity from history", {
        character,
        took_ms: Math.round(performance.now() - started),
      });
    } catch (e) {
      shoreLog.warn(`shore: could not seed ${character}'s activity from history: ${String(e)}`);
    }
  }
}

export interface DaemonOptions {
  argv?: readonly string[] | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  providers: Partial<Record<SidecarRequest["sdk"], SidecarProvider>>;
  instancesPath?: string | undefined;
  log?: Logger | undefined;
  newInstanceId?: (() => string) | undefined;
  watchConfig?: boolean | undefined;
  autoDiscovery?: boolean | undefined;
  clockIntervals?: RuntimeClockIntervals | undefined;
}

export interface RunningDaemon {
  readonly instanceId: string;
  readonly runtime: ShoreRuntime;
  readonly server: Server;
  readonly web?: RunningWebServer;
  readonly done: Promise<void>;
  readonly settled: Promise<void>;
  stop(): void;
  shutdown(): Promise<void>;
  leftWorkRunning(): boolean;
}

export async function startDaemon(options: DaemonOptions): Promise<RunningDaemon> {
  const env = options.env ?? process.env;
  const log = options.log;
  const cli = parseArgs(options.argv ?? []);
  const startup = resolveStartup(cli, env, {
    createDefault: (configDir) => {
      const written = createDefaultConfig(configDir);
      if (written !== undefined) log?.info?.("Created default config.toml", { path: written });
    },
  });

  log?.info?.("Startup configuration resolved", {
    config_path: startup.configPath,
    web_addr: startup.web.enabled ? startup.web.bind_addr : "off",
    web_addr_source: startup.webSource,
  });
  const { loaded } = startup;
  const instanceId = cli.instanceId ?? options.newInstanceId?.() ?? randomUUID();
  const startedAt = localRfc3339(new Date());
  let dataLease: ReturnType<typeof acquireDataDirectoryLease>;
  try {
    dataLease = acquireDataDirectoryLease(loaded.dirs.data, {
      instanceId,
      startedAt,
    });
  } catch (e) {
    throw new StartupError(
      "own_data_directory",
      `Failed to claim the Shore data directory ${loaded.dirs.data}: ${String(e)}`,
    );
  }
  log?.info?.("Claimed Shore data directory", {
    instance_id: instanceId,
    data_dir: dataLease.dataDir,
    ownership_path: dataLease.path,
  });
  const server = new Server(log === undefined ? {} : { log });
  const transfers = new ArchiveSpool(rustJoin(loaded.dirs.cache, "archive-transfers"));
  const uploads = new AttachmentUploads(rustJoin(loaded.dirs.cache, "attachment-uploads"));

  let web: RunningWebServer | undefined;
  let characters: CharacterRegistry | undefined;
  try {
    if (startup.web.enabled) {
      const { startWebServer } = await import("../web/server.ts");
      web = startWebServer({
        config: startup.web,
        server,
        recovery: { dataDir: dataLease.dataDir, cacheDir: loaded.dirs.cache },
        picture: (file) => findSentPicture(dataLease.dataDir, file),
        threadPicture: async (character, thread, file) => {
          if (characters?.listThreads(character).some((known) => known.id === thread) !== true) return undefined;
          const engine = await characters.getOrCreate(character, thread);
          return findLinkedPicture(engine.messages(), imageBlobDir(characters.globalConfig().dirs.cache, archiveKey(character, thread)), file);
        },
        avatar: (character) => characters?.hasCharacter(character) === true ? characterMetadata(characters.globalConfig().dirs.config, character).avatar ?? undefined : undefined,
        dataDir: dataLease.dataDir,
        transfers,
        uploads,
      });
    }
  } catch (error) {
    server.stop();
    dataLease.release();
    throw new StartupError("server_run", `Failed to start shore-daemon on ${startup.web.bind_addr}: ${String(error)}`);
  }
  const resolvedAddr = web?.address ?? "";

  const instances =
    options.instancesPath === undefined ? new Instances() : new Instances(options.instancesPath);
  const info: InstanceInfo = {
    id: instanceId,
    pid: process.pid,
    addr: resolvedAddr,
    started_at: startedAt,
    data_dir: dataLease.dataDir,
    config_dir: loaded.dirs.config,
  };
  try {
    instances.register(info);
  } catch (e) {
    await web?.stop();
    server.stop();
    dataLease.release();
    throw new StartupError(
      "register_instance",
      `Failed to register daemon instance in ${instances.path}: ${String(e)}`,
    );
  }
  log?.info?.("Registered daemon instance", {
    instance_id: instanceId,
    registry_path: instances.path,
    addr: resolvedAddr,
    data_dir: loaded.dirs.data,
  });

  const teardown: (readonly [step: string, stop: () => unknown])[] = [["instance record", () => {
    instances.unregister(instanceId);
    log?.info?.("Unregistered daemon instance", { instance_id: instanceId, registry_path: instances.path });
  }]];
  const tearDown = async (): Promise<void> => {
    for (const [step, stop] of teardown.toReversed()) await bounded(Promise.resolve().then(stop), step, log);
  };
  try {
    if (loaded.dirs.workspace !== undefined) {
      try {
        mkdirSync(loaded.dirs.workspace, { recursive: true });
      } catch (e) {
        log?.warn?.("Could not create the workspace directory", {
          workspace_dir: loaded.dirs.workspace,
          error: String(e),
        });
      }
    }

    const diagnostics = new Diagnostics();
    const reads = new ThreadUnreadTracker({ dataDir: loaded.dirs.data, broadcast: (message) => { server.broadcast(message); } });
    const broadcast = (message: ServerMessage): void => {
      server.broadcast(message);
      reads.observe(message);
    };

    const runtime = await createRuntime({
      config: loaded,
      configPath: startup.configPath,
      providers: options.providers,
      env,
      diagnostics,
      browsers: web?.browsers,
      onHistory: (history) => server.broadcast({ type: "history", ...history }),
      emitEvent: broadcast,
      emit: (character, revision, msg, thread) =>
        emitNewMessageEvent(
          broadcast,
          character,
          msg.origin ?? "autonomous",
          revision,
          msg,
          thread,
        ),
    });
    teardown.push(["runtime", async () => await runtime.shutdown()], ["autonomy", async () => await runtime.autonomy.shutdown()]);

    characters = runtime.registry;
    const handshake = buildHandshakeProvider(runtime.registry);
    server.setHandshakeProvider(handshake);

    let handler: MessageHandler | undefined;
    let shutdownWindow: ShutdownWindowState | undefined;
    const running = () => runningReport({
      generations: () => handler?.activeGenerations() ?? [],
      compactions: () => compactions.list(),
      shutdown: () => shutdownWindow,
    });
    const runningChanged = () => broadcast({ type: "running_changed", work: running().work });
    const compactions = new RunningCompactions(runningChanged);

    const assembly = {
      runtime,
      providers: runtime.providers,
      autonomy: new TurnAutonomyBridge(runtime.autonomy),
      router: server.sessionRouter,
      handshake,
      emitEvent: broadcast,
      reads,
      diagnostics,
      env,
      running,
      runningChanged,
      compacting: (character: string, thread: string) => compactions.begin(character, thread),
      transfers,
      uploads,
      ...(log === undefined ? {} : { log }),
    };
    await registerKnownCharacters(runtime, assembly.autonomy, log);
    const settling = performance.now();
    const seeded = seedActivity(runtime, assembly.autonomy, log);
    await sharePictureFolders(runtime.config, runtime.registry.configuredCharacters());
    const startInits = characterInits(log);
    const uninitialized = new Set(runtime.registry.availableCharacters());
    const initCharacters = (): void => {
      const ready = runtime.registry.configuredCharacters().filter((character) => uninitialized.has(character));
      startInits(runtime.registry.globalConfig(), ready);
      for (const character of ready) uninitialized.delete(character);
    };
    initCharacters();
    const clocks = startRuntimeClocks(runtime, options.clockIntervals ?? {});
    teardown.push(["clocks", () => clocks.stop()]);

    const handlerDeps = buildMessageHandlerDeps(assembly);
    handler = new MessageHandler(handlerDeps);
    const wakes = handler;
    runtime.wakeWith({
      wake: async (character, thread, text, limitMs, again) => await wakes.startWake(character, thread, text, limitMs, again),
      failed: (character, thread, why) => { handlerDeps.failures.wake(character, thread, why); },
    });
    runtime.halt.onChange((state) => {
      broadcast({ type: "halt_changed", ...state });
      if (state.halted) void handler?.cancelAllGenerations("Shore was paused");
    });
    teardown.push(["segment labels", labelNewSegments(assembly).stop]);
    const messages = handler;

    const handlerDone = messages.run(server.routes());
    let leftWork = false;
    teardown.push(["message handler", async () => {
      const { work } = running();
      leftWork = work.length > 0;
      if (leftWork) log?.warn?.("Stopping without waiting for running work", { work: describeWork(work) });
      else await handlerDone;
    }]);
    web?.activate();
    if (web !== undefined) log?.info?.("Listening", { origin: web.origin, address: web.address });
    const reloadConfig = configReloader(assembly);

    const watcher = options.watchConfig === false
      ? undefined
      : startConfigWatcher({
          configPath: startup.configPath,
          configDir: loaded.dirs.config,
          reload: async (changedPaths) => {
            await runtime.snapshotGate.withActivity(async () => await reloadConfig(changedPaths));
            initCharacters();
          },
          ...(log === undefined ? {} : { log }),
        });
    teardown.push(["config watcher", async () => await watcher?.stop()]);

    const discovery =
      options.autoDiscovery === false
        ? undefined
        : startAutoDiscovery({
            config: () => runtime.registry.globalConfig(),
            paused: () => runtime.halt.halted,
            ...(log === undefined ? {} : { log }),
          });
    teardown.push(["auto-discovery", () => discovery?.stop()]);

    const served = server.stopped();

    const done = (async () => {
      await served;
      if (web !== undefined) await bounded(web.stop(), "web listener", log);
      await tearDown();
      if (!dataLease.release()) {
        log?.warn?.("Could not release Shore data-directory ownership", {
          instance_id: instanceId,
          data_dir: dataLease.dataDir,
          ownership_path: dataLease.path,
        });
      }
      log?.info?.("Daemon shut down cleanly");
    })();

    let stopped = false;
    const stop = () => {
      stopped = true;
      server.stop();
    };
    const graceMs = loaded.app.daemon.shutdown_grace.asMillis();
    let draining: Promise<void> | undefined;
    const shutdown = () => {
      draining ??= (async () => {
        const requestedAt = Date.now();
        shutdownWindow = { requestedAt, deadline: requestedAt + graceMs };
        messages.close();
        const idle = Promise.all([messages.drain(), runtime.autonomy.quiesce()]).then(settleBackgroundPushes);
        const work = running().work;
        if (work.length > 0) {
          log?.info?.("Waiting for running work to finish before stopping", {
            work: describeWork(work),
            grace_secs: Math.round(graceMs / 1000),
          });
        }
        await bounded(idle, "running work", log, graceMs);
        await bounded(runtime.notifier.settle(), "notifications", log);
        stop();
      })();
      return draining;
    };

    const settled = Promise.allSettled([seeded]).then(() => {
      log?.info?.("Startup settled", { took_ms: Math.round(performance.now() - settling) });
      if (!stopped) void runtime.autonomy.tick();
    });

    return {
      instanceId,
      runtime,
      server,
      ...(web === undefined ? {} : { web }),
      done,
      settled,
      stop,
      shutdown,
      leftWorkRunning: () => leftWork,
    };
  } catch (error) {
    server.stop();
    await Promise.allSettled([web?.stop()]);
    await tearDown();
    dataLease.release();
    throw new StartupError("server_run", error instanceof OutdatedDatabaseError ? error.message : `Failed to initialize shore-daemon: ${String(error)}`);
  }
}

export function describeRejection(reason: unknown): string {
  if (reason instanceof Error) return reason.stack ?? `${reason.name}: ${reason.message}`;
  return String(reason);
}

async function runDaemon(options: DaemonOptions): Promise<{ leftWork: boolean }> {
  const daemon = await startDaemon(options);

  let signalled = false;
  const stop = (signal: NodeJS.Signals) => () => {
    if (signalled) {
      options.log?.info?.(`Received ${signal} again; stopping now`);
      daemon.stop();
      return;
    }
    signalled = true;
    options.log?.info?.(`Received ${signal}; send it again to stop without waiting`);
    void daemon.shutdown();
  };
  const handlers: [NodeJS.Signals, () => void][] = [
    ["SIGINT", stop("SIGINT")],
    ["SIGTERM", stop("SIGTERM")],
  ];
  for (const [signal, handler] of handlers) process.on(signal, handler);

  const onUnhandledRejection = (reason: unknown) => {
    options.log?.warn?.("Unhandled rejection; the daemon is still running", {
      error: describeRejection(reason),
    });
  };
  process.on("unhandledRejection", onUnhandledRejection);

  try {
    await daemon.done;
    return { leftWork: daemon.leftWorkRunning() };
  } finally {
    for (const [signal, handler] of handlers) process.off(signal, handler);
    process.off("unhandledRejection", onUnhandledRejection);
  }
}

export function exitIfStillRunning(log: Logger | undefined, afterMs: number): void {
  setTimeout(() => {
    log?.warn?.("Still running after shutting down; exiting anyway", { after_ms: afterMs });
    // eslint-disable-next-line unicorn/no-process-exit
    process.exit(0);
  }, afterMs).unref();
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const log: Logger = {
    info: (msg, fields) => { shoreLog.log("info", msg, fields); },
    warn: (msg, fields) => { shoreLog.log("warn", msg, fields); },
    error: (msg, fields) => { shoreLog.log("error", msg, fields); },
  };
  let ended: { leftWork: boolean };
  try {
    ended = await runDaemon({ argv, providers: DEFAULT_PROVIDERS, log });
  } catch (e) {
    shoreLog.error(e instanceof StartupError ? e.message : String(e));
    // eslint-disable-next-line unicorn/no-process-exit
    process.exit(1);
  }
  // eslint-disable-next-line unicorn/no-process-exit
  if (ended.leftWork) process.exit(0);
  exitIfStillRunning(log, SHUTDOWN_TIMEOUT_MS);
}

if (import.meta.main) await main();

export async function bounded(
  work: Promise<unknown>,
  what: string,
  log: Logger | undefined,
  timeoutMs: number = SHUTDOWN_TIMEOUT_MS,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expiry = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  try {
    const result = await Promise.race([work.then(() => "done" as const), expiry]);
    if (result === "timeout") {
      log?.warn?.("Shutdown step timed out", { step: what, timeout_ms: timeoutMs });
    }
  } catch (e) {
    log?.warn?.("Shutdown step failed", { step: what, error: String(e) });
  } finally {
    clearTimeout(timer);
  }
}
