import { CallStore } from "../call_store.ts";
import { pruneSdkSessions } from "../llm/providers/agent_session_retention.ts";
import { sharedAgyConnection } from "../llm/providers/agy_connection.ts";
import { claudeConfigDirs } from "../ledger/plan_limits.ts";
import { shoreLog } from "../log.ts";
import type { SnapshotGate } from "../snapshot_gate.ts";
import { openStorage, pack, unpack } from "./store.ts";
import { letOthersRun } from "../util/let_others_run.ts";

export const DIAGNOSTIC_RETENTION_MS = 30 * 24 * 3_600_000;
const SWEEP_INTERVAL_MS = 24 * 3_600_000;

export interface RetentionStats {
  captures: number;
  wakeEvents: number;
  subagentTraces: number;
  unreadableTraces: number;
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
        subagentTraces: 0,
        unreadableTraces: 0,
      };
      let cursor = 0;
      for (;;) {
        const rows = db.query(`SELECT id FROM events WHERE kind = 'subagent'
          AND id > ?1 AND julianday(timestamp) < julianday(?2) ORDER BY id LIMIT 128`)
          .all(cursor, cutoffIso) as { id: number }[];
        if (rows.length === 0) break;
        for (const { id } of rows) {
          cursor = id;
          const row = db.query("SELECT content FROM events WHERE id = ?1").get(id) as { content: Uint8Array };
          let trace: Record<string, unknown> | null;
          try {
            trace = JSON.parse(unpack(row.content)) as Record<string, unknown> | null;
            if (typeof trace?.["subagent"] !== "string" || typeof trace["parent_tool_use_id"] !== "string" || !Array.isArray(trace["messages"])) {
              throw new Error("Invalid trace");
            }
          } catch {
            stats.unreadableTraces += 1;
            continue;
          }
          db.query("UPDATE events SET kind = 'subagent_result', content = ?1 WHERE id = ?2")
            .run(pack(JSON.stringify({ ...trace, messages: [], messages_expired: true })), id);
          stats.subagentTraces += 1;
        }
      }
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
        if (stats.captures + stats.wakeEvents + stats.subagentTraces > 0) {
          shoreLog.info(`shore: diagnostic retention removed ${stats.captures} captures and ${stats.wakeEvents} wake events; retained results for ${stats.subagentTraces} expired subagent traces`);
        }
        if (stats.unreadableTraces > 0) shoreLog.warn(`shore: diagnostic retention preserved ${stats.unreadableTraces} unreadable subagent traces`);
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
