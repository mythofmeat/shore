import { ActivityTracker, weekdayOf, type ActivityStats } from "./activity.ts";
import { tickDecision, type CompactionReason, type TickInputs } from "./tick.ts";
import { saveState, type AutonomyStateFile, type PersistedKeepalive } from "./state_file.ts";

export interface CompactionRunnerConfig {
  readonly compactionEnabled: boolean;
  readonly minTurns: number;
  readonly maxTurns: number;
  readonly idleTriggerSecs: number;
  readonly archiveAfterSecs: number;
  readonly maxContextTokens: number;
}

export type AutonomyRunnerConfig = CompactionRunnerConfig;

export interface AutonomyActionResult {
  readonly turnCount?: number | undefined;
  readonly failed?: string | undefined;
  readonly deepArchiveDone?: boolean | undefined;
}

export interface AutonomyExecutor {
  runCompaction(character: string, reason: CompactionReason): Promise<AutonomyActionResult>;
  runDeepArchive(character: string): Promise<AutonomyActionResult>;
  ringAlarms?(character: string, now: number): Promise<void>;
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

function sameKeepalive(a: PersistedKeepalive | undefined, b: PersistedKeepalive | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.model === b.model && a.identity === b.identity && a.intervalMs === b.intervalMs && a.lastWarmAt === b.lastWarmAt &&
    a.lastActiveAt === b.lastActiveAt && a.pingsSent === b.pingsSent && a.maxPings === b.maxPings;
}

export class CharacterAutonomy {
  readonly #character: string;
  #config: AutonomyRunnerConfig;
  readonly #executor: AutonomyExecutor;
  readonly #statePath: string;
  readonly #activity = new ActivityTracker();
  readonly #now: () => number;
  #state: RunnerState;

  constructor(opts: {
    character: string;
    config: AutonomyRunnerConfig;
    executor: AutonomyExecutor;
    statePath: string;
    restored?: AutonomyStateFile | undefined;
    idle?: RestoredIdle | undefined;
    now: () => number;
  }) {
    this.#character = opts.character;
    this.#config = opts.config;
    this.#executor = opts.executor;
    this.#statePath = opts.statePath;
    this.#now = opts.now;
    this.#state = {
      dirty: false,
      lastActivityAt: opts.idle?.lastActivityAt ?? opts.now(),
      compactionTriggered: false,
      deepArchiveDone: false,
      activeTurnCount: opts.idle?.turnCount ?? 0,
      keepalive: opts.restored?.keepalive,
    };
  }

  onUserMessage(turnCount: number, now: number): void {
    this.#state.activeTurnCount = turnCount;
    this.#state.lastActivityAt = now;
    this.#state.compactionTriggered = false;
    this.#state.deepArchiveDone = false;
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

  recordUserActivity(localAt: number): void {
    this.#activity.recordMessage(localAt);
  }

  backfillActivity(localTimestamps: readonly number[]): void {
    this.#activity.backfill(localTimestamps);
  }

  activityStats(now: number, localAt: number, days?: number): { stats: ActivityStats; messageCount: number } {
    const window = days === undefined ? undefined : { localNow: localAt, days };
    return {
      stats: this.#activity.stats(now, weekdayOf(localAt), window),
      messageCount: this.#activity.messageCount,
    };
  }

  setKeepaliveSchedule(schedule: PersistedKeepalive | undefined): void {
    if (sameKeepalive(this.#state.keepalive, schedule)) return;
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
    try {
      await this.#executor.ringAlarms?.(this.#character, now);
      if (foreground) return;
      const decision = tickDecision(this.inputs(now));
      if (decision.compaction !== undefined) {
        this.#applyCompaction(await this.#executor.runCompaction(this.#character, decision.compaction));
      }
      if (decision.deepArchive && this.#stillIdleEnoughToArchive()) {
        const result = await this.#executor.runDeepArchive(this.#character);
        this.#applyCompaction(result);
        if (result.deepArchiveDone ?? result.failed === undefined) this.#state.deepArchiveDone = true;
      }
    } finally {
      await this.persist();
    }
  }

  #applyCompaction(result: AutonomyActionResult): void {
    const now = this.#now();
    if (result.failed === undefined && result.turnCount !== undefined) this.onCompactionComplete(result.turnCount, now);
    else this.onCompactionFailed(now);
  }

  #stillIdleEnoughToArchive(): boolean {
    const i = this.inputs(this.#now());
    return i.archiveAfterSecs > 0 && !i.deepArchiveDone && i.idleSecs >= i.archiveAfterSecs;
  }

  snapshot(): AutonomyStateFile {
    return { keepalive: this.#state.keepalive };
  }

  async persist(): Promise<void> {
    if (this.#state.dirty && await saveState(this.#statePath, this.snapshot())) this.#state.dirty = false;
  }

  async shutdown(): Promise<void> {
    await this.persist();
  }
}
