import type { TriggersView } from "./trigger_loop.ts";
import { shoreLog } from "../log.ts";

import type { ActivityStats } from "./activity.ts";
import { Dormancy, type DormancyConfig } from "./dormancy.ts";
import { WakeLog, type PastWake, type WakeEvent } from "./wake_log.ts";
import {
  type KeepaliveHalt,
  type KeepaliveService,
} from "../cache/keepalive.ts";
import {
  CharacterAutonomy,
  type AutonomyEvents,
  type AutonomyExecutor,
  type AutonomyRunnerConfig,
  type RestoredIdle,
  type RunningWake,
  type TriggerFiring,
} from "./runner.ts";
import type { Ask, Asked, AskedWake, CalledOff, Words } from "./asked_list.ts";
import type { AskedNews } from "./asked_wakes.ts";
import { loadState, STATE_FILENAME, type PersistedKeepalive } from "./state_file.ts";
import type { KeepaliveSnapshot } from "../cache/schedule.ts";
import { required } from "../util/required.ts";

const AUTONOMY_TICK_MS = 10_000;

export const WAKE_LOG_FILENAME = "wakes.jsonl";

export interface RegisterCharacter {
  character: string;
  data_dir: string;
  config: AutonomyRunnerConfig;
  dormancy: DormancyConfig;
  restoreIdle?: () => Promise<RestoredIdle | undefined>;
}

export interface AutonomyStatus {
  character: string;
  state: import("../protocol/operations.ts").AutonomyState;
  wakes_without_user: number;
  last_user_at?: number;
  max_idle_wakes: number;
  max_silent_ms: number;
  recent_events: WakeEvent[];
}

const RECENT_EVENT_LIMIT = 5;

export interface ActivityReport {
  stats: ActivityStats;
  messageCount: number;
}

export interface RunningView {
  character: string;
  startedAt: number;
}

interface Entry {
  runner: CharacterAutonomy;
  inFlight: boolean;
}

function toPersisted(s: KeepaliveSnapshot | undefined): PersistedKeepalive | undefined {
  return s === undefined
    ? undefined
    : {
        model: s.model,
        ...(s.identity === undefined ? {} : { identity: s.identity }),
        intervalMs: s.interval,
        lastWarmAt: s.last_warm_at,
        lastActiveAt: s.last_active_at,
        ...(s.pings_sent === undefined ? {} : { pingsSent: s.pings_sent }),
        ...(s.max_pings === undefined ? {} : { maxPings: s.max_pings }),
      };
}

function toSnapshot(p: PersistedKeepalive): KeepaliveSnapshot {
  return {
    model: p.model,
    ...(p.identity === undefined ? {} : { identity: p.identity }),
    interval: p.intervalMs,
    last_warm_at: p.lastWarmAt,
    last_active_at: p.lastActiveAt,
    ...(p.pingsSent === undefined ? {} : { pings_sent: p.pingsSent }),
    ...(p.maxPings === undefined ? {} : { max_pings: p.maxPings }),
  };
}

export class AutonomyService {
  readonly #foreground = new Set<{ readonly character: string; readonly thread?: string | undefined }>();
  readonly #entries = new Map<string, Entry>();
  readonly #executor: AutonomyExecutor;
  readonly #now: () => number;
  #keepalive: KeepaliveService | undefined;
  #listener: ((character: string) => AutonomyEvents) | undefined;
  #triggers: ((character: string) => Promise<TriggersView>) | undefined;
  #closed = false;
  #paused: () => boolean = () => false;
  #ticking: Promise<void> = Promise.resolve();

  constructor(executor: AutonomyExecutor, now: () => number = () => Date.now()) {
    this.#executor = executor;
    this.#now = now;
  }

  attachKeepalive(keepalive: KeepaliveService): void {
    this.#keepalive = keepalive;
    keepalive.onEvent((event) => {
      this.#entries.get(event.character)?.runner.note("dormant_ping", event.detail, event.at);
    });
  }

  pauseWhile(paused: () => boolean): void {
    this.#paused = paused;
  }

  onEvents(listener: (character: string) => AutonomyEvents): void {
    this.#listener = listener;
  }

  showTriggersFrom(view: (character: string) => Promise<TriggersView>): void {
    this.#triggers = view;
  }

  async triggers(character: string): Promise<TriggersView | undefined> {
    return await this.#triggers?.(character);
  }

