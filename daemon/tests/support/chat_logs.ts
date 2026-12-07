import { Database } from "bun:sqlite";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";

import { MAIN_THREAD, threadDataDir } from "../../src/config/dirs.ts";
import { HISTORY_DB_FILE } from "../../src/engine/history_store.ts";
import { HISTORY_INDEX_FILE, refreshHistoryIndex } from "../../src/memory/history_index.ts";
import { testTmp } from "./tmp.ts";

export async function chatLogs(data: string, character: string, zone = "UTC"): Promise<Database> {
  const path = join(mkdtempSync(testTmp("chat-logs-")), HISTORY_INDEX_FILE);
  await refreshHistoryIndex({ character, dbPath: join(data, HISTORY_DB_FILE), mainConversationDir: threadDataDir(data, character, MAIN_THREAD) }, path, { zone });
  return new Database(path, { readonly: true });
}

export async function chatLogRows<T>(data: string, character: string, sql: string, zone = "UTC"): Promise<T[]> {
  const db = await chatLogs(data, character, zone);
  try {
    return db.query(sql).all() as T[];
  } finally {
    db.close();
  }
}
