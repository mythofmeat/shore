import { withLogFields } from "../log.ts";
import { dirname } from "node:path";

import { ActivityTracker, weekdayOf, type ActivityStats } from "./activity.ts";
import { Dormancy, type DormancyConfig } from "./dormancy.ts";
import { BUDGET_PAUSED, CALL_FAILED, wakeEventKey, WakeLog, type LoggedWake, type WakeEventKind, type WakeSetOff } from "./wake_log.ts";
import { tickDecision, type CompactionReason, type TickInputs } from "./tick.ts";
import { saveState, toRfc3339, type AutonomyStateFile, type PersistedKeepalive } from "./state_file.ts";
import { ask, callOff, due, type Ask, type Asked, type AskedWake, type CalledOff, type Words } from "./asked_list.ts";
import { AskedWakes, type AskedNews } from "./asked_wakes.ts";


export interface CompactionRunnerConfig {
  readonly compactionEnabled: boolean;
  readonly minTurns: number;
  readonly maxTurns: number;
  readonly idleTriggerSecs: number;
  readonly archiveAfterSecs: number;
  readonly maxContextTokens: number;
}

export interface AutonomyRunnerConfig extends CompactionRunnerConfig {
  readonly autonomyEnabled: boolean;
}

export interface AutonomyActionResult {
  readonly turnCount?: number | undefined;
  readonly events: readonly { kind: WakeEventKind; detail: string; at?: number }[];
  readonly failed?: string | undefined;
  readonly deepArchiveDone?: boolean | undefined;
}

export interface TriggerFiring {
  readonly name: string;
  readonly reason: string;
  readonly at: number;
  readonly file?: string | undefined;
  readonly printed?: string | undefined;
  readonly thread?: string | undefined;
  readonly limitMs?: number | undefined;
  readonly from?: string | undefined;
  /** The number of the wake the character asked for, when this is one. */
  readonly asked?: number | undefined;
  readonly seal?: boolean | undefined;
  readonly byHand?: boolean | undefined;
  readonly interruptedAt?: number | undefined;
  readonly timeAtStop?: string | null | undefined;
  readonly startsAt?: number | undefined;
}

export interface OpenedSeal {
  readonly thread: string;
  readonly reason: string;
}

export const WAKE_QUIET_MS = 10 * 60_000;

export const DEFAULT_WAKE_LIMIT_MS = 30 * 60_000;

const STARTED_BY_HAND = "It was started by hand, from Shore's command line or its settings.";

export function byTrigger(firing: TriggerFiring): boolean {
  return firing.from === undefined && firing.seal !== true && firing.byHand !== true;
}

export function firedBy(firings: readonly TriggerFiring[]): string {
  const triggers = firings.filter(byTrigger).map((firing) => `"${firing.name}"`);
  const handed = firings.flatMap((firing) => firing.from === undefined ? [] : [`"${firing.from}"`]);
  return [
    ...(triggers.length === 0 ? [] : [`trigger ${triggers.join(", ")}`]),
    ...(firings.some((firing) => firing.byHand === true) ? ["a start by hand"] : []),
    ...(handed.length === 0 ? [] : [`a hand-off from ${handed.join(", ")}`]),
    ...(firings.some((firing) => firing.seal === true) ? ["its seal coming off"] : []),
  ].join(" and ");
}

// What set a wake off, as its log keeps it: the schedules by name, the number of a wake she asked for and where she asked,
// and whether the user started it by hand.
/** Whether nothing but the user's own "Run once now" set a wake off. */
export function startedByUser(firings: readonly TriggerFiring[]): boolean {
  return firings.length > 0 && firings.every((firing) => firing.byHand === true && firing.file !== undefined);
}

export function setOffBy(thread: string, firings: readonly TriggerFiring[]): WakeSetOff {
  const asked = firings.find((firing) => firing.asked !== undefined);
  return {
    thread,
    schedules: firings.filter((firing) => firing.file !== undefined).map((firing) => firing.name),
    ...(asked?.asked === undefined ? {} : { asked: asked.asked }),
    ...(asked?.from === undefined ? {} : { asked_from: asked.from }),
    ...(firings.some((firing) => firing.byHand === true) ? { by_hand: true } : {}),
  };
}

