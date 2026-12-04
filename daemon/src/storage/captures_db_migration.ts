import { statSync } from "node:fs";

import { shoreLog } from "../log.ts";
import { megabytes, secondsSince } from "./log_units.ts";
import { databasePath, openStorage } from "./store.ts";

const CAPTURE_TABLES = ["capture_http_calls", "capture_calls", "capture_transcripts", "capture_payloads", "capture_blobs"];

export function moveCapturesOutOfDatabase(data: string): void {
  const path = databasePath(data);
  const db = openStorage(data);
  try {
    const present = CAPTURE_TABLES.filter((table) => db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1").get(table) !== null);
    if (present.length === 0) return;
    const before = statSync(path).size;
    const started = performance.now();
    db.transaction(() => {
      for (const table of present) db.run(`DROP TABLE ${table}`);
    })();
    db.run("PRAGMA incremental_vacuum;");
    db.run("PRAGMA wal_checkpoint(TRUNCATE);");
    shoreLog.info(
      `shore: removed captured API traffic from ${path} in ${secondsSince(started)} s: ${megabytes(before)} MB -> ${megabytes(statSync(path).size)} MB; ` +
        "new captures are kept in the cache folder, and the ones already taken are gone",
    );
  } finally {
    db.close();
  }
}
