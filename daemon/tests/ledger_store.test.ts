import { Database } from "bun:sqlite";
import { afterEach, expect, setSystemTime, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { join } from "node:path";

import {
  isSubscriptionCall,
  isSubscriptionProvider,
  Ledger,
  PRICING_TTL_MS,
  setNanoGptSubscription,
  setNanoGptSubscriptionState,
  setSubscriptionProviders,
  type RecordCall,
  type Usage,
} from "../src/ledger/store.ts";
import type { NanoGptSubscriptionState } from "../src/llm/nanogpt_subscription.ts";
import { testTmp } from "./support/tmp.ts";

const T = Date.parse("2026-03-18T12:00:00Z");
const MINUTE = 60_000;

const ledgers: Ledger[] = [];

afterEach(() => {
  for (const ledger of ledgers.splice(0)) ledger.close();
  setSystemTime();
  setSubscriptionProviders(["opencode-go", "opencode"]);
  setNanoGptSubscription([], undefined);
});

function scratch(): string {
  return mkdtempSync(testTmp("ledger-store-"));
}

function kept(ledger: Ledger): Ledger {
  ledgers.push(ledger);
  return ledger;
}

function memory(): Ledger {
  return kept(Ledger.create(":memory:"));
}

function call(over: Partial<RecordCall> = {}, used: Partial<Usage> = {}): RecordCall {
  return {
    provider: "anthropic",
    model: "claude-opus-4-6",
    call_type: "message",
    character: "ada",
    usage: { input_tokens: 10, output_tokens: 5, cache_read_tokens: 0, cache_creation_tokens: 0, ...used },
    timing: { total_ms: 100, time_to_first_token_ms: 10 },
    finish_reason: "end_turn",
    thinking_enabled: false,
    ...over,
  };
}

const at = (ms: number) => (): Date => new Date(ms);

const WARM = { cache_read_tokens: 1000 };
const DROPPED = { cache_read_tokens: 100, cache_creation_tokens: 5000 };
const REWRITE = { cache_creation_tokens: 1000 };

function priceAt(ledger: Ledger, fetchedAt: number): void {
  ledger.database.query(
    "INSERT OR REPLACE INTO pricing (model_id, input_per_token, output_per_token, cache_read_per_token, cache_write_per_token, fetched_at) VALUES ('other/m', 0.001, 0.002, 0, 0, ?1)",
  ).run(new Date(fetchedAt).toISOString());
}

test("subscription providers are the ones last set, with a character's own list taking over for that character", () => {
  setSubscriptionProviders(["acme"], [["ada", ["zeta"]]]);
  expect(isSubscriptionProvider("acme")).toBe(true);
  expect(isSubscriptionProvider("opencode")).toBe(false);
  expect(isSubscriptionProvider("zeta", "ada")).toBe(true);
  expect(isSubscriptionProvider("acme", "ada")).toBe(false);
  expect(isSubscriptionProvider("acme", "bo")).toBe(true);
});

test("a NanoGPT subscription covers a model only while it is active, in good standing and fresh", () => {
  const fresh: NanoGptSubscriptionState = { version: 1, fetched_at: new Date(T - MINUTE).toISOString(), active: true, state: "active" };
  setNanoGptSubscription(["covered"], undefined);
  expect(isSubscriptionCall("nanogpt", "covered", T)).toBe(false);
  setNanoGptSubscription(["covered"], fresh);
  expect(isSubscriptionCall("nanogpt", "covered", T)).toBe(true);
  expect(isSubscriptionCall("nanogpt", "other", T)).toBe(false);
  expect(isSubscriptionCall("nanogpt", "covered", T + 10 * MINUTE)).toBe(false);
  setNanoGptSubscriptionState({ ...fresh, active: false });
  expect(isSubscriptionCall("nanogpt", "covered", T)).toBe(false);
  setNanoGptSubscriptionState({ ...fresh, state: "grace" });
  expect(isSubscriptionCall("nanogpt", "covered", T)).toBe(false);
  setNanoGptSubscriptionState(undefined);
  expect(isSubscriptionCall("nanogpt", "covered", T)).toBe(false);
});

test("a finished attempt keeps why it failed, trimmed and cut at 500 characters, a stock reason when none is given, and nothing when it didn't fail", () => {
  const ledger = memory();
  const finish = (finish_reason: string, error?: string): unknown => {
    const id = ledger.beginAttempt({ provider: "anthropic", model: "claude-opus-4-6", call_type: "message", character: "ada" });
    ledger.record(call({ finish_reason, ...(error === undefined ? {} : { error }) }), at(T), id);
    return ledger.database.query("SELECT status, error FROM call_attempts WHERE id = ?1").get(id);
  };
  const long = `${"a".repeat(499)}b`;
  expect([
    finish("end_turn", "ignored"),
    finish("cancelled"),
    finish("error"),
    finish("error", "   "),
    finish("error", " boom "),
    finish("error", long),
    finish("error", `${long}c`),
  ]).toEqual([
    { status: "completed", error: null },
    { status: "cancelled", error: null },
    { status: "error", error: "provider call failed" },
    { status: "error", error: "provider call failed" },
    { status: "error", error: "boom" },
    { status: "error", error: long },
    { status: "error", error: `${long}…` },
  ]);
});

test("a recorded call comes back with its row id, which a finished attempt points at", () => {
  const ledger = memory();
  const first = ledger.record(call(), at(T));
  const id = ledger.beginAttempt({ provider: "anthropic", model: "claude-opus-4-6", call_type: "message", character: "ada" });
  const second = ledger.record(call({ output_tokens_estimated: true }), at(T), id);
  expect([first.id, second.id, second.output_tokens_estimated]).toEqual([1, 2, 1]);
  expect(ledger.database.query("SELECT call_id FROM call_attempts WHERE id = ?1").get(id)).toEqual({ call_id: 2 });
});

test("a new ledger waits on a busy database, writes ahead, vacuums incrementally, and an opened one waits too", () => {
  const path = join(scratch(), "ledger.db");
  const created = kept(Ledger.create(path));
  const pragma = (ledger: Ledger, name: string): unknown => ledger.database.query(`PRAGMA ${name}`).get();
  expect([pragma(created, "busy_timeout"), pragma(created, "journal_mode"), pragma(created, "auto_vacuum")]).toEqual([
    { timeout: 5000 }, { journal_mode: "wal" }, { auto_vacuum: 2 },
  ]);
  expect(pragma(kept(Ledger.open(path)), "busy_timeout")).toEqual({ timeout: 5000 });
});

test("opening a ledger that isn't there fails without creating it", () => {
  const path = join(scratch(), "missing.db");
  expect(() => Ledger.open(path)).toThrow();
  expect(existsSync(path)).toBe(false);
});

test("opening a database without the calls table is refused, and the database is left closed", () => {
  const path = join(scratch(), "other.db");
  const other = new Database(path);
  other.run("CREATE TABLE other (x)");
  other.close();
  const openFiles = (): number => readdirSync("/dev/fd").length;
  const before = openFiles();
  for (let attempt = 0; attempt < 20; attempt++) {
    expect(() => Ledger.open(path)).toThrow(`${path} has no 'calls' table — the daemon owns the schema and creates it`);
  }
  expect(openFiles() - before).toBeLessThan(10);
});

test("an Anthropic cache counts as warm for an hour by default, or for the TTL the ledger is given", () => {
  const ledger = memory();
  ledger.record(call({}, WARM), at(T));
  const lapsed = ledger.record(call({}, REWRITE), at(T + 3_601_000));
  ledger.setCacheTtlSecs(300);
  ledger.record(call({ character: "bo" }, WARM), at(T));
  const short = ledger.record(call({ character: "bo" }, REWRITE), at(T + 301_000));
  ledger.setCacheTtlSecs(3600);
  ledger.record(call({ character: "cy" }, WARM), at(T));
  const held = ledger.record(call({ character: "cy" }, REWRITE), at(T + 1_000_000));
  expect([lapsed.cache_anomaly, short.cache_anomaly, held.cache_anomaly]).toEqual([null, null, "unexpected_write"]);
});

test("after a restart, a character's first call picks its cache up from the last Anthropic call in the ledger", () => {
  const path = join(scratch(), "ledger.db");
  setSystemTime(new Date(T + MINUTE));
  const before = Ledger.create(path);
  before.record(call({ thinking_enabled: true, tool_surface: "tools-a" }, WARM), at(T));
  before.close();
  const after = kept(Ledger.open(path));
  const row = after.record(call({ thinking_enabled: true, tool_surface: "tools-a" }, DROPPED), at(T + MINUTE));
  expect([row.cache_state, row.cache_anomaly]).toEqual(["cold", "unexpected_write"]);
});

test("a character's cache carries from call to call, so a lapse within the keepalive window is a missed keepalive", () => {
  const ledger = memory();
  ledger.record(call({ keepalive_window_secs: 7200 }, WARM), at(T));
  const row = ledger.record(call({}, REWRITE), at(T + 3_700_000));
  expect([row.cache_state, row.cache_anomaly]).toEqual(["warm", "keepalive_miss"]);
});

test("a cancelled call and a call that failed before reporting any cache use are left out of cache tracking, saying why", () => {
  const ledger = memory();
  ledger.record(call({}, WARM), at(T));
  const rows = [
    ledger.record(call({ finish_reason: "cancelled" }, { cache_creation_tokens: 5000 }), at(T + 1000)),
    ledger.record(call({ finish_reason: "error" }), at(T + 2000)),
    ledger.record(call({ finish_reason: "error" }, WARM), at(T + 3000)),
    ledger.record(call({}, WARM), at(T + 4000)),
  ];
  expect(rows.map((row) => [row.cache_state, row.cache_anomaly, row.cache_state_reason])).toEqual([
    [null, null, "cancelled"],
    [null, null, "errored_before_usage"],
    ["warm", null, null],
    ["warm", null, null],
  ]);
});

test("a call priced outside Anthropic is warm or cold by the cache it reports, and says when it reports none, while Anthropic models through a router are tracked", () => {
  const ledger = memory();
  const foreign = (used: Partial<Usage>): unknown[] => {
    const row = ledger.record(call({ provider: "openai", model: "gpt-x" }, used), at(T));
    return [row.cache_state, row.cache_anomaly, row.cache_state_reason];
  };
  expect([foreign({}), foreign({ cache_read_tokens: 1 }), foreign({ cache_creation_tokens: 1 })]).toEqual([
    [null, null, "provider_reports_no_cache"],
    ["warm", null, null],
    ["cold", null, null],
  ]);
  const routed = ledger.record(call({ character: "bo", provider: "openrouter", model: "anthropic/claude-opus-4.6" }), at(T));
  expect([routed.cache_state, routed.cache_state_reason]).toEqual(["cold", null]);
});

test("a compaction by another provider leaves the character's Anthropic cache cold", () => {
  const ledger = memory();
  ledger.record(call({}, WARM), at(T));
  ledger.record(call({ provider: "openai", model: "gpt-x", call_type: "compaction" }), at(T + 1000));
  const row = ledger.record(call({}, DROPPED), at(T + 2000));
  expect([row.cache_state, row.cache_anomaly]).toEqual(["warm", null]);
});

test("another provider's chat turns count as activity, so a later lapse past the keepalive window isn't a missed keepalive", () => {
  const anomalies = ["message", "tool_loop", "wake"].map((callType) => {
    const ledger = memory();
    ledger.record(call({ provider: "openai", model: "gpt-x", call_type: callType }), at(T));
    ledger.record(call({ call_type: "wake", keepalive_window_secs: 7200 }, WARM), at(T + 10_000));
    return ledger.record(call({ call_type: "wake" }, REWRITE), at(T + 7_300_000)).cache_anomaly;
  });
  expect(anomalies).toEqual([null, null, "keepalive_miss"]);
});

test("a subscription call costs nothing whatever the provider reports, a reported cost is kept, and otherwise the catalog prices the call", () => {
  setSubscriptionProviders(["acme"]);
  const ledger = memory();
  priceAt(ledger, Date.now());
  const rows = [
    ledger.record(call({ provider: "acme", model: "m" }, { total_cost_usd: 5 }), at(T)),
    ledger.record(call({ provider: "other", model: "m", subscription: true }, { total_cost_usd: 5 }), at(T)),
    ledger.record(call({ provider: "other", model: "m" }, { total_cost_usd: 5 }), at(T)),
    ledger.record(call({ provider: "other", model: "m" }), at(T)),
  ];
  expect(rows.map((row) => [row.cost_source, row.total_cost, row.input_cost])).toEqual([
    ["subscription", 0, null],
    ["subscription", 0, null],
    ["provider_reported", 5, null],
    ["pricing_catalog", 0.02, 0.01],
  ]);
});

test("a call records whether thinking was on, whether its output was estimated, and how many thinking blocks were dropped", () => {
  const ledger = memory();
  const rows = [
    ledger.record(call({ thinking_enabled: true, output_tokens_estimated: true, thinking_dropped: 3 }), at(T)),
    ledger.record(call(), at(T)),
  ];
  expect(rows.map((row) => [row.thinking_enabled, row.output_tokens_estimated, row.thinking_dropped])).toEqual([[1, 1, 3], [0, 0, 0]]);
});

test("catalog pricing prices calls until it is a day old", () => {
  setSystemTime(new Date(T));
  const ledger = memory();
  priceAt(ledger, T - PRICING_TTL_MS + 1);
  const fresh = ledger.record(call({ provider: "other", model: "m" }), at(T));
  priceAt(ledger, T - PRICING_TTL_MS);
  const stale = ledger.record(call({ provider: "other", model: "m" }), at(T));
  expect([fresh.total_cost, stale.total_cost]).toEqual([0.02, null]);
});