// A wake the character asked for, as what sets a wake off.
export function askedFiring(wake: AskedWake): TriggerFiring {
  return { name: "", asked: wake.number, from: wake.from, reason: wake.text, at: wake.askedAt, thread: wake.thread, limitMs: wake.limitMs, ...(wake.at === undefined ? {} : { startsAt: wake.at }) };
}

export type WakeNews =
  | { readonly kind: "user_wrote"; readonly at: number }
  | { readonly kind: "trigger"; readonly firing: TriggerFiring };

function firingsIn(news: readonly WakeNews[]): TriggerFiring[] {
  return news.flatMap((item) => item.kind === "trigger" ? [item.firing] : []);
}

export interface WakeHooks {
  news(wrappingUp: boolean): WakeNews[];
  newsHeard(): void;
}

export interface RunningWake {
  readonly startedAt: number;
  readonly thread: string;
  readonly firings?: readonly TriggerFiring[] | undefined;
  /** The user has stopped it, and it is on its way out. */
  readonly stopping?: boolean | undefined;
}

export interface WakeRun {
  readonly thread: string;
  readonly fired: readonly TriggerFiring[];
  readonly limitMs: number;
  readonly interrupted: () => boolean;
  /** Aborted when the user stops the wake. */
  readonly stop?: AbortSignal | undefined;
}

export interface WakeResult extends AutonomyActionResult {
  interrupted?: true;
  /** The user stopped it. What it had sent was delivered, and it is not picked up again. */
  stopped?: true;
  wake?: LoggedWake | undefined;
}

interface LiveWake extends RunningWake {
  readonly news: WakeNews[];
  readonly firings: TriggerFiring[];
  userTold: boolean;
  stopping?: boolean;
}


// Why a wake's model call failed, from the line the wake wrote in its log. A wake that was skipped or stopped did not fail.
export function modelCallFailure(result: Pick<AutonomyActionResult, "events"> | undefined): string | undefined {
  const line = result?.events.find((event) => event.kind === "call_failed" && CALL_FAILED.test(event.detail));
  return line?.detail.replace(CALL_FAILED, "");
}

const SKIPPED = /^Wake skipped: /u;

// Why a wake the character asked for ended without doing its work: its model call failed, a usage budget refused it, or it
// could not start at all. A schedule comes due again. An asked wake doesn't, so this is what she is told.
export function askedWakeFailure(result: Pick<AutonomyActionResult, "events"> | undefined): string | undefined {
  const failed = modelCallFailure(result);
  if (failed !== undefined) return failed;
  const paused = result?.events.find((event) => event.kind === "budget_paused");
  if (paused !== undefined) return paused.detail.replace(BUDGET_PAUSED, "");
  return result?.events.find((event) => event.kind === "call_failed" && SKIPPED.test(event.detail))?.detail.replace(SKIPPED, "");
}

export interface AutonomyEvents {
  wakeDone(triggers: readonly string[], failed?: string, startedAt?: number): void;
  triggerTimes?(): Promise<ReadonlyMap<string, string> | undefined>;
  /** What sets off one wake of a schedule right now, with what its check prints, for `shore self wake --run`. Nothing when she has no such schedule. */
  scheduleFiring?(name: string): Promise<TriggerFiring | { cant: string } | undefined>;
  /** A wake is about to do its first thing: the last moment to see what changed before it. */
  wakeStarting?(): Promise<void>;
  /** A wake is about to be over, and still counts as running: the last moment to see what it changed. */
  wakeEnding?(): Promise<void>;
  /** A wake was asked for, or one that was waiting was called off. */
  asked?(wake: AskedWake): void;
  calledOff?(wake: AskedWake, by: "her" | "the user"): void;
}

export interface AutonomyExecutor {
  homeThread(character: string): string;
  away?(character: string, thread: string | undefined): "archived" | "on hold" | undefined;
  runWake(character: string, wake: WakeRun, hooks: WakeHooks): Promise<WakeResult>;
  runCompaction(character: string, reason: CompactionReason): Promise<AutonomyActionResult>;
  runDeepArchive(character: string): Promise<AutonomyActionResult>;
  openSeals?(character: string, now: number): Promise<OpenedSeal[]>;
}

