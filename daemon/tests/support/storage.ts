import { basename, dirname } from "node:path";
import { MAIN_THREAD } from "../../src/config/dirs.ts";
import { keepSnapshotFile } from "../../src/memory/deferred_edits.ts";
import { characterScope, insertEvent, unpack, withStorage } from "../../src/storage/store.ts";

export function writePromptSnapshotFile(characterDir: string, name: string, content: string, thread = MAIN_THREAD): void {
  keepSnapshotFile(characterDir, thread, name, content);
  keepSnapshotFile(characterDir, thread, ".snapshot", "1");
}

export function readPromptSnapshotFile(characterDir: string, name: string, thread = MAIN_THREAD): string | undefined {
  const { data, character } = characterScope(characterDir);
  const row = withStorage(data, (db) => db.query("SELECT content FROM prompt_snapshots WHERE character = ?1 AND thread = ?2 AND name = ?3").get(character, thread, name) as { content: Uint8Array } | null);
  return row === null ? undefined : unpack(row.content);
}

export function seedWakeEvents(characterDir: string, lines: string): void {
  withStorage(dirname(characterDir), db => db.transaction(() => {
    for (const content of lines.split("\n").filter(line => line !== "")) {
      insertEvent(db, { character: basename(characterDir), kind: "wake", timestamp: "", content });
    }
  })());
}
