import { expect, spyOn, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";

import { localWallClock } from "../src/autonomy/activity.ts";
import type { AutonomyActionResult, AutonomyExecutor, OpenedSeal, TriggerFiring, WakeHooks, WakeResult, WakeRun } from "../src/autonomy/runner.ts";
import { TurnAutonomyBridge } from "../src/autonomy/registration.ts";
import { AutonomyService, startAutonomyTimer } from "../src/autonomy/service.ts";
import { ASKED_STATE } from "../src/autonomy/asked_wakes.ts";
import type { Ask, AskedWake, Words } from "../src/autonomy/asked_list.ts";
import { Texts } from "../src/texts/texts.ts";
import { decodeState, STATE_FILENAME } from "../src/autonomy/state_file.ts";
import { defaultAppConfig } from "../src/config/app.ts";
import type { LoadedConfig } from "../src/config/loader.ts";
import { emptyCatalog } from "../src/config/models.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { shoreLog } from "../src/log.ts";
import * as documents from "../src/storage/documents.ts";
import { readDocument, writeDocument } from "../src/storage/documents.ts";
import type { KeepaliveService } from "../src/cache/keepalive.ts";
import type { KeepaliveSnapshot } from "../src/cache/schedule.ts";
import { outcomeOf } from "./support/outcome.ts";
import { until } from "./support/until.ts";
import { testTmp } from "./support/tmp.ts";

const MINUTE = 60_000;
const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 9, 30, 12);

interface Ran {
  thread: string | undefined;
  fired: string[];
  limitMs: number;
}

interface World {
  service: AutonomyService;
  dataDir: string;
  ran: Ran[];
  compactions: string[];
  archives: string[];
  seals: OpenedSeal[];
  clock: { now: number };
  during: { run?: (wake: WakeRun, hooks: WakeHooks) => Promise<WakeResult> | WakeResult; look?: () => Promise<void> };
  woken: () => string[];
  restart: () => Promise<void>;
}

interface WorldOptions {
  idleCompactionSecs?: number;
  archiveAfterSecs?: number;
  compaction?: boolean;
  minTurns?: number;
  maxIdleWakes?: number;
  enabled?: boolean;
  archived?: AutonomyActionResult;
  compacted?: AutonomyActionResult;
  maxTurns?: number;
  maxContextTokens?: number;
}

async function world({ idleCompactionSecs = 0, archiveAfterSecs = 0, compaction = true, minTurns = 0, maxIdleWakes = 10, enabled = true, archived = { events: [] }, compacted = { events: [] }, maxTurns = 0, maxContextTokens = 0 }: WorldOptions = {}): Promise<World> {
  const clock = { now: T0 };
  const ran: Ran[] = [];
  const compactions: string[] = [];
  const archives: string[] = [];
  const seals: OpenedSeal[] = [];
  const during: World["during"] = {};
  const executor: AutonomyExecutor = {
    wakeThread: (_character, firing) => firing.thread ?? "main",
    runWake: async (_character, wake, hooks) => {
      ran.push({ thread: wake.thread, fired: wake.fired.map((firing) => firing.name), limitMs: wake.limitMs });
      return await during.run?.(wake, hooks) ?? { events: [] };
    },
    runCompaction: async (_character, reason) => {
      compactions.push(reason);
      return compacted;
    },
    runDeepArchive: async (character) => {
      archives.push(character);
      return archived;
    },
    openSeals: async () => {
      await during.look?.();
      return seals.splice(0);
    },
  };
  const service = new AutonomyService(executor, () => clock.now);
  const dataDir = join(await mkdtemp(testTmp("shore-autonomy-service-")), "ada");
  const restart = async (): Promise<void> => {
    await service.register({
      character: "ada",
      data_dir: dataDir,
      config: { autonomyEnabled: enabled, compactionEnabled: compaction, minTurns, maxTurns, idleTriggerSecs: idleCompactionSecs, archiveAfterSecs, maxContextTokens },
      dormancy: { maxIdleWakes, maxSilentMs: 4 * HOUR },
    });
  };
  await restart();
  const woken = (): string[] => service.log("ada", 20).filter((event) => event.kind === "tick_fired").map((event) => event.detail);
  return { service, dataDir, ran, compactions, archives, seals, clock, during, woken, restart };
}

const fired = (name: string, over: Partial<TriggerFiring> = {}): TriggerFiring => ({ name, reason: "the lamp is low", at: T0, ...over });

