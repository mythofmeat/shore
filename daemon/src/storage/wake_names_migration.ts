import type { Database } from "bun:sqlite";

const TABLES_WITH_A_CALL_TYPE = ["calls", "call_attempts"];

export function renameHeartbeatCallTypes(db: Database): void {
  for (const table of TABLES_WITH_A_CALL_TYPE) {
    db.run(`UPDATE ${table} SET call_type = 'wake' || substr(call_type, 10) WHERE call_type IN ('heartbeat', 'heartbeat_tool_loop')`);
  }
}

export function refileHeartbeatEvents(db: Database): void {
  db.run("UPDATE events SET kind = 'wake' WHERE kind = 'heartbeat'");
}
