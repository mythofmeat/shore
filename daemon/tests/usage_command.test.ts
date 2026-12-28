import { afterEach, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { CallStore } from "../src/call_store.ts";
import { CommandError } from "../src/commands/errors.ts";
import { usage } from "../src/commands/usage.ts";
import { writeReminders } from "../src/engine/reminders.ts";
import { archiveThread, createThread } from "../src/engine/threads.ts";
import { closeLedgers } from "../src/ledger/record.ts";
import { Ledger } from "../src/ledger/store.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { closeStorageConnections, databasePath } from "../src/storage/store.ts";
import { freshLedger, type LedgerFixture } from "./support/ledger_fixture.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

const fixtures: LedgerFixture[] = [];

afterEach(() => {
  closeLedgers();
  closeStorageConnections();
  for (const fixture of fixtures.splice(0)) fixture.cleanup();
});

function ledger(): string {
  const fixture = freshLedger();
  fixtures.push(fixture);
  return fixture.path;
}

function limited(): CallStore {
  const store = CallStore.openInMemory();
  store.recordHttpCall({
    call_id: "limits", seq: 0, ts: new Date("2026-12-01T12:00:00Z"), character: "ada", call_type: "message", rid: "limits", method: "POST",
    url: "https://api.anthropic.com/v1/messages", status: 200, status_text: "OK", duration_ms: 1, request_headers: [], request_body: new Uint8Array(),
    response_headers: [["anthropic-ratelimit-requests-limit", "1000"], ["anthropic-ratelimit-requests-remaining", "12"], ["anthropic-ratelimit-requests-reset", "2099-01-01T00:00:00Z"]],
    response_body: new Uint8Array(),
  });
  return store;
}

async function refusal(promise: Promise<unknown>): Promise<unknown> {
  const error = await rejectionOf(promise);
  return error instanceof CommandError ? [error.code, error.message] : error;
}

test("the usage report shows the rate limits the providers' last replies carried, and none without a call store", async () => {
  const path = ledger();
  const report = await usage({ ledger: path, usage: {}, callStore: limited(), dataDir: "" }, {});
  expect("rate_limits" in report && report.rate_limits.map((reading) => reading.host)).toEqual(["api.anthropic.com"]);
  const bare = await usage({ ledger: path, usage: {}, dataDir: "" }, {});
  expect("rate_limits" in bare && bare.rate_limits).toEqual([]);
});

test("usage by reminder gives each reminder's note as it is now, or as it was at the last wake of one that is gone, and nothing where there is none, nor for a key that is named like one", async () => {
  const dataDir = join(testTmp(`usage-notes-${crypto.randomUUID()}`), "data");
  mkdirSync(dataDir, { recursive: true });
  initializeDatabase(dataDir);
  const path = databasePath(dataDir);
  const recording = Ledger.open(path);
  for (const [character, trigger] of [["ada", "#1"], ["ada", "#2"], ["ada", "#3"], ["ada", "free-time"], ["bea", "#1"], ["gone", "#1"], ["ada", undefined]] as const) {
    recording.record({
      ...(trigger === undefined ? { provider: "ada", api_key_name: "#1" } : { provider: "anthropic" }), model: "claude-x", call_type: "wake", character, trigger, finish_reason: "end_turn", thinking_enabled: false,
      usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0 }, timing: { total_ms: 1, time_to_first_token_ms: 1 },
    });
  }
  recording.close();
  const at = (day: number) => `2026-11-${String(day)}T09:00:00.000Z`;
  for (const [id, reminder, day, note] of [["last", 2, 19, "Water the roses"], ["first", 2, 18, "Water the beans"], ["old", 1, 18, "Before it was changed"]] as const) {
    await createThread(dataDir, "ada", id, at(day), { created_by: "character", wake: { reminder, note, at: at(day) } });
  }
  await createThread(dataDir, "ada", "plain", at(19));
  await archiveThread(dataDir, "ada", "last", { now: () => at(20) });
  writeReminders(dataDir, "ada", { version: 1, next_id: 4, reminders: [{ id: 1, at: at(30), note: "Free time", created_at: at(17), created_by: "user" }] });
  writeReminders(dataDir, "bea", { version: 1, next_id: 2, reminders: [{ id: 1, at: at(30), note: "Bea's own", created_at: at(17), created_by: "user" }] });
  const report = await usage({ ledger: path, usage: {}, dataDir }, { last: "all", group_by: "reminder" });
  expect(report.mode === "summary_by" && report.summary.map(({ group, note }) => [group, note])).toEqual([
    ["ada #1", "Free time"], ["ada #2", "Water the roses"], ["ada #3", undefined], ["ada free-time", undefined], ["bea #1", "Bea's own"], ["gone #1", undefined], ["unknown", undefined],
  ]);
  const byKey = await usage({ ledger: path, usage: {}, dataDir }, { last: "all", group_by: "api_key" });
  expect(byKey.mode === "summary_by" && byKey.summary.map((row) => [row.group, "note" in row])).toEqual([["anthropic unknown", false], ["ada #1", false]]);
});

test("a grouping the report doesn't know is the caller's mistake, and a ledger it can't open is the daemon's, each saying why", async () => {
  expect(await refusal(usage({ ledger: ledger(), usage: {}, dataDir: "" }, { group_by: "colour" })))
    .toEqual(["invalid_request", "unknown usage dimension 'colour' (expected one of model, provider, call_type, kind, api_key, cost_source, reminder)"]);
  const folder = join(ledger(), "..", "a-folder");
  mkdirSync(folder);
  expect(await refusal(usage({ ledger: folder, usage: {}, dataDir: "" }, {}))).toEqual(["internal_error", `cannot open ledger at ${folder}`]);
});