interface RunnerState {
  dirty: boolean;
  lastActivityAt: number;
  compactionTriggered: boolean;
  deepArchiveDone: boolean;
  activeTurnCount: number;
  keepalive: PersistedKeepalive | undefined;
}

export interface RestoredIdle {
  readonly turnCount: number;
  readonly lastActivityAt?: number;
}

export class CharacterAutonomy {
  readonly #character: string;
  #config: AutonomyRunnerConfig;
  readonly #executor: AutonomyExecutor;
  readonly #statePath: string;

  readonly #dormancy: Dormancy;
  readonly #log: WakeLog;
  readonly #activity = new ActivityTracker();
  readonly #now: () => number;
  #state: RunnerState;
  #wakeRunning: LiveWake | undefined;
  #stop: AbortController | undefined;
  readonly #fired: TriggerFiring[] = [];
  readonly #asked: AskedWakes;
  #userLastIn: string | undefined;
  readonly #events: AutonomyEvents | undefined;
  #resting: boolean;

  constructor(opts: {
    character: string;
    config: AutonomyRunnerConfig;
    executor: AutonomyExecutor;
    statePath: string;
    dormancy: Dormancy;
    log: WakeLog;
    restored?: AutonomyStateFile | undefined;
    idle?: RestoredIdle | undefined;
    events?: AutonomyEvents | undefined;
    now: () => number;
  }) {
    this.#character = opts.character;
    this.#config = opts.config;
    this.#executor = opts.executor;
    this.#statePath = opts.statePath;
    this.#dormancy = opts.dormancy;
    this.#log = opts.log;
    this.#events = opts.events;
    this.#now = opts.now;

    const restored = opts.restored;
    if (restored !== undefined) this.#dormancy.restore(restored);
    this.#resting = this.#dormancy.isDormant(opts.now());
    this.#state = {
      dirty: false,
      lastActivityAt: opts.idle?.lastActivityAt ?? opts.now(),
      compactionTriggered: false,
      deepArchiveDone: false,
      activeTurnCount: opts.idle?.turnCount ?? 0,
      keepalive: restored?.keepalive,
    };
    this.#asked = new AskedWakes(dirname(opts.statePath), DEFAULT_WAKE_LIMIT_MS);
  }

  get dormancy(): Dormancy {
    return this.#dormancy;
  }

  get log(): WakeLog {
    return this.#log;
  }

  get runningWake(): RunningWake | undefined {
    return this.#wakeRunning;
  }

  get askedWakes(): readonly AskedWake[] {
    return this.#asked.list();
  }

  // What she has yet to be told about wakes she asked for. It is given once.
  takeAskedNews(): AskedNews[] {
    return this.#asked.takeNews();
  }

  // The wake that is running, or the one that will start at the next look: what a schedule coming due waits behind.
  get wakeAhead(): { since: number; firing: TriggerFiring | undefined } | undefined {
    if (this.#wakeRunning !== undefined) return { since: this.#wakeRunning.startedAt, firing: this.#wakeRunning.firings?.[0] };
    const now = this.#now();
    const waiting = this.#fired.find((firing) => firing.startsAt === undefined || firing.startsAt <= now);
    if (waiting !== undefined) return { since: waiting.at, firing: waiting };
    // A wake she asked for whose time has come is about to start as well.
    const asked = this.wakesMayRun ? due(this.#asked.list(), now, false).start : undefined;
    return asked === undefined ? undefined : { since: asked.at ?? asked.askedAt, firing: askedFiring(asked) };
  }

  get wakesMayRun(): boolean {
    return this.#config.autonomyEnabled;
  }

  onUserMessage(turnCount: number, now: number): void {
    if (this.#dormancy.wakesWithoutUser > 0) {
      this.note("wake", "User returned — idle counter reset", now);
    }
    this.#dormancy.onUserMessage(now);
    this.#tellWakeUserWrote(now);
    this.#state.activeTurnCount = turnCount;
    this.#state.lastActivityAt = now;
    this.#state.compactionTriggered = false;
    this.#state.deepArchiveDone = false;
    this.#state.dirty = true;
  }

  onUserActivityElsewhere(now: number): void {
    if (this.#dormancy.wakesWithoutUser > 0) {
      this.note("wake", "User active in another thread — idle counter reset", now);
    }
    this.#dormancy.onUserMessage(now);
    this.#tellWakeUserWrote(now);
    this.#state.dirty = true;
  }

  #tellWakeUserWrote(now: number): void {
    const running = this.#wakeRunning;
    if (running === undefined || running.userTold || running.thread === this.#userLastIn) return;
    running.userTold = true;
    running.news.push({ kind: "user_wrote", at: now });
  }

  userActiveIn(thread: string, _now: number): void {
    this.#userLastIn = thread;
  }

  wakeFor(firing: TriggerFiring): "handed" | "queued" {
    const running = this.#wakeRunning;
    if (running !== undefined && this.#threadOf(firing) === running.thread && firing.from === undefined) {
      running.news.push({ kind: "trigger", firing });
      running.firings.push(firing);
      return "handed";
    }
    this.#queue(firing);
    return "queued";
  }

  // One more wake she asked for. It waits with its number until its time, or until the turn that asked is over.
  requestWake(asked: Ask, words: Words): Asked {
    const made = ask(this.#asked.list(), asked, this.#now(), { wakesOn: this.wakesMayRun }, words);
    if (!("refused" in made)) {
      this.#asked.set(made.waiting);
      this.#events?.asked?.(made.wake);
    }
    return made;
  }

  callOff(number: number, from: string, words: Words): CalledOff {
    const made = callOff(this.#asked.list(), number, words);
    if (!("refused" in made)) {
      this.#asked.set(made.waiting);
      this.note("wake", `Wake ${String(number)} called off from "${from}": ${made.wake.text}`, this.#now());
      this.#events?.calledOff?.(made.wake, "her");
    }
    return made;
  }

  // The user's call-off, from the Wakes page. She is told of it once, at the top of the user's next message.
  callOffForUser(number: number): AskedWake | undefined {
    const wake = this.#asked.list().find((each) => each.number === number);
    if (wake === undefined) return undefined;
    this.#asked.set(this.#asked.list().filter((each) => each !== wake));
    this.#asked.tell({ about: "called off", wake });
    this.note("wake", `Wake ${String(number)} called off by the user`, this.#now());
    this.#events?.calledOff?.(wake, "the user");
    return wake;
  }

  // The user's stop of the wake that is running, from the Wakes page: its call to the model is cut off and no round starts after it.
  // What it had sent is delivered, it is not picked up again, and she is told once. Says whether a wake was running.
  stopWake(): boolean {
    const running = this.#wakeRunning;
    if (running === undefined || this.#stop === undefined) return false;
    running.stopping = true;
    this.#stop.abort(new Error("stopped by the user"));
    return true;
  }

  #threadOf(firing: TriggerFiring): string {
    return firing.thread ?? this.#executor.homeThread(this.#character);
  }

  #queue(firing: TriggerFiring): void {
    const same = (other: TriggerFiring): boolean =>
      other.name === firing.name && other.thread === firing.thread && other.from === firing.from && (firing.from === undefined || other.reason === firing.reason);
    const waiting = this.#fired.find(same);
    const kept = this.#fired.filter((other) => !same(other));
    this.#fired.splice(0, this.#fired.length, ...kept, { ...firing, interruptedAt: firing.interruptedAt ?? waiting?.interruptedAt });
  }

  onAssistantMessage(turnCount: number, now: number): void {
    this.#state.activeTurnCount = turnCount;
    this.#state.lastActivityAt = now;
  }

  onCompactionComplete(newTurnCount: number, now: number): void {
    this.#state.activeTurnCount = newTurnCount;
    this.#state.compactionTriggered = false;
    this.#state.lastActivityAt = now;
  }

  onCompactionFailed(now: number): void {
    this.#state.compactionTriggered = false;
    this.#state.lastActivityAt = now;
  }

  setConfig(config: AutonomyRunnerConfig): void {
    this.#config = config;
  }

  setDormancyConfig(config: DormancyConfig): void {
    this.#dormancy.setConfig(config);
  }

  shouldCompactNow(turnCount: number, contextTokens: number, crowded: boolean): boolean {
    const c = this.#config;
    if (!c.compactionEnabled) return false;
    if (!crowded) {
      if (turnCount < c.minTurns) return false;
      const overTurns = c.maxTurns > 0 && turnCount >= c.maxTurns;
      const overTokens = c.maxContextTokens > 0 && contextTokens >= c.maxContextTokens;
      if (!overTurns && !overTokens) return false;
    }

    this.#state.compactionTriggered = true;
    return true;
  }

  wakeNow(now: number): boolean {
    this.#queue({ name: "", byHand: true, reason: STARTED_BY_HAND, at: now });
    return this.#dormancy.isDormant(now);
  }

  forceDormant(): void {
    this.#dormancy.forceDormant();
    this.#state.dirty = true;
  }

  forceActive(now: number): void {
    this.#dormancy.onUserMessage(now);
    this.#state.dirty = true;
  }

  recordUserActivity(localAt: number): void {
    this.#activity.recordMessage(localAt);
  }

  backfillActivity(localTimestamps: readonly number[], latestUserAt: number | undefined): void {
    this.#activity.backfill(localTimestamps);
    if (latestUserAt !== undefined) this.#dormancy.seedLastUserAtIfUnset(latestUserAt);
  }

  activityStats(
    now: number,
    localAt: number,
    days?: number,
  ): { stats: ActivityStats; messageCount: number } {
    const window = days === undefined ? undefined : { localNow: localAt, days };
    return {
      stats: this.#activity.stats(now, weekdayOf(localAt), window),
      messageCount: this.#activity.messageCount,
    };
  }

  note(kind: WakeEventKind, detail: string, now: number): void {
    this.#log.push(kind, detail, toRfc3339(now));
  }

  setKeepaliveSchedule(schedule: PersistedKeepalive | undefined): void {
    const current = this.#state.keepalive;
    const same =
      current === schedule ||
      (current !== undefined &&
        schedule !== undefined &&
        current.model === schedule.model &&
        current.identity === schedule.identity &&
        current.intervalMs === schedule.intervalMs &&
        current.lastWarmAt === schedule.lastWarmAt &&
        current.lastActiveAt === schedule.lastActiveAt &&
        current.pingsSent === schedule.pingsSent &&
        current.maxPings === schedule.maxPings);
    if (same) return;
    this.#state.keepalive = schedule;
    this.#state.dirty = true;
  }

  inputs(now: number): TickInputs {
    const c = this.#config;
    const s = this.#state;
    return {
      compactionEnabled: c.compactionEnabled,
      compactionTriggered: s.compactionTriggered,
      deepArchiveDone: s.deepArchiveDone,
      activeTurnCount: s.activeTurnCount,
      minTurns: c.minTurns,
      idleSecs: Math.trunc((now - s.lastActivityAt) / 1000),
      idleTriggerSecs: c.idleTriggerSecs,
      archiveAfterSecs: c.archiveAfterSecs,
    };
  }

  async tick(foreground: boolean): Promise<void> {
    const now = this.#now();
    const decided = tickDecision(this.inputs(now));
    const decision = foreground ? { ...decided, compaction: undefined, deepArchive: false } : decided;

    for (const opened of await this.#executor.openSeals?.(this.#character, now) ?? []) {
      this.#queue({ name: "", reason: opened.reason, at: now, thread: opened.thread, seal: true });
    }

    const resting = this.#dormancy.isDormant(now);
    if (resting && !this.#resting) this.note("dormant", `Went dormant (wakes without the user: ${String(this.#dormancy.wakesWithoutUser)})`, now);
    this.#resting = resting;
    const taken = this.#takeDue(now, resting);
    try {
      for (const thread of new Set(taken.map((firing) => this.#threadOf(firing)))) {
        const here = taken.filter((firing) => this.#threadOf(firing) === thread);
        const started = this.#now();
        const kept = await this.#notCalledOff(here, thread);
        if (kept.length === 0) continue;
        const limitMs = Math.max(...kept.map((firing) => firing.limitMs ?? DEFAULT_WAKE_LIMIT_MS));
        await this.#wake({ startedAt: started, thread, news: [], firings: [...kept], userTold: false }, `Woken in "${thread}" by ${firedBy(kept)}`, async (hooks) =>
          await withLogFields({ character: this.#character, thread }, async () => await this.#executor.runWake(this.#character, { thread, fired: kept, limitMs, interrupted: () => false, stop: this.#stop?.signal }, hooks)));
      }

      await this.#startAsked(foreground);

      if (decision.compaction !== undefined) {
        this.#applyCompaction(
          await this.#executor.runCompaction(this.#character, decision.compaction),
        );
      }

      if (decision.deepArchive && this.#stillIdleEnoughToArchive()) {
        const result = await this.#executor.runDeepArchive(this.#character);
        this.#applyCompaction(result);
        if (result.deepArchiveDone ?? result.failed === undefined) {
          this.#state.deepArchiveDone = true;
        }
      }
    } finally {
      await this.persist();
    }
  }

  #takeDue(now: number, resting: boolean): TriggerFiring[] {
    const later = this.#fired.filter((firing) => firing.startsAt !== undefined && firing.startsAt > now);
    const ready = this.#fired.filter((firing) => !later.includes(firing));
    this.#fired.splice(0, this.#fired.length, ...later);
    return ready.filter((firing) => this.#mayRun(firing, resting));
  }

  // A schedule the user runs once from the Wakes page runs while she is dormant too: the user is there, asking for it.
  #mayRun(firing: TriggerFiring, resting: boolean): boolean {
    return this.wakesMayRun && (firing.seal === true || (firing.byHand === true && firing.file !== undefined) || !resting);
  }

  // The wakes she asked for whose time has come, one wake each, the earliest first. While the user's switch is off they wait.
  // One asked for from a wake is dropped if she is dormant at its time, and one whose thread is away is dropped too. She is told
  // of each, and of one that fails, since nothing tries it again.
  async #startAsked(replying: boolean): Promise<void> {
    while (this.wakesMayRun) {
      const now = this.#now();
      const next = due(this.#asked.list(), now, this.#dormancy.isDormant(now), replying);
      if (next.start === undefined && next.dropped.length === 0) return;
      this.#asked.set(next.waiting);
      for (const wake of next.dropped) this.#dropAsked(wake, "dormant", now);
      const wake = next.start;
      if (wake === undefined) return;
      const away = this.#executor.away?.(this.#character, wake.thread);
      if (away !== undefined) {
        this.#dropAsked(wake, away, now);
        continue;
      }
      const firing = wake.schedule === undefined ? askedFiring(wake) : await this.#scheduleFiring(wake);
      if (firing === undefined || "cant" in firing) {
        this.#asked.tell({ about: "failed", wake, at: now, error: firing === undefined ? `you have no schedule "${wake.schedule ?? ""}" any more` : firing.cant });
        continue;
      }
      const thread = this.#threadOf(firing);
      const limitMs = firing.limitMs ?? DEFAULT_WAKE_LIMIT_MS;
      const result = await this.#wake({ startedAt: now, thread, news: [], firings: [firing], userTold: false }, `Woken in "${thread}" by ${firedBy([firing])}`, async (hooks) =>
        await withLogFields({ character: this.#character, thread }, async () => await this.#executor.runWake(this.#character, { thread, fired: [firing], limitMs, interrupted: () => false, stop: this.#stop?.signal }, hooks)));
      // A schedule's own record tells a model failure of its wake. Everything else about an asked wake is told from here.
      const failed = wake.schedule !== undefined && modelCallFailure(result) !== undefined ? undefined : askedWakeFailure(result);
      if (failed !== undefined) this.#asked.tell({ about: "failed", wake, at: this.#now(), error: failed });
    }
  }

  #dropAsked(wake: AskedWake, why: "dormant" | "on hold" | "archived", now: number): void {
    this.#asked.tell({ about: "dropped", wake, why });
    this.note("wake", `Wake ${String(wake.number)} dropped: ${why === "dormant" ? "asked for from a wake, and dormant at its time" : `"${wake.thread}" is ${why}`}`, now);
  }

  // `--run`: the schedule's wake as its file has it now, with what its check prints, started because she asked.
  async #scheduleFiring(wake: AskedWake): Promise<TriggerFiring | { cant: string } | undefined> {
    const firing = await this.#events?.scheduleFiring?.(wake.schedule ?? "");
    return firing === undefined || "cant" in firing ? firing : { ...firing, from: wake.from, asked: wake.number };
  }

  async #wake(running: LiveWake, woken: string, run: (hooks: WakeHooks) => Promise<WakeResult>): Promise<WakeResult | undefined> {
    this.#wakeRunning = running;
    this.#stop = new AbortController();
    // A schedule the user ran once from the Wakes page is no wake without the user: they are there, and asked for it.
    if (!startedByUser(running.firings)) this.#dormancy.wakeStarted();
    this.#state.dirty = true;
    await this.persist();
    const fired = this.#log.push("tick_fired", woken, toRfc3339(running.startedAt), undefined, setOffBy(running.thread, running.firings));
    let result: WakeResult | undefined;
    const shown: TriggerFiring[] = [];
    await this.#events?.wakeStarting?.().catch(() => undefined);
    try {
      result = await run({
        news: (wrappingUp) => {
          const held = running.news.filter((item) => wrappingUp && item.kind === "trigger");
          const told = running.news.filter((item) => !held.includes(item));
          running.news.splice(0, running.news.length, ...held);
          shown.push(...firingsIn(told));
          return told;
        },
        newsHeard: () => { shown.length = 0; },
      });
      const key = result.wake === undefined ? undefined : wakeEventKey(result.wake.thread, result.wake.at);
      fired(key);
      this.#apply(result, key);
      return result;
    } finally {
      await this.#events?.wakeEnding?.().catch(() => undefined);
      this.#wakeRunning = undefined;
      this.#stop = undefined;
      const stoppedAt = this.#now();
      if (result?.stopped === true) {
        const set = setOffBy(running.thread, running.firings);
        this.#asked.tell({ about: "stopped", thread: running.thread, at: stoppedAt, ranMs: stoppedAt - running.startedAt, ...(set.schedules[0] === undefined ? {} : { schedule: set.schedules[0] }), ...(set.asked === undefined ? {} : { asked: set.asked }) });
      }
      const unheard = [...shown, ...firingsIn(running.news)];
      if (result?.interrupted === true) {
        const times = await this.#triggerTimes();
        for (const firing of running.firings) {
          const { timeAtStop: _before, ...stopped } = firing;
          this.#queue({ ...stopped, interruptedAt: stoppedAt, ...(times === undefined || !byTrigger(firing) ? {} : { timeAtStop: times.get(firing.name) ?? null }) });
        }
      } else {
        for (const firing of unheard) this.#queue(firing);
        this.#events?.wakeDone(running.firings.filter((firing) => !unheard.includes(firing)).map((firing) => firing.name), modelCallFailure(result), running.startedAt);
      }
    }
  }

  async #triggerTimes(): Promise<ReadonlyMap<string, string> | undefined> {
    try {
      return await this.#events?.triggerTimes?.();
    } catch {
      return undefined;
    }
  }

  async #notCalledOff(firings: readonly TriggerFiring[], thread: string): Promise<TriggerFiring[]> {
    const times = await this.#triggerTimes();
    return firings.filter((firing) => {
      const kept = times === undefined || firing.timeAtStop === undefined || (times.get(firing.name) ?? null) === firing.timeAtStop;
      if (!kept) this.note("wake", `Wake in "${thread}" not picked up again for trigger "${firing.name}": its schedule was taken away or given a new time after the user stopped it`, this.#now());
      return kept;
    });
  }

  #apply(result: AutonomyActionResult, key?: string): void {
    const now = this.#now();
    for (const event of result.events) this.#log.push(event.kind, event.detail, toRfc3339(event.at ?? now), key);
  }

  #applyCompaction(result: AutonomyActionResult): void {
    this.#apply(result);
    const now = this.#now();
    if (result.failed === undefined && result.turnCount !== undefined) this.onCompactionComplete(result.turnCount, now);
    else this.onCompactionFailed(now);
  }

  #stillIdleEnoughToArchive(): boolean {
    const i = this.inputs(this.#now());
    return i.archiveAfterSecs > 0 && !i.deepArchiveDone && i.idleSecs >= i.archiveAfterSecs;
  }

  snapshot(): AutonomyStateFile {
    return {
      ...this.#dormancy.snapshot(),
      keepalive: this.#state.keepalive,
    };
  }

  async persist(): Promise<void> {
    if (this.#state.dirty) {
      if (await saveState(this.#statePath, this.snapshot())) this.#state.dirty = false;
    }
    await this.#log.flushIfDirty();
  }

  async shutdown(): Promise<void> {
    await this.persist();
  }
}
