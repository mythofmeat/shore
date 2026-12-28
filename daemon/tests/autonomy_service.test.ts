import { expect, spyOn, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";

import { localWallClock } from "../src/autonomy/activity.ts";
import type { AutonomyExecutor } from "../src/autonomy/runner.ts";
import { TurnAutonomyBridge } from "../src/autonomy/registration.ts";
import { AutonomyService, startAutonomyTimer } from "../src/autonomy/service.ts";
import { decodeState, STATE_FILENAME } from "../src/autonomy/state_file.ts";
import { defaultAppConfig } from "../src/config/app.ts";
import type { LoadedConfig } from "../src/config/loader.ts";
import { emptyCatalog } from "../src/config/models.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { shoreLog } from "../src/log.ts";
import { readDocument } from "../src/storage/documents.ts";
import type { KeepaliveSchedule, KeepaliveService } from "../src/cache/keepalive.ts";
import { outcomeOf } from "./support/outcome.ts";
import { until } from "./support/until.ts";
import { testTmp } from "./support/tmp.ts";

const MINUTE = 60_000;
const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 9, 30, 12);
const KEPT = { thread: "main", prompt: "as it was sent" };

interface World {
  service: AutonomyService;
  dataDir: string;
  rang: number[];
  clock: { now: number };
  during: { ring?: (() => Promise<void> | void) | undefined };
  restart: () => Promise<void>;
}

async function world(): Promise<World> {
  const clock = { now: T0 };
  const rang: number[] = [];
  const during: World["during"] = {};
  const executor: AutonomyExecutor = {
    ringReminders: async (_character, now) => {
      rang.push(now);
      await during.ring?.();
    },
  };
  const service = new AutonomyService(executor, () => clock.now);
  const dataDir = join(await mkdtemp(testTmp("shore-autonomy-service-")), "ada");
  const restart = async (): Promise<void> => {
    await service.register({ character: "ada", data_dir: dataDir });
  };
  await restart();
  return { service, dataDir, rang, clock, during, restart };
}

