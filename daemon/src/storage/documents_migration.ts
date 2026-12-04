import { existsSync } from "node:fs";
import { join } from "node:path";

import { shoreLog } from "../log.ts";
import { writeDocument } from "./documents.ts";
import { databasePath, unpack, withStorage } from "./store.ts";

const DOCUMENTS = ["halt.json", "presence.json", "last_seen.json", "web_preferences.json", "texts_seen.json", "matrix/*"];

export function moveDocumentsOutOfDatabase(data: string): void {
  const moved = withStorage(data, (db) => {
    const rows = db.query("SELECT path, content FROM state_files WHERE EXISTS (SELECT 1 FROM json_each(?1) WHERE state_files.path GLOB json_each.value)")
      .all(JSON.stringify(DOCUMENTS)) as { path: string; content: Uint8Array }[];
    for (const row of rows) {
      const target = join(data, row.path);
      if (!existsSync(target)) writeDocument(target, unpack(row.content));
    }
    db.transaction(() => {
      for (const row of rows) db.query("DELETE FROM state_files WHERE path = ?1").run(row.path);
    })();
    return rows.length;
  });
  if (moved > 0) shoreLog.info(`shore: moved ${String(moved)} files Shore keeps for itself out of ${databasePath(data)} into ${data}`);
}
