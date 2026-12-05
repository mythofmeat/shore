import type { Database } from "bun:sqlite";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const FINISHED: readonly (readonly [string, string])[] = [
  ["shore/images-out-of-database", "image data inside the database"],
  ["shore/archived-pictures-by-root-with-workspace", "archived pictures that point at absolute paths"],
  ["shore/claude-agent-calls-from-before-its-subscription-default", "Claude Agent calls with no cost recorded"],
  ["shore/wake-calls-from-when-they-were-recorded-as-heartbeats", "wake calls recorded as heartbeats"],
  ["shore/wake-events-and-transcripts-from-when-they-were-filed-under-heartbeat", "wake events and transcripts filed under heartbeat"],
  ["shore/thread-files-became-pins", "thread files that aren't pins yet"],
];

const OLD_PICTURE_DIRS = ["attachments", "tools", "blobs"];

export function markEveryMigrationDone(db: Database): void {
  const mark = db.query("INSERT OR IGNORE INTO migrations(name) VALUES (?1)");
  for (const [name] of FINISHED) mark.run(name);
}

export function unfinishedMigrations(db: Database, data: string): string[] {
  const has = (table: string): boolean => db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name GLOB ?1").get(table) !== null;
  const done = new Set((db.query("SELECT name FROM migrations").all() as { name: string }[]).map((row) => row.name));
  const media = join(data, "media");
  const pictures = (existsSync(media) ? readdirSync(media).sort() : [])
    .flatMap((character) => OLD_PICTURE_DIRS.map((dir) => join(media, character, dir)))
    .filter((dir) => existsSync(dir));
  return [
    ...(has("state_files") ? ["files kept in the database's imitation of a filesystem"] : []),
    ...(has("capture_*") ? ["captured API traffic"] : []),
    ...FINISHED.filter(([name]) => !done.has(name)).map(([, what]) => what),
    ...pictures.map((dir) => `pictures in ${dir}`),
  ];
}