async function loadedConfig(): Promise<LoadedConfig> {
  const root = await mkdtemp(testTmp("shore-autonomy-bridge-"));
  return {
    app: defaultAppConfig(), models: emptyCatalog(), providers: ProviderRegistry.empty(), rawTable: undefined,
    dirs: { config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache"), runtime: join(root, "runtime") },
  };
}

test("each look rings the character's reminders at the time it is", async () => {
  const { service, rang, clock } = await world();
  clock.now = T0 + HOUR;
  await service.runDue();
  clock.now = T0 + 2 * HOUR;
  await service.runDue();
  expect(rang).toEqual([T0 + HOUR, T0 + 2 * HOUR]);
});

test("while Shore is stopped no reminder rings, and the next look after it is resumed rings them", async () => {
  const { service, rang, clock } = await world();
  let stopped = true;
  service.pauseWhile(() => stopped);
  clock.now += 2 * MINUTE;
  await service.runDue();
  await service.tick();
  expect(rang).toEqual([]);

  stopped = false;
  await service.runDue();
  expect(rang).toEqual([T0 + 2 * MINUTE]);
});

test("a look that fails says so to whoever asked for it, naming the character, and the next look runs", async () => {
  const { service, rang, during } = await world();
  during.ring = () => { throw new Error("the bell cracked"); };
  expect(await outcomeOf(service.runDue())).toThrow("autonomy tick failed for ada: Error: the bell cracked");

  during.ring = undefined;
  await service.runDue();
  expect(rang).toHaveLength(2);
});

test("a look in the background logs a failure and ends as usual", async () => {
  const { service, rang, during } = await world();
  const logged = spyOn(shoreLog, "error").mockImplementation(() => {});
  try {
    during.ring = () => { throw new Error("the bell cracked"); };
    await service.tick();
    expect(logged.mock.calls.map((call) => String(call[0]))).toEqual(["shore: autonomy tick failed for ada: Error: the bell cracked"]);
    expect(rang).toHaveLength(1);
  } finally {
    logged.mockRestore();
  }
});

test("a look while the last one is still ringing leaves that character alone, and the next one after it runs", async () => {
  const { service, rang, during } = await world();
  const held = Promise.withResolvers<void>();
  during.ring = async () => { if (rang.length === 1) await held.promise; };
  const first = service.runDue();
  await until(() => rang.length === 1, "the first look ringing");

  await service.runDue();
  expect(rang).toHaveLength(1);

  held.resolve();
  await first;
  await service.runDue();
  expect(rang).toHaveLength(2);
});

test("shutting down waits for a look that is still running, and no look runs after it", async () => {
  const { service, rang, during } = await world();
  const held = Promise.withResolvers<void>();
  during.ring = async () => await held.promise;
  const running = service.runDue();
  await until(() => rang.length === 1, "the look ringing");

  const closing = service.quiesce().then(() => "closed");
  expect(await Promise.race([closing, Bun.sleep(100).then(() => "waiting")])).toBe("waiting");
  held.resolve();
  await running;
  expect(await closing).toBe("closed");

  await service.runDue();
  expect(rang).toHaveLength(1);
});

test("each look puts the character's keepalive schedule in its saved state, and nothing is saved before there is one", async () => {
  const { service, dataDir } = await world();
  await service.runDue();
  expect(readDocument(join(dataDir, STATE_FILENAME))).toBeUndefined();
  const schedule = { ...KEPT, model: "claude-fixture", interval: 4 * MINUTE, last_warm_at: T0, last_active_at: T0 - MINUTE };
  service.attachKeepalive(keepaliveFrom(() => schedule));
  await service.runDue();
  expect(savedState(dataDir)?.keepalive).toEqual({ ...KEPT, model: "claude-fixture", intervalMs: 4 * MINUTE, lastWarmAt: T0, lastActiveAt: T0 - MINUTE });
  expect(service.keepaliveHalts("ada")).toEqual([]);
});

test("a character let go has its keepalive saved and is forgotten, and news of the user for a character Shore doesn't have is let go", async () => {
  const { service, dataDir } = await world();
  const schedule = { ...KEPT, model: "claude-fixture", interval: 4 * MINUTE, last_warm_at: T0, last_active_at: T0 - MINUTE };
  service.attachKeepalive(keepaliveFrom(() => schedule));
  await service.unregister("nobody");
  service.onUserMessage("nobody", T0);
  expect(service.activityStats("nobody", T0)).toBeUndefined();
  await service.unregister("ada");
  expect(service.characters()).toEqual([]);
  expect(service.runnerFor("ada")).toBeUndefined();
  expect(savedState(dataDir)?.keepalive?.model).toBe("claude-fixture");
});

test("shutting down saves every character's keepalive", async () => {
  const { service, dataDir } = await world();
  service.attachKeepalive(keepaliveFrom(() => ({ ...KEPT, model: "claude-fixture", interval: 4 * MINUTE, last_warm_at: T0, last_active_at: T0 })));
  await service.shutdown();
  expect(savedState(dataDir)?.keepalive?.model).toBe("claude-fixture");
});

test("the user's messages, in whichever thread, are counted in the character's activity", async () => {
  const { service } = await world();
  service.backfillActivity("ada", [localWallClock(T0 - HOUR)]);
  service.onUserMessage("ada", localWallClock(T0));
  service.onUserMessage("ada", localWallClock(T0 + MINUTE));
  expect(service.activityStats("ada", localWallClock(T0))?.messageCount).toBe(3);
});

test("the autonomy timer looks in on the characters on its own, doesn't keep the daemon alive, and stops", async () => {
  const { service, rang } = await world();
  const set = spyOn(globalThis, "setInterval");
  try {
    const timer = startAutonomyTimer(service, 5);
    const handle = set.mock.results[set.mock.calls.findIndex((call) => call[1] === 5)]?.value as ReturnType<typeof setInterval>;
    expect(handle.hasRef()).toBe(false);
    await until(() => rang.length >= 1, "the timer's look", 3_000);
    timer.stop();
  } finally {
    set.mockRestore();
  }
});

test("registering a character again saves its keepalive schedule first and hands it back to keepalive", async () => {
  const { service, dataDir } = await world();
  const schedule = { ...KEPT, model: "claude-fixture", interval: 4 * MINUTE, last_warm_at: T0, last_active_at: T0 - MINUTE };
  const restored: unknown[][] = [];
  service.attachKeepalive({
    onEvent: () => {},
    scheduleFor: (character: string) => character === "ada" ? schedule : undefined,
    restore: (...told: unknown[]) => { restored.push(told); },
    haltsFor: () => [],
  } as unknown as KeepaliveService);

  await service.register({ character: "ada", data_dir: dataDir });

  expect(restored).toEqual([["ada", schedule]]);
});

test("each change to any part of the keepalive schedule is saved, its going away is saved too, and what was saved is handed back whole", async () => {
  const { service, dataDir, restart } = await world();
  let schedule: Required<KeepaliveSchedule> | undefined = { ...KEPT, model: "claude-fixture", identity: "acct", interval: 4 * MINUTE, last_warm_at: T0, last_active_at: T0 - MINUTE, pings_sent: 1, max_pings: 3 };
  const restored: unknown[][] = [];
  service.attachKeepalive(keepaliveFrom(() => schedule, restored));
  const persisted = (from: Required<KeepaliveSchedule>) => ({ thread: from.thread, prompt: from.prompt, model: from.model, identity: from.identity, intervalMs: from.interval, lastWarmAt: from.last_warm_at, lastActiveAt: from.last_active_at, pingsSent: from.pings_sent, maxPings: from.max_pings });

  await service.runDue();
  expect(savedState(dataDir)?.keepalive).toEqual(persisted(schedule));
  const changes: Partial<Required<KeepaliveSchedule>>[] = [{ thread: "side" }, { prompt: "another" }, { model: "claude-other" }, { identity: "acct-2" }, { interval: 5 * MINUTE }, { last_warm_at: T0 + MINUTE }, { last_active_at: T0 }, { pings_sent: 2 }, { max_pings: 4 }];
  for (const change of changes) {
    schedule = { ...schedule, ...change };
    await service.runDue();
    expect(savedState(dataDir)?.keepalive, JSON.stringify(change)).toEqual(persisted(schedule));
  }

  await restart();
  expect(restored).toEqual([["ada", schedule]]);

  schedule = undefined;
  await service.runDue();
  expect(savedState(dataDir)?.keepalive).toBeUndefined();
});

test("the turn bridge passes on, once the character is registered, the user's history and a message from them, read in its own zone, and forgetting a character starts it over", async () => {
  const told: unknown[][] = [];
  const registered = Promise.withResolvers<void>();
  const service = {
    register: async () => { await registered.promise; },
    backfillActivity: (...args: unknown[]) => { told.push(["backfill", ...args]); },
    onUserMessage: (...args: unknown[]) => { told.push(["message", ...args]); },
  } as unknown as AutonomyService;
  const zone = localWallClock(T0, "Asia/Tokyo") === localWallClock(T0) ? "UTC" : "Asia/Tokyo";
  const bridge = new TurnAutonomyBridge(service, () => T0, zone);
  const config = await loadedConfig();
  bridge.onUserMessage("ada");
  await bridge.settled("ada");
  expect(told, "a character nobody registered hears nothing").toEqual([]);
  expect(bridge.ensureState("ada", config)).toBe(true);
  expect(bridge.needsActivityBackfill("ada")).toBe(true);
  bridge.backfillActivity("ada", [new Date(T0 - HOUR), new Date(T0)]);
  expect(bridge.needsActivityBackfill("ada")).toBe(false);
  bridge.onUserMessage("ada");
  expect(told).toEqual([]);
  registered.resolve();
  await bridge.settled("ada");
  expect(told).toEqual([["backfill", "ada", [localWallClock(T0 - HOUR, zone), localWallClock(T0, zone)]], ["message", "ada", localWallClock(T0, zone)]]);

  expect(bridge.ensureState("ada", config)).toBe(false);
  bridge.forget("ada");
  expect(bridge.needsActivityBackfill("ada")).toBe(true);
  expect(bridge.ensureState("ada", config)).toBe(true);
});

const savedState = (dataDir: string) => decodeState(readDocument(join(dataDir, STATE_FILENAME)) ?? "");

function keepaliveFrom(schedule: () => KeepaliveSchedule | undefined, restored: unknown[][] = []): KeepaliveService {
  return {
    onEvent: () => {},
    scheduleFor: (character: string) => character === "ada" ? schedule() : undefined,
    restore: (...told: unknown[]) => { restored.push(told); },
    haltsFor: () => [],
  } as unknown as KeepaliveService;
}
