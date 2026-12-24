import { rfc3339 } from "../commands/status.ts";
import type { GenerationView } from "../handler/router.ts";
import type { RunningStatusReport, RunningWork, RunningWorkKind } from "../protocol/operations.ts";

export interface ShutdownWindowState {
  readonly requestedAt: number;
  readonly deadline: number;
}

export interface CompactionView {
  readonly character: string;
  readonly thread: string;
  readonly startedAt: number;
}

export class RunningCompactions {
  readonly #running = new Set<CompactionView>();
  readonly #changed: () => void;

  constructor(changed: () => void) {
    this.#changed = changed;
  }

  list(): CompactionView[] {
    return [...this.#running];
  }

  begin(character: string, thread: string): () => void {
    const compaction = { character, thread, startedAt: Date.now() };
    this.#running.add(compaction);
    this.#changed();
    return () => { if (this.#running.delete(compaction)) this.#changed(); };
  }
}

export interface RunningSources {
  readonly generations: () => readonly GenerationView[];
  readonly compactions: () => readonly CompactionView[];
  readonly shutdown: () => ShutdownWindowState | undefined;
  readonly now?: () => number;
}

export function runningReport(sources: RunningSources): RunningStatusReport {
  const now = (sources.now ?? Date.now)();
  const item = (kind: RunningWorkKind, character: string, thread: string | null, startedAt: number) => ({
    startedAt,
    report: {
      kind,
      character,
      thread,
      started_at: rfc3339(startedAt),
      running_secs: Math.max(0, Math.trunc((now - startedAt) / 1000)),
    } satisfies RunningWork,
  });
  const work = [
    ...sources.generations().map((g) => item(g.wake === true ? "wake" : "message", g.character, g.thread, g.startedAt)),
    ...sources.compactions().map((c) => item("compaction", c.character, c.thread, c.startedAt)),
  ]
    .toSorted((a, b) => a.startedAt - b.startedAt)
    .map(({ report }) => report);
  const window = sources.shutdown();
  return {
    work,
    shutdown: window === undefined
      ? null
      : { requested_at: rfc3339(window.requestedAt), deadline: rfc3339(window.deadline) },
  };
}

export function describeWork(work: readonly RunningWork[]): string {
  return work.map((item) => `${item.kind} for ${item.character} (${item.running_secs}s)`).join(", ");
}
