import { expect, spyOn, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";

import { localWallClock } from "../src/autonomy/activity.ts";
import type { AutonomyActionResult, AutonomyExecutor } from "../src/autonomy/runner.ts";
import { TurnAutonomyBridge } from "../src/autonomy/registration.ts";
import { AutonomyService, startAutonomyTimer } from "../src/autonomy/service.ts";
import { decodeState, STATE_FILENAME } from "../src/autonomy/state_file.ts";
import { defaultAppConfig } from "../src/config/app.ts";
import type { LoadedConfig } from "../src/config/loader.ts";
import { emptyCatalog } from "../src/config/models.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { shoreLog } from "../src/log.ts";
import { readDocument } from "../src/storage/documents.ts";
import type { KeepaliveService } from "../src/cache/keepalive.ts";
import type { KeepaliveSnapshot } from "../src/cache/schedule.ts";
import { outcomeOf } from "./support/outcome.ts";
import { until } from "./support/until.ts";
import { testTmp } from "./support/tmp.ts";

const MINUTE = 60_000;
const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 9, 30, 12);

interface World {
  service: AutonomyService;
  dataDir: string;
  rang: number[];
  compactions: string[];
  archives: string[];
  clock: { now: number };
  during: { ring?: (() => Promise<void> | void) | undefined };
  restart: () => Promise<void>;
}

interface WorldOptions {
  idleCompactionSecs?: number;
  archiveAfterSecs?: number;
  compaction?: boolean;
  minTurns?: number;
  archived?: AutonomyActionResult;
  compacted?: AutonomyActionResult;
  maxTurns?: number;
  maxContextTokens?: number;
}

async function world({ idleCompactionSecs = 0, archiveAfterSecs = 0, compaction = true, minTurns = 0, archived = {}, compacted = {}, maxTurns = 0, maxContextTokens = 0 }: WorldOptions = {}): Promise<World> {
  const clock = { now: T0 };
  const rang: number[] = [];
  const compactions: string[] = [];
  const archives: string[] = [];
  const during: World["during"] = {};
  const executor: AutonomyExecutor = {
    ringAlarms: async (_character, now) => {
      rang.push(now);
      await during.ring?.();
    },
    runCompaction: async (_character, reason) => {
      compactions.push(reason);
      return compacted;
    },
    runDeepArchive: async (character) => {
      archives.push(character);
      return archived;
    },
  };
  const service = new AutonomyService(executor, () => clock.now);
  const dataDir = join(await mkdtemp(testTmp("shore-autonomy-service-")), "ada");
  const restart = async (): Promise<void> => {
    await service.register({
      character: "ada",
      data_dir: dataDir,
      config: { compactionEnabled: compaction, minTurns, maxTurns, idleTriggerSecs: idleCompactionSecs, archiveAfterSecs, maxContextTokens },
    });
  };
  await restart();
  return { service, dataDir, rang, compactions, archives, clock, during, restart };
}

