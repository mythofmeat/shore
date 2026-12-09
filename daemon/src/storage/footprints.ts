import { shoreLog } from "../log.ts";
import { withStorage } from "./store.ts";

export type FootprintKind = "session" | "agy" | "message" | "commit";

export interface Footprint {
  thread: string;
  turn: string;
  kind: FootprintKind;
  value: string;
  at: string;
}

export interface TurnScope {
  character: string;
  thread: string;
  turn?: string | undefined;
}

export const WAKE_TURN_PREFIX = "wake ";

export function wakeTurn(at: string): string {
  return `${WAKE_TURN_PREFIX}${at}`;
}

const PART_SEPARATOR = "\u0000";

export function messageFootprint(thread: string, msgId: string): string {
  return `${thread}${PART_SEPARATOR}${msgId}`;
}

export function footprintParts(value: string): [string, string] {
  const cut = value.lastIndexOf(PART_SEPARATOR);
  return [value.slice(0, Math.max(cut, 0)), value.slice(cut + 1)];
}

export function turnOf(context: { turn?: string | undefined; attempt?: string | undefined } | undefined): string | undefined {
  return context?.turn ?? context?.attempt;
}

export function noteFootprint(data: string, scope: TurnScope, kind: FootprintKind, value: string, at = new Date().toISOString()): void {
  try {
    withStorage(data, (db) => db.query(`INSERT INTO turn_footprints(character, thread, turn, kind, value, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
      ON CONFLICT(character, thread, turn, kind, value) DO NOTHING`).run(scope.character, scope.thread, scope.turn ?? "", kind, value, at));
  } catch (error) {
    shoreLog.warn(`shore: could not note what a turn in ${scope.character}'s "${scope.thread}" made, so purging it may leave that behind: ${String(error)}`);
  }
}

export interface FootprintQuery {
  character: string;
  thread: string;
  turns: readonly string[];
  since?: string | undefined;
  kinds?: readonly FootprintKind[];
}

export function footprintsOf(data: string, query: FootprintQuery): Footprint[] {
  return withStorage(data, (db) => db.query(`SELECT thread, turn, kind, value, at FROM turn_footprints
    WHERE character = ?1 AND thread = ?2
      AND (turn IN (SELECT value FROM json_each(?3)) OR (?4 IS NOT NULL AND julianday(at) >= julianday(?4)))
      AND (?5 IS NULL OR kind IN (SELECT value FROM json_each(?5)))
    ORDER BY at`).all(query.character, query.thread, JSON.stringify(query.turns), query.since ?? null,
    query.kinds === undefined ? null : JSON.stringify(query.kinds)) as Footprint[]);
}

export function forgetFootprints(data: string, character: string, thread: string, turns: readonly string[]): number {
  return withStorage(data, (db) => db.query("DELETE FROM turn_footprints WHERE character = ?1 AND thread = ?2 AND turn IN (SELECT value FROM json_each(?3))")
    .run(character, thread, JSON.stringify(turns)).changes);
}
