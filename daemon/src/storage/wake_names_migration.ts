import type { Database } from "bun:sqlite";

const TABLES_WITH_A_CALL_TYPE = ["calls", "call_attempts"];

export function renameHeartbeatCallTypes(db: Database): number {
  return TABLES_WITH_A_CALL_TYPE.reduce((total, table) => total + db.query(
    `UPDATE ${table} SET call_type = 'wake' || substr(call_type, 10) WHERE call_type IN ('heartbeat', 'heartbeat_tool_loop')`,
  ).run().changes, 0);
}

export function refileHeartbeatEvents(db: Database): number {
  return db.query("UPDATE events SET kind = 'wake' WHERE kind = 'heartbeat'").run().changes;
}
