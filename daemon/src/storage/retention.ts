import { CallStore } from "../call_store.ts";
import { pruneSdkSessions } from "../llm/providers/agent_session_retention.ts";
import { sharedAgyConnection } from "../llm/providers/agy_connection.ts";
import { claudeConfigDirs } from "../ledger/plan_limits.ts";
import { shoreLog } from "../log.ts";
import type { SnapshotGate } from "../snapshot_gate.ts";
import { openStorage } from "./store.ts";
import { letOthersRun } from "../util/let_others_run.ts";

export const DIAGNOSTIC_RETENTION_MS = 30 * 24 * 3_600_000;
const SWEEP_INTERVAL_MS = 24 * 3_600_000;

export interface RetentionStats {
  captures: number;
  wakeEvents: number;
  subagentRuns: number;
}

export async function pruneDiagnostics(data: string, captures: string, nowMs = Date.now(), stop?: AbortSignal): Promise<RetentionStats> {
  const cutoff = new Date(nowMs - DIAGNOSTIC_RETENTION_MS);
  const cutoffIso = cutoff.toISOString();
  const db = openStorage(data);
  let found: RetentionStats;
  try {
    found = db.transaction(() => {
      const stats: RetentionStats = {
        captures: 0,
        wakeEvents: db.query("DELETE FROM events WHERE kind = 'wake' AND julianday(timestamp) < julianday(?1)").run(cutoffIso).changes,
        subagentRuns: db.query("DELETE FROM events WHERE kind IN ('subagent', 'subagent_result')").run().changes,
      };
      return stats;
    })();
  } finally { db.close(); }
  const store = CallStore.open(captures);
  try {
    const steps = store.expireInSteps(cutoff, found);
    while (steps.next().done !== true) {
      await letOthersRun();
      if (stop?.aborted === true) break;
    }
    return found;
  } finally { store.close(); }
}

export function startDiagnosticRetention(
  data: string,
  captures: string,
  gate: SnapshotGate,
  intervalMs = SWEEP_INTERVAL_MS,
  tidyAgy: () => Promise<void> = () => sharedAgyConnection().tidy(),
  updateAgy: (stop: AbortSignal) => Promise<void> = (stop) => sharedAgyConnection().update(stop),
): { stop(): Promise<void> } {
  const stopping = new AbortController();
  let running: Promise<void> | undefined;
  const sweep = async () => {
    try {
      await gate.withActivity(async () => {
        if (stopping.signal.aborted) return;
        const stats = await pruneDiagnostics(data, captures, Date.now(), stopping.signal);
        const sdkSessions = await pruneSdkSessions(data, Date.now(), claudeConfigDirs(), stopping.signal);
        if (sdkSessions > 0) shoreLog.info(`shore: diagnostic retention removed ${sdkSessions} retired SDK sessions and their transcript copies`);
        if (stats.captures + stats.wakeEvents + stats.subagentRuns > 0) {
          shoreLog.info(`shore: diagnostic retention removed ${stats.captures} captures, ${stats.wakeEvents} wake events and ${stats.subagentRuns} stored subagent runs`);
        }
        if (!stopping.signal.aborted) await tidyAgy();
      });
      if (!stopping.signal.aborted) await updateAgy(stopping.signal);
    } catch (error) {
      shoreLog.warn(`shore: diagnostic retention failed: ${String(error)}`);
    }
  };
  const due = (): void => {
    if (stopping.signal.aborted || running !== undefined) return;
    running = sweep().finally(() => { running = undefined; });
  };
  due();
  const timer = setInterval(due, intervalMs);
  timer.unref?.();
  return { stop: async () => { stopping.abort(); clearInterval(timer); await running; } };
}
