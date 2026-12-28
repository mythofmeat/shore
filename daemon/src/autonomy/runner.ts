import { ActivityTracker, weekdayOf, type ActivityStats } from "./activity.ts";
import { saveState, type AutonomyStateFile, type PersistedKeepalive } from "./state_file.ts";

export interface AutonomyExecutor {
  ringReminders(character: string, now: number): Promise<void>;
}

interface RunnerState {
  dirty: boolean;
  keepalive: PersistedKeepalive | undefined;
}

function sameKeepalive(a: PersistedKeepalive | undefined, b: PersistedKeepalive | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.thread === b.thread && a.prompt === b.prompt && a.model === b.model && a.identity === b.identity && a.intervalMs === b.intervalMs && a.lastWarmAt === b.lastWarmAt &&
    a.lastActiveAt === b.lastActiveAt && a.pingsSent === b.pingsSent && a.maxPings === b.maxPings;
}

export class CharacterAutonomy {
  readonly #character: string;
  readonly #executor: AutonomyExecutor;
  readonly #statePath: string;
  readonly #activity = new ActivityTracker();
  readonly #now: () => number;
  #state: RunnerState;

  constructor(opts: {
    character: string;
    executor: AutonomyExecutor;
    statePath: string;
    restored?: AutonomyStateFile | undefined;
    now: () => number;
  }) {
    this.#character = opts.character;
    this.#executor = opts.executor;
    this.#statePath = opts.statePath;
    this.#now = opts.now;
    this.#state = { dirty: false, keepalive: opts.restored?.keepalive };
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

  async tick(): Promise<void> {
    try {
      await this.#executor.ringReminders(this.#character, this.#now());
    } finally {
      await this.persist();
    }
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