async function loadedConfig(): Promise<LoadedConfig> {
  const root = await mkdtemp(testTmp("shore-autonomy-bridge-"));
  return {
    app: defaultAppConfig(), models: emptyCatalog(), providers: ProviderRegistry.empty(), rawTable: undefined,
    dirs: { config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache"), runtime: join(root, "runtime") },
  };
}

test("when the user last wrote is taken from the history where nothing is on record, and never over what is", async () => {
  const { service } = await world();
  expect(service.status("ada")?.last_user_at).toBeUndefined();
  service.backfillActivity("ada", [], undefined);
  expect(service.status("ada")).toMatchObject({ state: "Active", wakes_without_user: 0, max_idle_wakes: 10, max_silent_ms: 4 * HOUR });
  expect(service.status("ada")?.last_user_at).toBeUndefined();

  service.backfillActivity("ada", [], T0 - 5 * HOUR);
  expect(service.status("ada")).toMatchObject({ last_user_at: T0 - 5 * HOUR, state: "Dormant" });
  service.backfillActivity("ada", [], T0 - HOUR);
  expect(service.status("ada")?.last_user_at).toBe(T0 - 5 * HOUR);
});

test("what came due together wakes the character once for each thread, home for a schedule that names none, each for the longest limit asked of it or 30 minutes", async () => {
  const { service, ran, woken } = await world();
  service.wakeFor("ada", fired("lamp"));
  service.wakeFor("ada", fired("song", { thread: "ring", limitMs: 10 * MINUTE }));
  service.wakeFor("ada", fired("tide", { limitMs: 5 * MINUTE }));
  service.wakeFor("ada", fired("verse", { thread: "ring", limitMs: 45 * MINUTE }));
  service.wakeFor("ada", fired("weeds", { thread: "garden", limitMs: 12 * MINUTE }));
  service.wakeFor("ada", fired("door", { thread: "main" }));
  await service.runDue();

  expect(ran).toEqual([
    { thread: "main", fired: ["lamp", "tide", "door"], limitMs: 1_800_000 },
    { thread: "ring", fired: ["song", "verse"], limitMs: 45 * MINUTE },
    { thread: "garden", fired: ["weeds"], limitMs: 12 * MINUTE },
  ]);
  expect(woken()).toEqual(['Woken in "main" by schedules "lamp", "tide", "door"', 'Woken in "ring" by schedules "song", "verse"', 'Woken in "garden" by schedule "weeds"']);
  await service.runDue();
  expect(ran).toHaveLength(3);
});

test("while Shore is stopped no wake runs, nor idle compaction or a seal's opening, and what was waiting runs once it is resumed", async () => {
  const { service, ran, compactions, seals, clock } = await world({ idleCompactionSecs: 60 });
  let stopped = true;
  service.pauseWhile(() => stopped);
  service.wakeFor("ada", fired("lamp"));
  seals.push({ thread: "letter", reason: "it is time" });
  service.onUserMessage("ada", 3, localWallClock(T0));
  clock.now += 2 * MINUTE;
  await service.runDue();
  await service.tick();
  expect([ran, compactions, seals.length]).toEqual([[], [], 1]);

  stopped = false;
  await service.runDue();
  expect(ran.map((wake) => [wake.thread, wake.fired])).toEqual([["main", ["lamp"]], ["letter", [""]]]);
  expect(compactions).toHaveLength(1);
});

test("a wake starts at its time though the user has just written, and runs on while they write", async () => {
  const { service, ran, during } = await world();
  during.run = () => {
    service.onUserMessage("ada", 1, T0);
    return { events: [] };
  };
  service.onUserMessage("ada", 1, T0);
  service.wakeFor("ada", fired("song", { thread: "ring" }));
  service.wakeFor("ada", fired("lamp"));
  await service.runDue();
  expect(ran.map((each) => each.thread)).toEqual(["ring", "main"]);
});

const calledOff = (w: World): string[] => w.service.log("ada", 20).filter((event) => event.kind === "wake").map((event) => event.detail);

test("a tick that fails says so to whoever asked for it, naming the character, and the next tick runs", async () => {
  const { service, ran, during } = await world();
  during.run = () => { throw new Error("the lamp went out"); };
  service.wakeFor("ada", fired("lamp"));
  expect(await outcomeOf(service.runDue())).toThrow("autonomy tick failed for ada: Error: the lamp went out");

  during.run = () => ({ events: [] });
  service.wakeFor("ada", fired("tide"));
  await service.runDue();
  expect(ran.map((wake) => wake.fired)).toEqual([["lamp"], ["tide"]]);
});

test("a tick in the background logs a failure and ends as usual", async () => {
  const { service, ran, during } = await world();
  const logged = spyOn(shoreLog, "error").mockImplementation(() => {});
  try {
    during.run = () => { throw new Error("the lamp went out"); };
    service.wakeFor("ada", fired("lamp"));
    await service.tick();
    expect(logged.mock.calls.map((call) => String(call[0]))).toEqual(["shore: autonomy tick failed for ada: Error: the lamp went out"]);
    expect(ran).toHaveLength(1);
  } finally {
    logged.mockRestore();
  }
});

test("a tick while a wake is still running leaves that character alone, and the next one after it picks up what waited", async () => {
  const { service, ran, during } = await world();
  const held = Promise.withResolvers<WakeResult>();
  let wakes = 0;
  during.run = async () => {
    wakes += 1;
    return wakes === 1 ? await held.promise : { events: [] };
  };
  service.wakeFor("ada", fired("lamp"));
  const first = service.runDue();
  await until(() => ran.length === 1, "the first wake starting");

  service.wakeFor("ada", fired("song", { thread: "ring" }));
  await service.runDue();
  expect(ran).toHaveLength(1);

  held.resolve({ events: [] });
  await first;
  await service.runDue();
  expect(ran.map((wake) => wake.fired)).toEqual([["lamp"], ["song"]]);
});

test("shutting down waits for a tick that is still running, and no tick runs after it", async () => {
  const { service, ran, during } = await world();
  const held = Promise.withResolvers<WakeResult>();
  during.run = async () => await held.promise;
  service.wakeFor("ada", fired("lamp"));
  const running = service.runDue();
  await until(() => ran.length === 1, "the wake starting");

  const closing = service.quiesce().then(() => "closed");
  expect(await Promise.race([closing, Bun.sleep(100).then(() => "waiting")])).toBe("waiting");
  held.resolve({ events: [] });
  await running;
  expect(await closing).toBe("closed");

  service.wakeFor("ada", fired("song", { thread: "ring" }));
  await service.runDue();
  expect(ran).toHaveLength(1);
});

test("each tick puts the character's keepalive schedule in its saved state", async () => {
  const { service, dataDir } = await world();
  const schedule = { model: "claude-fixture", interval: 4 * MINUTE, last_warm_at: T0, last_active_at: T0 - MINUTE };
  service.attachKeepalive({
    onEvent: () => {},
    scheduleFor: (character: string) => character === "ada" ? schedule : undefined,
    restore: () => {},
    haltsFor: () => [],
  } as unknown as KeepaliveService);

  await service.runDue();

  expect(decodeState(readDocument(join(dataDir, STATE_FILENAME)) ?? "")?.keepalive).toEqual({ model: "claude-fixture", intervalMs: 4 * MINUTE, lastWarmAt: T0, lastActiveAt: T0 - MINUTE });
});

test("a character's state is saved once the user is heard from, here or in another thread, and not before", async () => {
  const { service, dataDir, clock } = await world();
  const saved = () => decodeState(readDocument(join(dataDir, STATE_FILENAME)) ?? "");
  await service.runDue();
  expect(readDocument(join(dataDir, STATE_FILENAME))).toBeUndefined();
  clock.now = T0 + MINUTE;
  service.onUserActivityElsewhere("ada", clock.now);
  await service.runDue();
  expect(saved()).toMatchObject({ lastUserAt: T0 + MINUTE });
  clock.now = T0 + 2 * MINUTE;
  service.onUserMessage("ada", 1, clock.now);
  await service.runDue();
  expect(saved()?.lastUserAt).toBe(T0 + 2 * MINUTE);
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

test("a long-idle conversation is archived once, with what the archive reported, and again only after the user has written since", async () => {
  const { service, archives, clock } = await world({ archiveAfterSecs: 3600, archived: { turnCount: 0, events: [{ kind: "wake", detail: "Archived after an idle hour" }] } });
  clock.now = T0 + HOUR;
  await service.runDue();
  expect(archives).toEqual(["ada"]);
  expect(service.log("ada", 20).map((event) => event.detail)).toContain("Archived after an idle hour");
  clock.now = T0 + 3 * HOUR;
  await service.runDue();
  expect(archives).toEqual(["ada"]);
  service.onUserMessage("ada", 1, clock.now);
  clock.now = T0 + 4 * HOUR;
  await service.runDue();
  expect(archives).toEqual(["ada", "ada"]);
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

test("a running wake hears that the user wrote to the character, in their home thread or another, once however often they write while it runs", async () => {
  const { service, during } = await world();
  const heard: string[][] = [];
  during.run = (_wake, hooks) => {
    service.onUserMessage("ada", 1, T0);
    service.onUserActivityElsewhere("ada", T0);
    heard.push(hooks.news().map((item) => item.kind));
    service.onUserActivityElsewhere("ada", T0);
    heard.push(hooks.news().map((item) => item.kind));
    return { events: [] };
  };
  service.wakeFor("ada", fired("lamp"));
  await service.runDue();
  during.run = (_wake, hooks) => {
    service.onUserActivityElsewhere("ada", T0);
    heard.push(hooks.news().map((item) => item.kind));
    return { events: [] };
  };
  service.wakeFor("ada", fired("song", { thread: "ring" }));
  await service.runDue();
  expect(heard).toEqual([["user_wrote"], [], ["user_wrote"]]);
});

test("stopping the wake of a character Shore doesn't know stops nothing", async () => {
  const { service } = await world();
  expect([service.stopWake("nobody"), service.stopWake("ada")]).toEqual([false, false]);
});

test("a running wake she asked for hears when the user writes to the character", async () => {
  const { service, during } = await world();
  const heard: string[][] = [];
  during.run = (_wake, hooks) => {
    service.onUserMessage("ada", 1, T0);
    heard.push(hooks.news().map((item) => item.kind));
    return { events: [] };
  };
  service.requestWake("ada", { text: "Look in.", thread: "main", from: "main", fromWake: false, limitMs: MINUTE }, { texts: new Texts(), user: "User", clock: () => "", length: () => "" });
  await service.runDue();
  expect(heard).toEqual([["user_wrote"]]);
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
    config: { autonomyEnabled: true, compactionEnabled: true, minTurns: 0, maxTurns: 0, idleTriggerSecs: 0, archiveAfterSecs: 0, maxContextTokens: 0 },
    dormancy: { maxIdleWakes: 10, maxSilentMs: 4 * HOUR },
  });

  expect(restored).toEqual([["ada", schedule]]);
});

test("while a wake runs, the character counts as having one more wake without the user, on record before the wake does anything", async () => {
  const { service, dataDir, during } = await world();
  const seen: unknown[] = [];
  during.run = (wake) => {
    seen.push(service.runningWake("ada"), service.runningWakes(), service.status("ada")?.wakes_without_user);
    seen.push(decodeState(readDocument(join(dataDir, STATE_FILENAME)) ?? "")?.wakesWithoutUser, wake.thread);
    return { events: [] };
  };
  expect(service.runningWake("ada")).toBeUndefined();
  service.wakeFor("ada", fired("song", { thread: "ring" }));
  await service.runDue();
  expect(seen).toEqual([{ startedAt: T0, thread: "ring", news: [], firings: [fired("song", { thread: "ring" })], userTold: false, stop: expect.any(AbortController) as AbortController }, [{ character: "ada", startedAt: T0 }], 1, 1, "ring"]);
  expect([service.runningWake("ada"), service.runningWakes()]).toEqual([undefined, []]);
});

test("a character's dormancy is kept across a restart, along with the wakes counted without the user, and going dormant is logged once", async () => {
  const { service, ran, restart } = await world({ maxIdleWakes: 3 });
  service.wakeFor("ada", fired("lamp"));
  await service.runDue();
  service.wakeFor("ada", fired("tide"));
  await service.runDue();
  await restart();
  expect(service.status("ada")).toMatchObject({ state: "Active", wakes_without_user: 2 });
  service.wakeFor("ada", fired("ferry"));
  await service.runDue();
  expect(service.status("ada")).toMatchObject({ state: "Dormant", wakes_without_user: 3 });

  service.wakeFor("ada", fired("bell"));
  await service.runDue();
  await restart();
  service.wakeFor("ada", fired("gong"));
  await service.runDue();
  expect(service.status("ada")?.state).toBe("Dormant");
  expect(ran.map((each) => each.fired)).toEqual([["lamp"], ["tide"], ["ferry"]]);
  expect(service.log("ada", 20).filter((event) => event.kind === "dormant").map((event) => event.detail)).toEqual(["Went dormant (wakes without the user: 3)"]);
});

test("a dormant character is woken by nothing but a seal coming off, and what came due meanwhile is not made up", async () => {
  const { service, ran, seals, clock, woken } = await world({ maxIdleWakes: 2 });
  service.wakeFor("ada", fired("lamp"));
  await service.runDue();
  service.wakeFor("ada", fired("tide"));
  await service.runDue();
  expect(service.status("ada")).toMatchObject({ state: "Dormant", wakes_without_user: 2 });

  service.wakeFor("ada", fired("ferry"));
  seals.push({ thread: "gift", reason: "It is open." });
  await service.runDue();
  expect(ran.map((each) => [each.thread, each.fired])).toEqual([["main", ["lamp"]], ["main", ["tide"]], ["gift", [""]]]);
  expect(woken().at(-1)).toBe('Woken in "gift" by its seal coming off');
  expect(service.log("ada", 20).filter((event) => event.kind === "dormant").map((event) => event.detail)).toEqual(["Went dormant (wakes without the user: 2)"]);

  clock.now = T0 + HOUR;
  service.onUserMessage("ada", 1, clock.now);
  expect(service.status("ada")).toMatchObject({ state: "Active", wakes_without_user: 0 });
  await service.runDue();
  expect(ran).toHaveLength(3);
});

test("a wake started by hand runs in home unless the character is dormant, and making it dormant or active starts none", async () => {
  const { service, ran, woken } = await world();
  expect(service.wakeNow("ada")).toBe(false);
  await service.runDue();
  expect(ran).toEqual([{ thread: "main", fired: [""], limitMs: 30 * MINUTE }]);
  expect(woken()).toEqual(['Woken in "main" by a start by hand']);

  expect(service.forceDormancy("ada", "dormant")).toBe(true);
  expect(service.status("ada")?.state).toBe("Dormant");
  expect(service.wakeNow("ada")).toBe(true);
  await service.runDue();
  expect(ran).toHaveLength(1);

  expect(service.forceDormancy("ada", "active")).toBe(true);
  expect(service.status("ada")).toMatchObject({ state: "Active", wakes_without_user: 0, last_user_at: T0 });
  await service.runDue();
  expect(ran).toHaveLength(1);

  expect(service.wakeNow("nobody")).toBeUndefined();
  expect(service.forceDormancy("nobody", "active")).toBe(false);
});

test("the log says what woke the character: schedules by name, and a wake it asked for, which starts on its own, by the thread it was asked from", async () => {
  const { service, woken } = await world();
  service.wakeFor("ada", fired("song", { thread: "ring" }));
  service.requestWake("ada", asked("ring"), WORDS);
  await service.runDue();
  expect(woken()).toEqual(['Woken in "ring" by schedule "song"', 'Woken in "ring" by a hand-off from "main"']);
});

const WORDS: Words = { texts: new Texts(), user: "User", clock: (instant) => new Date(instant).toISOString(), length: (ms) => `${String(ms / MINUTE)} minutes` };

const asked = (thread: string, over: Partial<Ask> = {}): Ask => ({ text: `Back to ${thread}.`, from: "main", thread, fromWake: false, limitMs: 30 * MINUTE, ...over });

const waitingAs = (number: number, thread: string, over: Partial<AskedWake> = {}): AskedWake => ({ number, text: `Back to ${thread}.`, thread, from: "main", askedAt: T0, fromWake: false, limitMs: 30 * MINUTE, ...over });

test("a wake asked for at a time starts then and not before, a schedule for its thread meanwhile wakes the character on its own, and one asked for without a time starts at once", async () => {
  const { service, ran, clock } = await world();
  expect(service.requestWake("ada", asked("ring", { at: T0 + HOUR }), WORDS)).toHaveProperty("wake.number", 1);
  expect(service.requestWake("ada", asked("garden"), WORDS)).toHaveProperty("wake.number", 2);
  service.wakeFor("ada", fired("song", { thread: "ring" }));
  await service.runDue();
  expect(ran.map((wake) => [wake.thread, wake.fired])).toEqual([["ring", ["song"]], ["garden", [""]]]);
  expect(service.askedWakes("ada").map((wake) => [wake.number, wake.thread, wake.at])).toEqual([[1, "ring", T0 + HOUR]]);

  clock.now = T0 + HOUR - 1;
  await service.runDue();
  expect(ran).toHaveLength(2);
  clock.now = T0 + HOUR;
  await service.runDue();
  expect(ran.at(-1)).toEqual({ thread: "ring", fired: [""], limitMs: 30 * MINUTE });
  expect(service.askedWakes("ada")).toEqual([]);
  expect(service.askedWakes("nobody")).toEqual([]);
});

test("a wake asked for that hasn't started is kept across a restart, with a time or without, and one that has started isn't run again", async () => {
  const { service, ran, clock, restart } = await world();
  service.requestWake("ada", asked("ring", { at: T0 + HOUR, limitMs: 45 * MINUTE }), WORDS);
  service.requestWake("ada", asked("garden"), WORDS);
  await restart();
  expect(service.askedWakes("ada")).toEqual([waitingAs(1, "ring", { at: T0 + HOUR, limitMs: 45 * MINUTE }), waitingAs(2, "garden")]);
  await service.runDue();
  expect(ran).toEqual([{ thread: "garden", fired: [""], limitMs: 30 * MINUTE }]);

  await restart();
  await service.runDue();
  expect(ran).toHaveLength(1);

  clock.now = T0 + 2 * HOUR;
  await restart();
  await service.runDue();
  expect(ran.at(-1)).toEqual({ thread: "ring", fired: [""], limitMs: 45 * MINUTE });
  await restart();
  await service.runDue();
  expect(ran).toHaveLength(2);
  expect(service.askedWakes("ada")).toEqual([]);
});

test("a wake asked for from a wake at a time is kept while the character is dormant before then and dropped if it is dormant at that time, and none is asked for while wakes are off", async () => {
  const { service, ran, clock, restart } = await world();
  service.requestWake("ada", asked("ring", { at: T0 + HOUR, fromWake: true }), WORDS);
  service.requestWake("ada", asked("garden", { at: T0 + 2 * HOUR, fromWake: true }), WORDS);
  expect(service.forceDormancy("ada", "dormant")).toBe(true);
  await service.runDue();
  expect(service.askedWakes("ada").map((wake) => wake.thread)).toEqual(["ring", "garden"]);

  service.forceDormancy("ada", "active");
  clock.now = T0 + HOUR;
  await service.runDue();
  expect(ran.map((wake) => wake.thread)).toEqual(["ring"]);

  service.forceDormancy("ada", "dormant");
  clock.now = T0 + 2 * HOUR;
  await service.runDue();
  service.forceDormancy("ada", "active");
  await restart();
  await service.runDue();
  expect(ran.map((wake) => wake.thread)).toEqual(["ring"]);
  expect(service.askedWakes("ada")).toEqual([]);

  const off = await world({ enabled: false });
  expect(off.service.requestWake("ada", asked("ring", { at: T0 + HOUR }), WORDS)).toEqual({ refused: "User has your wakes switched off, so nothing would wake you" });
  expect(off.service.askedWakes("ada")).toEqual([]);
});

async function behindLamp(meanwhile: (service: AutonomyService) => unknown): Promise<{ answer: unknown; reasons: string[][]; w: World }> {
  const w = await world();
  const reasons: string[][] = [];
  let answer: unknown;
  w.service.wakeFor("ada", fired("lamp"));
  w.service.requestWake("ada", asked("garden", { text: "First." }), WORDS);
  w.during.run = (wake) => {
    reasons.push(wake.fired.map((firing) => firing.reason));
    if (wake.thread === "main") answer = meanwhile(w.service);
    return { events: [] };
  };
  await w.service.runDue();
  return { answer, reasons, w };
}

test("a wake asked for that has come due behind another thread's wake waits until it starts, a second one asked for there meanwhile waits beside it, and one called off by its number doesn't start", async () => {
  const second = await behindLamp((service) => service.requestWake("ada", asked("garden", { text: "Second." }), WORDS));
  expect(second.answer).toHaveProperty("wake.number", 2);
  await second.w.service.runDue();
  expect(second.reasons).toEqual([["the lamp is low"], ["First."], ["Second."]]);

  const taken = await behindLamp((service) => service.callOffWake("ada", 1, "main", WORDS));
  expect(taken.answer).toHaveProperty("wake", waitingAs(1, "garden", { text: "First." }));
  await taken.w.restart();
  await taken.w.service.runDue();
  expect([taken.reasons, taken.w.service.askedWakes("ada")]).toEqual([[["the lamp is low"]], []]);
});

test("a wake called off and asked for again in the millisecond the first was asked for doesn't start, while the new one and what waits for that thread and others still does", async () => {
  const w = await world();
  const reasons: string[][] = [];
  w.during.run = (wake) => {
    reasons.push([wake.thread, ...wake.fired.map((firing) => firing.reason)]);
    return { events: [] };
  };
  w.service.requestWake("ada", asked("garden"), WORDS);
  w.service.requestWake("ada", asked("ring", { text: "First." }), WORDS);
  w.service.wakeFor("ada", fired("song", { thread: "ring" }));
  w.service.callOffWake("ada", 2, "main", WORDS);
  w.service.requestWake("ada", asked("ring", { text: "Second." }), WORDS);
  await w.service.runDue();
  expect(reasons).toEqual([["ring", "the lamp is low"], ["garden", "Back to garden."], ["ring", "Second."]]);
});

test("a wake asked for is called off by its number from any thread, stays off across a restart, and the log says so, while one that has started, or a number nothing waits under, has nothing to call off", async () => {
  const w = await world();
  w.service.requestWake("ada", asked("ring", { at: T0 + HOUR }), WORDS);
  w.service.requestWake("ada", asked("garden", { at: T0 + HOUR }), WORDS);
  expect(w.service.callOffWake("ada", 1, "study", WORDS)).toHaveProperty("wake", waitingAs(1, "ring", { at: T0 + HOUR }));
  expect(w.service.callOffWake("ada", 1, "study", WORDS)).toEqual({ refused: "you have no wake 1 waiting; `shore self schedules` lists the ones that are" });
  expect(w.service.callOffWake("ada", 7, "study", WORDS)).toHaveProperty("refused");
  expect(calledOff(w)).toEqual(['Wake 1 called off from "study": Back to ring.']);
  await w.restart();
  expect(w.service.askedWakes("ada").map((wake) => [wake.number, wake.thread])).toEqual([[2, "garden"]]);
  expect(w.service.requestWake("ada", asked("ring", { text: "Sooner.", at: T0 + MINUTE }), WORDS)).toHaveProperty("wake.number", 3);

  w.clock.now = T0 + HOUR;
  await w.service.runDue();
  await w.service.runDue();
  expect(w.ran.map((wake) => wake.thread)).toEqual(["ring", "garden"]);
  expect(w.service.callOffWake("ada", 2, "study", WORDS)).toHaveProperty("refused");
});

test("a wake asked for still runs when Shore can't save it, the failure is logged, and the character's later wakes go on", async () => {
  const { service, ran, dataDir } = await world();
  const write = documents.writeDocument;
  const failing = spyOn(documents, "writeDocument").mockImplementation((path, content) => {
    if (path === join(dataDir, ASKED_STATE)) throw new Error("disk full");
    write(path, content);
  });
  const errors = spyOn(shoreLog, "error").mockImplementation(() => {});
  try {
    expect(service.requestWake("ada", asked("ring"), WORDS)).toHaveProperty("wake.number", 1);
    await service.runDue();
    service.wakeFor("ada", fired("song", { thread: "ring" }));
    await service.runDue();
    expect(ran.map((wake) => [wake.thread, wake.fired])).toEqual([["ring", [""]], ["ring", ["song"]]]);
    expect(service.runningWake("ada")).toBeUndefined();
    expect(new Set(errors.mock.calls.map((call) => String(call[0])))).toEqual(new Set([`shore: could not save the wakes asked for at ${dataDir}: Error: disk full`]));
  } finally {
    failing.mockRestore();
    errors.mockRestore();
  }
});

test("wakes asked for are read back from what Shore saved, numbered in the order they were asked when saved before they had numbers, leaving out an entry it can't make sense of, and none from a file it can't read", async () => {
  const { service, dataDir, restart } = await world();
  writeDocument(join(dataDir, ASKED_STATE), JSON.stringify([
    { thread: "garden", from: "main", reason: "r", at: T0 + MINUTE, startsAt: "soon", limitMs: "1h" },
    { thread: "ring", from: "main", reason: "r", at: T0, startsAt: T0 + HOUR, limitMs: MINUTE },
    null, 5, "ring",
    { from: "main", reason: "r", at: T0 },
    { thread: "a", reason: "r", at: T0 },
    { thread: "b", from: "main", at: T0 },
    { thread: "c", from: "main", reason: "r" },
    { thread: "d", from: "main", reason: "r", at: "2026-10-30" },
  ]));
  await restart();
  expect(service.askedWakes("ada")).toEqual([
    { number: 1, text: "r", thread: "ring", from: "main", askedAt: T0, at: T0 + HOUR, fromWake: false, limitMs: MINUTE },
    { number: 2, text: "r", thread: "garden", from: "main", askedAt: T0 + MINUTE, fromWake: false, limitMs: 30 * MINUTE },
  ]);
  const kept = waitingAs(4, "ring", { at: T0 + HOUR, schedule: "lamp", fromWake: true });
  writeDocument(join(dataDir, ASKED_STATE), JSON.stringify({ waiting: [kept, { ...kept, number: "5" }, { ...kept, fromWake: "no" }, { ...kept, limitMs: undefined }, null], news: [] }));
  await restart();
  expect(service.askedWakes("ada")).toEqual([kept]);
  const errors = spyOn(shoreLog, "error").mockImplementation(() => {});
  try {
    for (const unreadable of ["{", "{}"]) {
      writeDocument(join(dataDir, ASKED_STATE), unreadable);
      await restart();
      expect(service.askedWakes("ada")).toEqual([]);
    }
    expect(errors.mock.calls.map((call) => String(call[0]).split(": SyntaxError")[0])).toEqual([`shore: could not read the wakes asked for at ${dataDir}`]);
  } finally {
    errors.mockRestore();
  }
});

test("with the user's switch off nothing wakes the character, and what fired is let go", async () => {
  const { service, ran } = await world({ enabled: false });
  expect(service.wakesMayRun("ada")).toBe(false);
  expect(service.wakesMayRun("nobody")).toBe(false);
  service.wakeFor("ada", fired("lamp"));
  await service.runDue();
  await service.runDue();
  expect(ran).toEqual([]);
  expect((await world()).service.wakesMayRun("ada")).toBe(true);
});

test("an idle conversation is compacted and then archived whether or not the user's switch is on, and neither happens with compaction off", async () => {
  for (const enabled of [true, false]) {
    const { service, compactions, archives, clock } = await world({ idleCompactionSecs: 60, archiveAfterSecs: 3600, minTurns: 1, enabled });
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

test("the user's new dormancy settings take effect at the next look", async () => {
  const { service, ran } = await world();
  service.wakeFor("ada", fired("lamp"));
  await service.runDue();
  service.setDormancyConfig("ada", { maxIdleWakes: 1, maxSilentMs: 4 * HOUR });
  expect(service.status("ada")).toMatchObject({ state: "Dormant", max_idle_wakes: 1 });
  service.wakeFor("ada", fired("tide"));
  await service.runDue();
  expect(ran).toHaveLength(1);
});

test("an idle compaction that fails, even one that reports a turn count, is tried again once the conversation has been idle that long again", async () => {
  const { service, compactions, clock } = await world({ idleCompactionSecs: 60, minTurns: 2, compacted: { events: [], failed: "busy", turnCount: 0 } });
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
  const { service, compactions, clock } = await world({ idleCompactionSecs: 60, minTurns: 1, compacted: { events: [], turnCount: 0 } });
  service.onAssistantMessage("ada", 2);
  clock.now = T0 + 60_000;
  await service.runDue();
  clock.now = T0 + 180_000;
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

test("making a character dormant, or active again, is saved at the next look", async () => {
  const { service, dataDir } = await world();
  service.forceDormancy("ada", "dormant");
  await service.runDue();
  expect(savedState(dataDir)?.forcedDormant).toBe(true);
  service.forceDormancy("ada", "active");
  await service.runDue();
  expect(savedState(dataDir)).toMatchObject({ forcedDormant: false, lastUserAt: T0 });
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

test("a state Shore couldn't save is saved at the next look, and one already saved isn't written again while nothing changes", async () => {
  const { service, dataDir } = await world();
  const write = documents.writeDocument;
  let failing = true;
  const writing = spyOn(documents, "writeDocument").mockImplementation((path, content) => {
    if (failing && path === join(dataDir, STATE_FILENAME)) throw new Error("disk full");
    write(path, content);
  });
  const errors = spyOn(shoreLog, "error").mockImplementation(() => {});
  try {
    service.onUserMessage("ada", 1, T0);
    await service.runDue();
    expect(readDocument(join(dataDir, STATE_FILENAME))).toBeUndefined();
    expect(errors.mock.calls.map((call) => String(call[0]))).toEqual([`shore: failed to save autonomy state at ${dataDir}/${STATE_FILENAME}: Error: disk full`]);

    failing = false;
    await service.runDue();
    expect(savedState(dataDir)?.lastUserAt).toBe(T0);

    writeDocument(join(dataDir, STATE_FILENAME), "left alone");
    await service.runDue();
    expect(readDocument(join(dataDir, STATE_FILENAME))).toBe("left alone");
  } finally {
    writing.mockRestore();
    errors.mockRestore();
  }
});

test("an archive the look decided on is let go when, while a wake ran, archiving was turned off or the user wrote", async () => {
  const config = { autonomyEnabled: true, compactionEnabled: true, minTurns: 0, maxTurns: 0, idleTriggerSecs: 0, archiveAfterSecs: 0, maxContextTokens: 0 };
  const turnedOff = await world({ archiveAfterSecs: 3600 });
  turnedOff.clock.now = T0 + HOUR;
  turnedOff.during.run = () => {
    turnedOff.service.setRunnerConfig("ada", config);
    return { events: [] };
  };
  turnedOff.service.wakeFor("ada", fired("lamp"));
  await turnedOff.service.runDue();
  expect(turnedOff.ran).toHaveLength(1);
  expect(turnedOff.archives).toEqual([]);

  const wrote = await world({ archiveAfterSecs: 3600 });
  wrote.clock.now = T0 + HOUR;
  wrote.during.run = () => {
    wrote.service.onUserMessage("ada", 1, wrote.clock.now);
    return { events: [] };
  };
  wrote.service.wakeFor("ada", fired("lamp"));
  await wrote.service.runDue();
  expect(wrote.ran).toHaveLength(1);
  expect(wrote.archives).toEqual([]);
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

test("a character's status shows its five latest events", async () => {
  const { service } = await world();
  const runner = service.runnerFor("ada");
  for (let n = 1; n <= 7; n += 1) runner?.note("wake", `event ${String(n)}`, T0 + n);
  expect(service.status("ada")?.recent_events.map((event) => event.detail)).toEqual(["event 3", "event 4", "event 5", "event 6", "event 7"]);
});

test("a character let go is saved and forgotten, and news of the user for a character Shore doesn't have is let go", async () => {
  const { service, dataDir } = await world();
  await service.unregister("nobody");
  service.onUserMessage("nobody", 1, T0);
  service.onUserActivityElsewhere("nobody", T0);
  service.onUserMessage("ada", 1, T0);
  await service.unregister("ada");
  expect(service.characters()).toEqual([]);
  expect(service.status("ada")).toBeUndefined();
  expect(savedState(dataDir)?.lastUserAt).toBe(T0);
});

test("the autonomy timer looks in on the characters on its own, doesn't keep the daemon alive, and stops", async () => {
  const { service, ran } = await world();
  const set = spyOn(globalThis, "setInterval");
  try {
    service.wakeFor("ada", fired("lamp"));
    const timer = startAutonomyTimer(service, 5);
    const handle = set.mock.results[set.mock.calls.findIndex((call) => call[1] === 5)]?.value as ReturnType<typeof setInterval>;
    expect(handle.hasRef()).toBe(false);
    await until(() => ran.length === 1, "the timer's look", 3_000);
    timer.stop();
  } finally {
    set.mockRestore();
  }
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
  expect(told).toEqual([["backfill", "ada", [localWallClock(T0 - HOUR, zone), localWallClock(T0, zone)], T0], ["compacted", "ada", 4]]);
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