  characters(): string[] {
    return [...this.#entries.keys()];
  }

  keepaliveHalts(character: string): KeepaliveHalt[] {
    return this.#keepalive?.haltsFor(character) ?? [];
  }

  async register(request: RegisterCharacter): Promise<void> {
    const { character, data_dir: dataDir } = request;
    const existing = this.#entries.get(character);
    if (existing !== undefined) await this.#shutdownRunner(character, existing);

    const statePath = `${dataDir}/${STATE_FILENAME}`;
    const restored = await loadState(statePath);
    const idle = await request.restoreIdle?.();
    const runner = new CharacterAutonomy({
      character,
      config: request.config,
      executor: this.#executor,
      statePath,
      dormancy: new Dormancy(request.dormancy),
      log: await WakeLog.load(`${dataDir}/${WAKE_LOG_FILENAME}`),
      restored,
      idle,
      events: {
        wakeDone: (triggers, failed, startedAt) => { this.#listener?.(character).wakeDone(triggers, failed, startedAt); },
        triggerTimes: async () => await this.#listener?.(character).triggerTimes?.(),
        scheduleFiring: async (name) => await this.#listener?.(character).scheduleFiring?.(name),
        wakeStarting: async () => { await this.#listener?.(character).wakeStarting?.(); },
        wakeEnding: async () => { await this.#listener?.(character).wakeEnding?.(); },
        asked: (wake) => { this.#listener?.(character).asked?.(wake); },
        calledOff: (wake, by) => { this.#listener?.(character).calledOff?.(wake, by); },
      },
      now: this.#now,
    });
    this.#entries.set(character, { runner, inFlight: false });

    const persisted = restored?.keepalive;
    if (persisted !== undefined) {
      this.#keepalive?.restore(character, toSnapshot(persisted));
    }
  }

  setRunnerConfig(character: string, config: AutonomyRunnerConfig): void {
    this.#entries.get(character)?.runner.setConfig(config);
  }

  setDormancyConfig(character: string, config: DormancyConfig): void {
    this.#entries.get(character)?.runner.setDormancyConfig(config);
  }

  async unregister(character: string): Promise<void> {
    const entry = this.#entries.get(character);
    if (entry === undefined) return;
    this.#entries.delete(character);
    await this.#shutdownRunner(character, entry);
  }

  async #shutdownRunner(character: string, entry: Entry): Promise<void> {
    entry.runner.setKeepaliveSchedule(toPersisted(this.#keepalive?.scheduleFor(character)));
    await entry.runner.shutdown();
  }

  // A reply is being written, in this thread when one is given.
  beginForeground(character: string, thread?: string): () => void {
    const hold = { character, thread };
    this.#foreground.add(hold);
    return () => {
      this.#foreground.delete(hold);
    };
  }

  async tick(): Promise<void> {
    for (const failure of await this.#due()) shoreLog.error(`shore: ${failure}`);
  }

  async runDue(): Promise<void> {
    const failed = await this.#due();
    if (failed.length > 0) throw new Error(failed.join("; "));
  }

  async #due(): Promise<string[]> {
    if (this.#closed || this.#paused()) return [];
    const work = this.#tickDue();
    this.#ticking = Promise.allSettled([this.#ticking, work]).then(() => {});
    return await work;
  }

  async quiesce(): Promise<void> {
    this.#closed = true;
    await this.#ticking;
  }

  runningWakes(): RunningView[] {
    return [...this.#entries].flatMap(([character, { runner }]) => {
      const startedAt = runner.runningWake?.startedAt;
      return startedAt === undefined ? [] : [{ character, startedAt }];
    });
  }

  wakeFor(character: string, firing: TriggerFiring): "handed" | "queued" | undefined {
    const runner = this.#entries.get(character)?.runner;
    const away = this.#executor.away?.(character, firing.thread);
    if (away === undefined) return runner?.wakeFor(firing);
    runner?.note("call_failed", `Wake skipped: "${firing.thread ?? ""}" is ${away}`, this.#now());
    return undefined;
  }

  askedWakes(character: string): readonly AskedWake[] {
    return this.#entries.get(character)?.runner.askedWakes ?? [];
  }

  takeAskedNews(character: string): AskedNews[] {
    return this.#entries.get(character)?.runner.takeAskedNews() ?? [];
  }

  requestWake(character: string, asked: Ask, words: Words): Asked {
    return required(this.#entries.get(character)).runner.requestWake(asked, words);
  }

  callOffWake(character: string, number: number, from: string, words: Words): CalledOff {
    return required(this.#entries.get(character)).runner.callOff(number, from, words);
  }

  // The user's own call-off and stop, from the Wakes page. Each says whether there was such a wake.
  callOffForUser(character: string, number: number): boolean {
    return this.#entries.get(character)?.runner.callOffForUser(number) !== undefined;
  }

  stopWake(character: string): boolean {
    return this.#entries.get(character)?.runner.stopWake() ?? false;
  }

  // The wakes that ran, newest first, as the Wakes page lists them.
  pastWakes(character: string, limit: number): PastWake[] {
    return this.#entries.get(character)?.runner.log.wakes(limit) ?? [];
  }

  userActiveIn(character: string, thread: string): void {
    this.#entries.get(character)?.runner.userActiveIn(thread, this.#now());
  }

  runningWake(character: string): RunningWake | undefined {
    return this.#entries.get(character)?.runner.runningWake;
  }

  // What of hers is running right now: the threads of the replies being written, and the wake with its thread and what it is, in words.
  running(character: string): { replies: string[]; wake?: { thread: string; words: string } } {
    const replies = [...new Set([...this.#foreground].flatMap((hold) => hold.character === character && hold.thread !== undefined ? [hold.thread] : []))];
    const wake = this.#entries.get(character)?.runner.runningWake;
    return { replies, ...(wake === undefined ? {} : { wake: { thread: wake.thread, words: wakeInWords(wake) } }) };
  }

  wakeAhead(character: string): { since: number; firing: TriggerFiring | undefined } | undefined {
    return this.#entries.get(character)?.runner.wakeAhead;
  }

  async #tickDue(): Promise<string[]> {
    const due: [string, Entry][] = [];
    for (const pair of this.#entries) {
      pair[1].runner.setKeepaliveSchedule(toPersisted(this.#keepalive?.scheduleFor(pair[0])));
      if (pair[1].inFlight) continue;
      pair[1].inFlight = true;
      due.push(pair);
    }
    const failed: string[] = [];
    await Promise.all(
      due.map(async ([character, entry]) => {
        try {
          await entry.runner.tick([...this.#foreground].some((hold) => hold.character === character));
        } catch (err) {
          failed.push(`autonomy tick failed for ${character}: ${String(err)}`);
        } finally {
          entry.inFlight = false;
        }
      }),
    );
    return failed;
  }

  onUserMessage(character: string, turnCount: number, localAt: number): void {
    const runner = this.#entries.get(character)?.runner;
    if (runner === undefined) return;
    runner.onUserMessage(turnCount, this.#now());
    runner.recordUserActivity(localAt);
  }

  onUserActivityElsewhere(character: string, localAt: number): void {
    const runner = this.#entries.get(character)?.runner;
    if (runner === undefined) return;
    runner.onUserActivityElsewhere(this.#now());
    runner.recordUserActivity(localAt);
  }

  backfillActivity(
    character: string,
    localTimestamps: readonly number[],
    latestUserAt: number | undefined,
  ): void {
    this.#entries.get(character)?.runner.backfillActivity(localTimestamps, latestUserAt);
  }

  activityStats(character: string, localAt: number, days?: number): ActivityReport | undefined {
    return this.#entries.get(character)?.runner.activityStats(this.#now(), localAt, days);
  }

  onAssistantMessage(character: string, turnCount: number): void {
    this.#entries.get(character)?.runner.onAssistantMessage(turnCount, this.#now());
  }

  onCompactionComplete(character: string, turnCount: number): void {
    this.#entries.get(character)?.runner.onCompactionComplete(turnCount, this.#now());
  }

  status(character: string): AutonomyStatus | undefined {
    const runner = this.#entries.get(character)?.runner;
    if (runner === undefined) return undefined;
    const now = this.#now();
    const snapshot = runner.snapshot();
    const bounds = runner.dormancy.config;
    const status: AutonomyStatus = {
      character,
      state: runner.dormancy.isDormant(now) ? "Dormant" : "Active",
      wakes_without_user: snapshot.wakesWithoutUser,
      max_idle_wakes: bounds.maxIdleWakes,
      max_silent_ms: bounds.maxSilentMs,
      recent_events: runner.log.recent(RECENT_EVENT_LIMIT),
    };
    if (snapshot.lastUserAt !== undefined) status.last_user_at = snapshot.lastUserAt;
    return status;
  }

  wakesMayRun(character: string): boolean {
    return this.#entries.get(character)?.runner.wakesMayRun ?? false;
  }

  onCompactionFailed(character: string): void {
    this.#entries.get(character)?.runner.onCompactionFailed(this.#now());
  }

  shouldCompactNow(
    character: string,
    turnCount: number,
    contextTokens: number,
    crowded: boolean,
  ): boolean | undefined {
    return this.#entries.get(character)?.runner.shouldCompactNow(turnCount, contextTokens, crowded);
  }

  wakeNow(character: string): boolean | undefined {
    return this.#entries.get(character)?.runner.wakeNow(this.#now());
  }

  forceDormancy(character: string, state: "dormant" | "active"): boolean {
    const runner = this.#entries.get(character)?.runner;
    if (runner === undefined) return false;
    if (state === "dormant") runner.forceDormant();
    else runner.forceActive(this.#now());
    return true;
  }

  log(character: string, limit: number): WakeEvent[] {
    return this.#entries.get(character)?.runner.log.recent(limit) ?? [];
  }

  runnerFor(character: string): CharacterAutonomy | undefined {
    return this.#entries.get(character)?.runner;
  }

  async shutdown(): Promise<void> {
    await Promise.all([...this.#entries].map(([character, entry]) => this.#shutdownRunner(character, entry)));
  }
}

export function startAutonomyTimer(
  service: AutonomyService,
  everyMs: number = AUTONOMY_TICK_MS,
): { stop: () => void } {
  const timer = setInterval(() => {
    void service.tick();
  }, everyMs);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
}

// A running wake as the record of changes names it.
export function wakeInWords(wake: RunningWake): string {
  const firings = wake.firings ?? [];
  const asked = firings.find((firing) => firing.asked !== undefined);
  if (asked !== undefined) return `wake ${String(asked.asked)}, which was asked for${asked.name === "" ? "" : `, of "${asked.name}"`}`;
  const names = firings.filter((firing) => firing.name !== "").map((firing) => `"${firing.name}"`);
  return names.length === 0 ? "a wake" : `a wake of ${names.join(" and ")}`;
}
