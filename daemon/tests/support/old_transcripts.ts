import { zstdCompressSync } from "node:zlib";
import type { CallStore } from "../../src/call_store.ts";

export interface OldTranscript {
  ts: Date;
  source: string;
  character?: string;
  thread?: string;
  turn?: string;
  iteration: number;
  entry_json: string;
}

export function oldTranscript(store: CallStore, entry: OldTranscript): number {
  store.database.query(
    `INSERT INTO capture_transcripts (ts, ts_unix, source, character, iteration, entry_zstd, thread, turn)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
  ).run(entry.ts.toISOString(), Math.floor(entry.ts.getTime() / 1000), entry.source, entry.character ?? null, entry.iteration, zstdCompressSync(entry.entry_json), entry.thread ?? null, entry.turn ?? null);
  return (store.database.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id;
}
