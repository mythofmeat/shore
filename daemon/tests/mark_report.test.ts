import { describe, expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { markReport } from "../src/commands/mark_report.ts";
import { commandOperations } from "../src/commands/registry.ts";
import { recordAttempt, setMark, type AttemptAsked, type MarkInput } from "../src/engine/marks.ts";
import { ledgerFor } from "../src/ledger/record.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { withStorage } from "../src/storage/store.ts";
import { outcomeOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

interface World {
  data: string;
  ledger: string;
  attempt: (attempt: string, at: string, asked?: AttemptAsked, replaces?: string, where?: { character?: string; thread?: string }) => void;
  call: (attempt: string, model: string, effort: string | undefined, at?: string) => void;
  mark: (attempt: string, mark: MarkInput, where?: { character?: string; thread?: string }) => void;
}

async function world(): Promise<World> {
  const data = join(testTmp(`mark-report-${crypto.randomUUID()}`), "data");
  await mkdir(data, { recursive: true });
  initializeDatabase(data);
  const ledgerPath = join(data, "shore.db");
  const ledger = ledgerFor(ledgerPath);
  if (ledger === null) throw new Error("the ledger did not open");
  const scope = (where: { character?: string; thread?: string } = {}) => ({ data, character: where.character ?? "frank", thread: where.thread ?? "main" });
  return {
    data,
    ledger: ledgerPath,
    attempt: (attempt, at, asked = "first", replaces, where) => { recordAttempt(scope(where), { attempt, asked, replaces, at }); },
    call: (attempt, model, effort, at = "2026-11-02T10:00:00Z") => {
      ledger.record({
        provider: "anthropic", model, call_type: "message", character: "frank", finish_reason: "end_turn", thinking_enabled: true, reasoning_effort: effort, attempt,
        usage: { input_tokens: 10, output_tokens: 5, cache_read_tokens: 0, cache_creation_tokens: 0 }, timing: { total_ms: 1500, time_to_first_token_ms: 1 },
      }, () => new Date(at));
    },
    mark: (attempt, mark, where) => { setMark(scope(where), attempt, mark, "2026-11-03T00:00:00.000Z"); },
  };
}

const NOW = Date.parse("2026-11-20T12:00:00Z");

describe("counting what the user thought of replies", () => {
  test("by model and effort, the most attempts first: attempts, those regenerated, and whole-attempt likes and dislikes", async () => {
    const w = await world();
    w.attempt("at_0", "2026-11-02T09:59:00Z");
    w.call("at_0", "claude-two", "max");
    w.attempt("at_1", "2026-11-02T10:00:00Z");
    w.attempt("at_2", "2026-11-02T10:01:00Z", "reroll", "at_1");
    w.attempt("at_3", "2026-11-02T10:02:00Z", "with_reason", "at_2");
    w.attempt("at_4", "2026-11-02T10:03:00Z");
    w.attempt("at_5", "2026-11-02T10:04:00Z");
    w.call("at_1", "claude-one", "high");
    w.call("at_1", "claude-two", "low");
    w.call("at_2", "claude-one", "high");
    w.call("at_3", "claude-two", "max");
    w.call("at_4", "claude-one", "high");
    w.mark("at_1", { kind: "dislike", tags: ["flat"] });
    w.mark("at_2", { kind: "dislike", tags: ["flat", "long"] });
    w.mark("at_3", { kind: "like", tags: ["warm"] });
    w.mark("at_4", { kind: "dislike", phrase: "the", tags: ["long"] });
    w.mark("at_4", { kind: "like" });
    w.mark("at_5", { kind: "like", phrase: "the south bed", tags: ["warm"] });
    const report = markReport({ ledger: w.ledger, timezone: "UTC", now: NOW }, {});
    expect(report).toEqual({
      last: "all", since: null, by: "model",
      rows: [
        { model: "claude-one", effort: "high", week: null, attempts: 3, regenerated: 2, liked: 1, disliked: 2 },
        { model: "claude-two", effort: "max", week: null, attempts: 2, regenerated: 0, liked: 1, disliked: 0 },
        { model: null, effort: null, week: null, attempts: 1, regenerated: 0, liked: 0, disliked: 0 },
      ],
      total: { attempts: 6, regenerated: 2, liked: 2, disliked: 2 },
      tags: [{ kind: "like", tag: "warm", count: 2 }, { kind: "dislike", tag: "flat", count: 2 }, { kind: "dislike", tag: "long", count: 2 }],
    });
  });

  test("by the week the attempt was written in, Monday to Sunday in the zone asked for, oldest first", async () => {
    const w = await world();
    w.attempt("at_sun", "2026-11-08T23:30:00Z");
    w.attempt("at_mon", "2026-11-09T23:30:00Z", "reroll", "at_sun");
    w.attempt("at_next", "2026-11-16T09:00:00Z");
    w.attempt("at_after", "2026-11-17T09:00:00Z");
    const weeks = (localZone: string, timezone = "local") => markReport({ ledger: w.ledger, timezone, now: NOW, options: { localZone } }, { by: "week" }).rows.map((row) => [row.week, row.attempts, row.regenerated, row.model]);
    expect(weeks("UTC")).toEqual([["2026-11-02", 1, 1, null], ["2026-11-09", 1, 0, null], ["2026-11-16", 2, 0, null]]);
    expect(weeks("Europe/Paris")).toEqual([["2026-11-09", 2, 1, null], ["2026-11-16", 2, 0, null]]);
    expect(weeks("Europe/Paris", "utc")).toEqual(weeks("UTC"));
  });

  test("only attempts written in the period, one character's when asked, and none from before attempts recorded how they were asked for", async () => {
    const w = await world();
    w.attempt("at_old", "2026-11-01T10:00:00Z");
    w.attempt("at_new", "2026-11-19T10:00:00.250Z");
    w.attempt("at_ada", "2026-11-19T10:00:00Z", "first", undefined, { character: "ada" });
    w.mark("at_old", { kind: "dislike", tags: ["flat"] });
    w.mark("at_ada", { kind: "like", tags: ["warm"] }, { character: "ada" });
    withStorage(w.data, (db) => db.query("INSERT INTO reply_attempts (character, thread, attempt, asked, replaces, created_at) VALUES ('frank', 'main', 'at_unknown', NULL, NULL, '2026-11-19T11:00:00Z')").run());
    const counted = (args: Parameters<typeof markReport>[1]) => {
      const report = markReport({ ledger: w.ledger, timezone: "UTC", now: NOW }, args);
      return [report.since, report.total.attempts, report.tags.map((tag) => tag.tag)];
    };
    expect(counted({})).toEqual([null, 3, ["warm", "flat"]]);
    expect(counted({ last: "all", character: "frank" })).toEqual([null, 2, ["flat"]]);
    expect(counted({ last: "7d", character: "frank" })).toEqual(["2026-11-13T12:00:00+00:00", 1, []]);
    expect(counted({ last: "1d" })).toEqual(["2026-11-19T12:00:00+00:00", 0, []]);
    expect(counted({ last: "2d" })[1]).toBe(2);
    expect(await outcomeOf(Promise.resolve().then(() => markReport({ ledger: w.ledger, timezone: "UTC", now: NOW }, { last: "fortnight" })))).toThrow("Unknown period \"fortnight\"; expected today, week, month, all, or a duration such as 4h, 7d, 2w, or 1M");
  });

  test("run as an operation, it reads the daemon's ledger in the usage time zone, on the daemon's clock", async () => {
    const w = await world();
    w.attempt("at_1", "2026-11-19T23:30:00Z");
    const session = { dataDir: w.data, config: { app: { usage: { timezone: "utc" } } } };
    const report = await commandOperations.mark_report.invoke({ session, deps: { ledgerPath: w.ledger, now: () => NOW } } as never, { by: "week", last: "today" });
    expect([report.since, report.rows.map((row) => row.week)]).toEqual(["2026-11-20T00:00:00+00:00", []]);
    const later = await commandOperations.mark_report.invoke({ session, deps: { ledgerPath: w.ledger } } as never, { by: "week" });
    expect(later.rows.map((row) => row.week)).toEqual(["2026-11-16"]);
    expect(await outcomeOf(Promise.resolve().then(() => markReport({ ledger: join(w.data, "missing", "deep", "shore.db"), timezone: "UTC" }, {})))).toThrow("Failed to open usage ledger at");
  });
});