async function loadedConfig(): Promise<LoadedConfig> {
  const root = await mkdtemp(testTmp("shore-autonomy-bridge-"));
  return {
    app: defaultAppConfig(), models: emptyCatalog(), providers: ProviderRegistry.empty(), rawTable: undefined,
    dirs: { config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache"), runtime: join(root, "runtime") },
  };
}

test("each look rings the character's alarms at the time it is, even while a reply is being written, and idle work waits for the reply", async () => {
  const { service, rang, archives, clock } = await world({ archiveAfterSecs: 3600 });
  const done = service.beginForeground("ada");
  clock.now = T0 + HOUR;
  await service.runDue();
  expect([rang, archives]).toEqual([[T0 + HOUR], []]);
  done();
  await service.runDue();
  expect([rang, archives]).toEqual([[T0 + HOUR, T0 + HOUR], ["ada"]]);
});

test("while Shore is stopped no alarm rings and nothing idle is compacted, and what waited runs once it is resumed", async () => {
  const { service, rang, compactions, clock } = await world({ idleCompactionSecs: 60 });
  let stopped = true;
  service.pauseWhile(() => stopped);
  service.onUserMessage("ada", 3, localWallClock(T0));
  clock.now += 2 * MINUTE;
  await service.runDue();
  await service.tick();
  expect([rang, compactions]).toEqual([[], []]);

  stopped = false;
  await service.runDue();
  expect([rang, compactions]).toEqual([[T0 + 2 * MINUTE], ["idle"]]);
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

test("a long-idle conversation is archived once, and again only after the user has written since", async () => {
  const { service, archives, clock } = await world({ archiveAfterSecs: 3600, archived: { turnCount: 0 } });
  clock.now = T0 + HOUR;
  await service.runDue();
  expect(archives).toEqual(["ada"]);
  clock.now = T0 + 3 * HOUR;
  await service.runDue();
  expect(archives).toEqual(["ada"]);
  service.onUserMessage("ada", 1, clock.now);
  clock.now = T0 + 4 * HOUR;
  await service.runDue();
  expect(archives).toEqual(["ada", "ada"]);
});

test("an archive that fails, or says it isn't done, is tried again at the next look", async () => {
  for (const archived of [{ failed: "busy" }, { deepArchiveDone: false }]) {
    const { service, archives, clock } = await world({ archiveAfterSecs: 60, archived });
    clock.now = T0 + MINUTE;
    await service.runDue();
    clock.now = T0 + 3 * MINUTE;
    await service.runDue();
    expect(archives, JSON.stringify(archived)).toEqual(["ada", "ada"]);
  }
});

test("an archive the look decided on is let go when, while an alarm rang, archiving was turned off or the user wrote", async () => {
  const config = { compactionEnabled: true, minTurns: 0, maxTurns: 0, idleTriggerSecs: 0, archiveAfterSecs: 0, maxContextTokens: 0 };
  const turnedOff = await world({ archiveAfterSecs: 3600 });
  turnedOff.clock.now = T0 + HOUR;
  turnedOff.during.ring = () => { turnedOff.service.setRunnerConfig("ada", config); };
  await turnedOff.service.runDue();
  expect(turnedOff.archives).toEqual([]);

  const wrote = await world({ archiveAfterSecs: 3600 });
  wrote.clock.now = T0 + HOUR;
  wrote.during.ring = () => { wrote.service.onUserMessage("ada", 1, wrote.clock.now); };
  await wrote.service.runDue();
  expect(wrote.archives).toEqual([]);
});

test("each look puts the character's keepalive schedule in its saved state, and nothing is saved before there is one", async () => {
  const { service, dataDir } = await world();
  await service.runDue();
  expect(readDocument(join(dataDir, STATE_FILENAME))).toBeUndefined();
  const schedule = { model: "claude-fixture", interval: 4 * MINUTE, last_warm_at: T0, last_active_at: T0 - MINUTE };
  service.attachKeepalive(keepaliveFrom(() => schedule));
  await service.runDue();
  expect(savedState(dataDir)?.keepalive).toEqual({ model: "claude-fixture", intervalMs: 4 * MINUTE, lastWarmAt: T0, lastActiveAt: T0 - MINUTE });
  expect(service.keepaliveHalts("ada")).toEqual([]);
});

test("a character let go has its keepalive saved and is forgotten, and news of the user for a character Shore doesn't have is let go", async () => {
  const { service, dataDir } = await world();
  const schedule = { model: "claude-fixture", interval: 4 * MINUTE, last_warm_at: T0, last_active_at: T0 - MINUTE };
  service.attachKeepalive(keepaliveFrom(() => schedule));
  await service.unregister("nobody");
  service.onUserMessage("nobody", 1, T0);
  service.onUserActivityElsewhere("nobody", T0);
  service.onAssistantMessage("nobody", 1);
  expect(service.activityStats("nobody", T0)).toBeUndefined();
  await service.unregister("ada");
  expect(service.characters()).toEqual([]);
  expect(service.runnerFor("ada")).toBeUndefined();
  expect(savedState(dataDir)?.keepalive?.model).toBe("claude-fixture");
});

test("shutting down saves every character's keepalive", async () => {
  const { service, dataDir } = await world();
  service.attachKeepalive(keepaliveFrom(() => ({ model: "claude-fixture", interval: 4 * MINUTE, last_warm_at: T0, last_active_at: T0 })));
  await service.shutdown();
  expect(savedState(dataDir)?.keepalive?.model).toBe("claude-fixture");
});

test("the user's messages, here and in other threads, are counted in the character's activity", async () => {
  const { service } = await world();
  service.backfillActivity("ada", [localWallClock(T0 - HOUR)]);
  service.onUserMessage("ada", 1, localWallClock(T0));
  service.onUserActivityElsewhere("ada", localWallClock(T0 + MINUTE));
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

test("an idle compaction waits for a turn to compact and counts the idle time from the user's last message", async () => {
  const { service, compactions, clock } = await world({ idleCompactionSecs: 60, minTurns: 1 });
  clock.now = T0 + 60_000;
  await service.runDue();
  expect(compactions).toEqual([]);
  service.onUserMessage("ada", 1, clock.now);
  clock.now = T0 + 119_000;
  await service.runDue();
  expect(compactions).toEqual([]);
  clock.now = T0 + 120_000;
  await service.runDue();
  expect(compactions).toEqual(["idle"]);
});


test("a compaction asked for because the conversation was full stops holding back the idle one once the user writes again", async () => {
  const { service, compactions, clock } = await world({ idleCompactionSecs: 60 });
  expect(service.shouldCompactNow("ada", 0, 0, true)).toBe(true);
  service.onUserMessage("ada", 1, T0);
  clock.now = T0 + 60_000;
  await service.runDue();
  expect(compactions).toEqual(["idle"]);
});


test("nothing is archived while a reply is being written, and the archive waits for it to finish", async () => {
  const { service, archives, clock } = await world({ archiveAfterSecs: 3600 });
  const done = service.beginForeground("ada");
  clock.now = T0 + HOUR;
  await service.runDue();
  expect(archives).toEqual([]);
  done();
  await service.runDue();
  expect(archives).toEqual(["ada"]);
});


test("registering a character again saves its keepalive schedule first and hands it back to keepalive", async () => {
  const { service, dataDir } = await world();
  const schedule = { model: "claude-fixture", interval: 4 * MINUTE, last_warm_at: T0, last_active_at: T0 - MINUTE };
  const restored: unknown[][] = [];
  service.attachKeepalive({
    onEvent: () => {},
    scheduleFor: (character: string) => character === "ada" ? schedule : undefined,
    restore: (...told: unknown[]) => { restored.push(told); },
    haltsFor: () => [],
  } as unknown as KeepaliveService);

  await service.register({
    character: "ada",
    data_dir: dataDir,
    config: { compactionEnabled: true, minTurns: 0, maxTurns: 0, idleTriggerSecs: 0, archiveAfterSecs: 0, maxContextTokens: 0 },
  });

  expect(restored).toEqual([["ada", schedule]]);
});


test("an idle conversation is compacted and then archived, and neither happens with compaction off", async () => {
  {
    const { service, compactions, archives, clock } = await world({ idleCompactionSecs: 60, archiveAfterSecs: 3600, minTurns: 1 });
    service.onAssistantMessage("ada", 1);
    clock.now = T0 + 59_000;
    await service.runDue();
    expect([compactions, archives]).toEqual([[], []]);
    clock.now = T0 + 60_000;
    await service.runDue();
    expect([compactions, archives]).toEqual([["idle"], []]);
    service.onCompactionComplete("ada", 0);
    clock.now = T0 + HOUR + 59_000;
    await service.runDue();
    expect([compactions, archives]).toEqual([["idle"], []]);
    clock.now = T0 + HOUR + 60_000;
    await service.runDue();
    expect([compactions, archives]).toEqual([["idle"], ["ada"]]);
  }

  const off = await world({ idleCompactionSecs: 60, archiveAfterSecs: 3600, minTurns: 1, compaction: false });
  off.service.onAssistantMessage("ada", 1);
  off.clock.now = T0 + 60_000;
  await off.service.runDue();
  off.clock.now = T0 + HOUR;
  await off.service.runDue();
  expect([off.compactions, off.archives]).toEqual([[], []]);
});


test("a conversation being compacted because it is full is not compacted for being idle until that is over", async () => {
  const { service, compactions, clock } = await world({ idleCompactionSecs: 60 });
  expect(service.shouldCompactNow("ada", 0, 0, true)).toBe(true);
  clock.now = T0 + 60_000;
  await service.runDue();
  expect(compactions).toEqual([]);

  service.onCompactionComplete("ada", 0);
  clock.now = T0 + 119_000;
  await service.runDue();
  expect(compactions).toEqual([]);
  clock.now = T0 + 120_000;
  await service.runDue();
  expect(compactions).toEqual(["idle"]);
});


test("an idle compaction that fails, even one that reports a turn count, is tried again once the conversation has been idle that long again", async () => {
  const { service, compactions, clock } = await world({ idleCompactionSecs: 60, minTurns: 2, compacted: { failed: "busy", turnCount: 0 } });
  service.onAssistantMessage("ada", 2);
  clock.now = T0 + 60_000;
  await service.runDue();
  expect(compactions).toEqual(["idle"]);
  clock.now = T0 + 119_000;
  await service.runDue();
  expect(compactions).toEqual(["idle"]);
  clock.now = T0 + 120_000;
  await service.runDue();
  expect(compactions).toEqual(["idle", "idle"]);
});


test("a compaction a turn asked for holds the idle one back until it fails, and the idle one then waits from the failure", async () => {
  const { service, compactions, clock } = await world({ idleCompactionSecs: 60, minTurns: 1 });
  service.onAssistantMessage("ada", 1);
  expect(service.shouldCompactNow("ada", 1, 0, true)).toBe(true);
  clock.now = T0 + 60_000;
  await service.runDue();
  expect(compactions).toEqual([]);
  service.onCompactionFailed("ada");
  clock.now = T0 + 119_000;
  await service.runDue();
  expect(compactions).toEqual([]);
  clock.now = T0 + 120_000;
  await service.runDue();
  expect(compactions).toEqual(["idle"]);
});


test("a turn's compaction failing is passed on to the wake runner once the character is registered", async () => {
  const failed: string[] = [];
  const registered = Promise.withResolvers<void>();
  const service = {
    register: async () => { await registered.promise; },
    onCompactionFailed: (character: string) => { failed.push(character); },
  } as unknown as AutonomyService;
  const bridge = new TurnAutonomyBridge(service);
  bridge.onCompactionFailed("ada");
  await bridge.settled("ada");
  expect(failed).toEqual([]);
  expect(bridge.ensureState("ada", await loadedConfig())).toBe(true);
  bridge.onCompactionFailed("ada");
  expect(failed).toEqual([]);
  registered.resolve();
  await bridge.settled("ada");
  expect(failed).toEqual(["ada"]);
});


test("an idle compaction that archives counts only the turns it kept toward the next one", async () => {
  const { service, compactions, clock } = await world({ idleCompactionSecs: 60, minTurns: 1, compacted: { turnCount: 0 } });
  service.onAssistantMessage("ada", 2);
  clock.now = T0 + 60_000;
  await service.runDue();
  clock.now = T0 + 180_000;
  await service.runDue();
  expect(compactions).toEqual(["idle"]);
});


test("a turn asks for a compaction once its turns or its context reach their limits, never under the least turns, and never with compaction off", async () => {
  const limited = (await world({ minTurns: 3, maxTurns: 5, maxContextTokens: 1000 })).service;
  expect(limited.shouldCompactNow("ada", 2, 5000, false)).toBe(false);
  expect(limited.shouldCompactNow("ada", 4, 999, false)).toBe(false);
  expect(limited.shouldCompactNow("ada", 3, 1000, false)).toBe(true);
  expect(limited.shouldCompactNow("ada", 5, 0, false)).toBe(true);

  expect((await world()).service.shouldCompactNow("ada", 0, 0, false)).toBe(false);
  expect((await world({ maxTurns: 1 })).service.shouldCompactNow("ada", 1, 0, false)).toBe(true);
  expect((await world({ maxContextTokens: 1 })).service.shouldCompactNow("ada", 0, 1, false)).toBe(true);
  expect((await world({ compaction: false, maxTurns: 1 })).service.shouldCompactNow("ada", 1, 0, true)).toBe(false);
  expect((await world()).service.shouldCompactNow("nobody", 1, 0, true)).toBeUndefined();
});


test("each change to any part of the keepalive schedule is saved, its going away is saved too, and what was saved is handed back whole", async () => {
  const { service, dataDir, restart } = await world();
  let schedule: Required<KeepaliveSnapshot> | undefined = { model: "claude-fixture", identity: "acct", interval: 4 * MINUTE, last_warm_at: T0, last_active_at: T0 - MINUTE, pings_sent: 1, max_pings: 3 };
  const restored: unknown[][] = [];
  service.attachKeepalive(keepaliveFrom(() => schedule, restored));
  const persisted = (from: Required<KeepaliveSnapshot>) => ({ model: from.model, identity: from.identity, intervalMs: from.interval, lastWarmAt: from.last_warm_at, lastActiveAt: from.last_active_at, pingsSent: from.pings_sent, maxPings: from.max_pings });

  await service.runDue();
  expect(savedState(dataDir)?.keepalive).toEqual(persisted(schedule));
  const changes: Partial<Required<KeepaliveSnapshot>>[] = [{ model: "claude-other" }, { identity: "acct-2" }, { interval: 5 * MINUTE }, { last_warm_at: T0 + MINUTE }, { last_active_at: T0 }, { pings_sent: 2 }, { max_pings: 4 }];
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


test("a conversation is archived once it has been idle as long as asked, however short that is", async () => {
  const { service, archives, clock } = await world({ archiveAfterSecs: 1 });
  clock.now = T0 + 999;
  await service.runDue();
  expect(archives).toEqual([]);
  clock.now = T0 + 1000;
  await service.runDue();
  expect(archives).toEqual(["ada"]);
});


test("two replies written at once hold the archive back until both are done, however often one says it is done", async () => {
  const { service, archives, clock } = await world({ archiveAfterSecs: 3600 });
  const first = service.beginForeground("ada");
  const second = service.beginForeground("ada");
  clock.now = T0 + HOUR;
  first();
  first();
  await service.runDue();
  expect(archives).toEqual([]);
  second();
  await service.runDue();
  expect(archives).toEqual(["ada"]);
});


test("the turn bridge passes on, once the character is registered, the user's history read in its own zone and a compaction completing, and forgetting a character starts it over", async () => {
  const told: unknown[][] = [];
  const service = {
    register: async () => {},
    backfillActivity: (...args: unknown[]) => { told.push(["backfill", ...args]); },
    onCompactionComplete: (...args: unknown[]) => { told.push(["compacted", ...args]); },
    shouldCompactNow: () => undefined,
  } as unknown as AutonomyService;
  const zone = localWallClock(T0, "Asia/Tokyo") === localWallClock(T0) ? "UTC" : "Asia/Tokyo";
  const bridge = new TurnAutonomyBridge(service, () => T0, zone);
  const config = await loadedConfig();
  expect(bridge.ensureState("ada", config)).toBe(true);
  expect(bridge.needsActivityBackfill("ada")).toBe(true);
  bridge.backfillActivity("ada", [new Date(T0 - HOUR), new Date(T0)]);
  expect(bridge.needsActivityBackfill("ada")).toBe(false);
  bridge.onCompactionComplete("ada", 4);
  await bridge.settled("ada");
  expect(told).toEqual([["backfill", "ada", [localWallClock(T0 - HOUR, zone), localWallClock(T0, zone)]], ["compacted", "ada", 4]]);
  expect(bridge.shouldCompactNow("ada", 1, 0, true)).toBe(false);

  expect(bridge.ensureState("ada", config)).toBe(false);
  bridge.forget("ada");
  expect(bridge.needsActivityBackfill("ada")).toBe(true);
  expect(bridge.ensureState("ada", config)).toBe(true);
});


test("the idle time before a compaction counts from the character's last reply as well as the user's last message", async () => {
  const { service, compactions, clock } = await world({ idleCompactionSecs: 60, minTurns: 1 });
  clock.now = T0 + 30_000;
  service.onAssistantMessage("ada", 1);
  clock.now = T0 + 89_000;
  await service.runDue();
  expect(compactions).toEqual([]);
  clock.now = T0 + 90_000;
  await service.runDue();
  expect(compactions).toEqual(["idle"]);
});


const savedState = (dataDir: string) => decodeState(readDocument(join(dataDir, STATE_FILENAME)) ?? "");

function keepaliveFrom(schedule: () => KeepaliveSnapshot | undefined, restored: unknown[][] = []): KeepaliveService {
  return {
    onEvent: () => {},
    scheduleFor: (character: string) => character === "ada" ? schedule() : undefined,
    restore: (...told: unknown[]) => { restored.push(told); },
    haltsFor: () => [],
  } as unknown as KeepaliveService;
}
