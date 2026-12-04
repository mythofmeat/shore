import type { Database } from "bun:sqlite";

export const migrationDone = (db: Database, name: string): boolean =>
  db.query("SELECT 1 FROM migrations WHERE name = ?1").get(name) !== null;

export function markMigrationDone(db: Database, name: string): void {
  db.query("INSERT OR IGNORE INTO migrations(name) VALUES (?1)").run(name);
}
