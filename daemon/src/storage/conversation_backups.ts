import { shoreLog } from "../log.ts";
import { hasLegacyState } from "./legacy_state.ts";
import { databasePath, withStorage } from "./store.ts";

const STAMP = "[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]-[0-9][0-9]-[0-9][0-9]-[0-9][0-9][0-9]Z";

export function forgetConversationBackups(data: string): void {
  const removed = withStorage(data, (db) => hasLegacyState(db) ? db.query("DELETE FROM state_files WHERE path GLOB ?1 AND path NOT GLOB '*.quarantine.*'").run(`*/backups/*.${STAMP}`).changes : 0);
  if (removed > 0) shoreLog.info(`shore: removed ${String(removed)} old copies of conversations from ${databasePath(data)}, which Shore no longer keeps`);
}
