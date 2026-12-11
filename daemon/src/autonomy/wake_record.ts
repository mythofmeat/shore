import { join } from "node:path";

import { formatWallClock } from "../engine/prompt.ts";
import { budgetStopIn, describeError } from "../llm/errors.ts";
import { shoreLog } from "../log.ts";
import { truncateSummary } from "../notifications.ts";
import { deleteDocument, readDocument, writeDocument } from "../storage/documents.ts";
import type { BackgroundLoopResult, LoopRound } from "./background_loop.ts";
import { spanPhrase } from "./wake_shape.ts";
import type { Texts } from "../texts/texts.ts";

export const LAST_WORDS_CHARS = 1500;
const KEPT_REPLACED = 20;

export function cutLastWords(text: string): string {
  const chars = Array.from(text);
  return chars.length > LAST_WORDS_CHARS ? `${chars.slice(0, LAST_WORDS_CHARS).join("")}… [cut]` : text;
}

export type WakeEnding = { why: "time" | "rounds" | "user" } | { why: "failed"; error: string };

export type WakeStop = (WakeEnding | { why: "interrupted" }) & {
  at: number;
  limitMs: number;
  rounds: number;
  sent: boolean;
  last: string;
};

export interface WakeRecord {
  through?: number;
  stopped?: WakeStop;
}

function read(characterDir: string, file: string): Record<string, unknown> {
  try {
    return JSON.parse(readDocument(join(characterDir, file)) ?? "{}") as Record<string, unknown>;
  } catch (error) {
    shoreLog.error(`shore: could not read ${file} at ${characterDir}: ${String(error)}`);
    return {};
  }
}

function recordFile(thread: string): string {
  return `threads/${thread}/wake.json`;
}

export function keepWakeRecord(characterDir: string, thread: string, record: WakeRecord): void {
  writeDocument(join(characterDir, recordFile(thread)), JSON.stringify(record));
}

export function wakeRecord(characterDir: string, thread: string): WakeRecord {
  return read(characterDir, recordFile(thread));
}

interface Replaced {
  started: number;
  record: WakeRecord;
}

function replacedFile(thread: string): string {
  return `threads/${thread}/wake_replaced.json`;
}

function replacedRecords(characterDir: string, thread: string): Replaced[] {
  return (read(characterDir, replacedFile(thread))["replaced"] as Replaced[] | undefined) ?? [];
}

function keepReplaced(characterDir: string, thread: string, replaced: readonly Replaced[]): void {
  writeDocument(join(characterDir, replacedFile(thread)), JSON.stringify({ replaced }));
}

function putBack(characterDir: string, thread: string, record: WakeRecord): void {
  if (record.through === undefined && record.stopped === undefined) {
    deleteDocument(join(characterDir, recordFile(thread)));
    return;
  }
  keepWakeRecord(characterDir, thread, record);
}

function rolledBack(record: WakeRecord, startedAt: number, openedSince: readonly number[]): WakeRecord {
  const earlier = openedSince.filter((at) => at < startedAt).at(-1);
  const through = record.through === undefined || record.through < startedAt ? record.through : earlier;
  const stopped = record.stopped === undefined || record.stopped.at < startedAt ? record.stopped : undefined;
  return { ...(through === undefined ? {} : { through }), ...(stopped === undefined ? {} : { stopped }) };
}

export function forgetWake(characterDir: string, thread: string, startedAt: number, openedSince: readonly number[]): void {
  if (openedSince.some((at) => at > startedAt)) return;
  const kept = replacedRecords(characterDir, thread);
  const replaced = kept.find((each) => each.started === startedAt);
  if (replaced !== undefined) keepReplaced(characterDir, thread, kept.filter((each) => each.started < startedAt));
  putBack(characterDir, thread, replaced?.record ?? rolledBack(wakeRecord(characterDir, thread), startedAt, openedSince));
}

export class WakeWords {
  last = "";

  heard(round: LoopRound): void {
    if (round.role !== "assistant") return;
    const text = round.blocks.flatMap((block) => block.type === "text" ? [block.text] : []).join("").trim();
    if (text !== "") this.last = text;
  }
}

export function failureText(failure: unknown): string {
  const stop = budgetStopIn(failure);
  return stop === undefined ? truncateSummary(describeError(failure), 200) : stop.summary ?? stop.message;
}

export function stopOf(loop: Pick<BackgroundLoopResult, "timedOut" | "stoppedAt" | "failedRound" | "failure">): WakeEnding | undefined {
  if (loop.timedOut === true) return { why: "time" };
  if (loop.stoppedAt !== undefined) return { why: loop.stoppedAt };
  return loop.failedRound === undefined ? undefined : { why: "failed", error: failureText(loop.failure) };
}

export interface WakeEnd {
  startedAt: number;
  endedAt: number;
  limitMs: number;
  loop: Pick<BackgroundLoopResult, "timedOut" | "stoppedAt" | "failedRound" | "failure" | "rounds">;
  words: WakeWords;
  sent: boolean;
}

export function recordWakeEnd(characterDir: string, thread: string, before: WakeRecord, end: WakeEnd): void {
  keepReplaced(characterDir, thread, [...replacedRecords(characterDir, thread), { started: end.startedAt, record: before }].slice(-KEPT_REPLACED));
  const ending = stopOf(end.loop);
  if (ending === undefined) {
    keepWakeRecord(characterDir, thread, { through: end.startedAt });
    return;
  }
  const stopped: WakeStop = { ...ending, at: end.endedAt, limitMs: end.limitMs, rounds: end.loop.rounds, sent: end.sent, last: cutLastWords(end.words.last) };
  keepWakeRecord(characterDir, thread, { ...(before.through === undefined ? {} : { through: before.through }), stopped });
}

export function wakeStopNote(texts: Texts, stop: WakeStop, userName: string, timeZone: string): string | undefined {
  const values = {
    at: formatWallClock(texts, stop.at, timeZone),
    rounds: stop.rounds === 1 ? "1 round" : `${String(stop.rounds)} rounds`,
    sent: stop.sent ? "yes" : undefined,
    user: userName,
    last: stop.last,
  };
  if (stop.why === "time") return texts.render("last_wake_time", { ...values, limit: spanPhrase(texts, stop.limitMs) });
  if (stop.why === "failed") return texts.render("last_wake_failed", { ...values, error: stop.error });
  return texts.render(`last_wake_${stop.why}`, values);
}
