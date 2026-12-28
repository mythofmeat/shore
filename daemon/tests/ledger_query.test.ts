import type { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";

import {
  allCostRows,
  anomalyCounts,
  cacheCoverage,
  costSourceTotals,
  exportTsv,
  nullCostRows,
  queryAnomalies,
  recentCallCost,
  usageCostEntries,
  usageSummaryBy,
  usageTotals,
  warmStreak,
} from "../src/ledger/query.ts";
import { Ledger } from "../src/ledger/store.ts";

const ledgers: Ledger[] = [];

afterEach(() => {
  for (const ledger of ledgers.splice(0)) ledger.close();
});

type Row = Record<string, string | number | null>;

const BASE: Row = {
  ts: "2026-03-18T12:00:00+00:00",
  character: "ada",
  provider: "anthropic",
  api_key_name: "default",
  model: "claude-opus-4-6",
  call_type: "message",
  input_tokens: 10,
  output_tokens: 5,
  cache_read_tokens: 0,
  cache_write_tokens: 0,
  total_ms: 100,
  ttft_ms: 10,
  finish_reason: "end_turn",
  thinking_enabled: 0,
  total_cost: 1,
};

function ledgerWith(...rows: Row[]): Database {
  const ledger = Ledger.create(":memory:");
  ledgers.push(ledger);
  const db = ledger.database;
  for (const over of rows) {
    const row = { ...BASE, ...over };
    const columns = Object.keys(row);
    db.query(`INSERT INTO calls (${columns.join(", ")}) VALUES (${columns.map((_, i) => `?${String(i + 1)}`).join(", ")})`)
      .run(...Object.values(row));
  }
  return db;
}

test("a filter keeps only the calls in its time span and of its character, provider, key, model and call type", () => {
  const db = ledgerWith(
    { ts: "2026-03-18T09:00:00+00:00" },
    { ts: "2026-03-18T10:00:00+00:00", character: "nova" },
    { ts: "2026-03-18T11:00:00+00:00", provider: "deepseek" },
    { ts: "2026-03-18T12:00:00+00:00", api_key_name: null },
    { ts: "2026-03-18T13:00:00+00:00", model: "claude-haiku-4-5" },
    { ts: "2026-03-18T14:00:00+00:00", call_type: "wake" },
  );
  const calls = (filter: Parameters<typeof usageTotals>[1]): number => usageTotals(db, filter).call_count;
  expect(calls({})).toBe(6);
  expect(calls({ since: "2026-03-18T10:00:00+00:00", until: "2026-03-18T12:00:00+00:00" })).toBe(3);
  expect(calls({ character: "nova" })).toBe(1);
  expect(calls({ provider: "deepseek" })).toBe(1);
  expect(calls({ api_key_name: "unknown" })).toBe(1);
  expect(calls({ model: "claude-haiku-4-5" })).toBe(1);
  expect([calls({ model: "claude-opus-4-6" }), calls({ model: "anthropic:claude-opus-4-6" }), calls({ model: "deepseek:claude-opus-4-6" })]).toEqual([5, 4, 1]);
  expect(calls({ call_type: "wake" })).toBe(1);
  expect(calls({ character: "ada", model: "claude-opus-4-6", call_type: "message" })).toBe(3);
});

test("cost sources each total their calls, their unpriced calls and their cost, costliest first", () => {
  const db = ledgerWith(
    { cost_source: "provider_reported", total_cost: 2 },
    { cost_source: "pricing_catalog", total_cost: 0.5 },
    { cost_source: "pricing_catalog", total_cost: null },
    { cost_source: null, total_cost: null },
  );
  expect(costSourceTotals(db, {})).toEqual([
    { cost_source: "provider_reported", calls: 1, unpriced_calls: 0, total_cost: 2 },
    { cost_source: "pricing_catalog", calls: 2, unpriced_calls: 1, total_cost: 0.5 },
    { cost_source: "unknown", calls: 1, unpriced_calls: 1, total_cost: 0 },
  ]);
});

test("cache anomalies and cache states are counted with the tokens they read and wrote, commonest first", () => {
  const db = ledgerWith(
    { cache_state: "cold", cache_anomaly: "unexpected_write", cache_write_tokens: 300 },
    { cache_state: "cold", cache_anomaly: "unexpected_write", cache_write_tokens: 200 },
    { cache_state: "cold" },
    { cache_state: "warm", cache_anomaly: "prefix_changed", cache_read_tokens: 40, cache_write_tokens: 50 },
    { cache_state: null, cache_state_reason: "provider does not expose cache usage", cache_read_tokens: 5 },
    { cache_state: null, cache_state_reason: "provider does not expose cache usage" },
  );
  expect(anomalyCounts(db, {})).toEqual([
    { anomaly: "unexpected_write", calls: 2, cache_write_tokens: 500 },
    { anomaly: "prefix_changed", calls: 1, cache_write_tokens: 50 },
  ]);
  expect(cacheCoverage(db, {})).toEqual([
    { state: "cold", reason: null, calls: 3, cache_read_tokens: 0, cache_write_tokens: 500 },
    { state: "unclassified", reason: "provider does not expose cache usage", calls: 2, cache_read_tokens: 5, cache_write_tokens: 0 },
    { state: "warm", reason: null, calls: 1, cache_read_tokens: 40, cache_write_tokens: 50 },
  ]);
});

test("grouped by reminder, each character's wakes are under the reminder that caused them, those from when that wasn't recorded are together, and so is all else", () => {
  const db = ledgerWith(
    { call_type: "wake", wake_trigger: "#3", total_cost: 2 },
    { call_type: "wake_tool_loop", wake_trigger: "#3", total_cost: 3 },
    { call_type: "wake", wake_trigger: "#3", character: "bea", total_cost: 4 },
    { call_type: "wake", wake_trigger: "free-time", total_cost: 1 },
    { call_type: "wake", total_cost: 0.5 },
    { call_type: "wake_tool_loop", total_cost: 0.25 },
    { call_type: "message", total_cost: 0.125 },
    { call_type: "label", total_cost: 0.125 },
  );
  expect(usageSummaryBy(db, {}, "reminder").map((row) => [row.group, row.call_count, row.total_cost])).toEqual([
    ["ada #3", 2, 5], ["bea #3", 1, 4], ["ada free-time", 1, 1], ["unknown", 2, 0.75], ["none", 2, 0.25],
  ]);
});

test("groups come costliest first, those that cost the same, as on a subscription, by their tokens, and then by name", () => {
  const db = ledgerWith(
    { provider: "cheap", total_cost: 0, input_tokens: 10, output_tokens: 10 },
    { provider: "cheap", total_cost: 0, input_tokens: 10, output_tokens: 10 },
    { provider: "read", total_cost: 0, cache_read_tokens: 200 },
    { provider: "wrote", total_cost: 0, cache_write_tokens: 100 },
    { provider: "said", total_cost: 0, output_tokens: 90 },
    { provider: "told", total_cost: 0, input_tokens: 80 },
    { provider: "b", total_cost: 0 },
    { provider: "a", total_cost: 0 },
    { provider: "paid", total_cost: 0.01 },
  );
  expect(usageSummaryBy(db, {}, "provider").map((row) => row.group)).toEqual(["paid", "read", "wrote", "said", "told", "cheap", "a", "b"]);
});

test("a filter by usage kind keeps only calls of the kinds named, even when it names just one", () => {
  const db = ledgerWith(
    { call_type: "wake" },
    { call_type: "wake_tool_loop" },
    { call_type: "message", finish_reason: "tool_use" },
    { call_type: "message" },
  );
  expect(usageTotals(db, { usage_kinds: ["wake"] }).call_count).toBe(2);
  expect(usageTotals(db, { usage_kinds: ["message_with_tools", "message_no_tools"] }).call_count).toBe(2);
  expect(usageTotals(db, { usage_kinds: [] }).call_count).toBe(4);
});

test("totals add up the calls' tokens and costs, and come to zero over no calls", () => {
  const db = ledgerWith(
    { input_tokens: 10, output_tokens: 5, cache_read_tokens: 3, cache_write_tokens: 2, total_cost: 1.5 },
    { input_tokens: 20, output_tokens: 7, cache_read_tokens: 1, cache_write_tokens: 4, total_cost: null },
  );
  expect(usageTotals(db, {})).toEqual({ call_count: 2, total_input: 30, total_output: 12, total_cache_read: 4, total_cache_write: 6, total_cost: 1.5 });
  expect(usageTotals(db, { character: "nobody" })).toEqual({ call_count: 0, total_input: 0, total_output: 0, total_cache_read: 0, total_cache_write: 0, total_cost: 0 });
});

test("a token count reads as stored when it is a finite number of none or more, and as none otherwise", () => {
  const db = ledgerWith({ cache_anomaly: "unexpected_write", input_tokens: 0.5, output_tokens: -5, cache_read_tokens: Infinity, cache_write_tokens: 7, total_ms: "", ttft_ms: 0 });
  const [row] = queryAnomalies(db, {});
  expect([row?.input_tokens, row?.output_tokens, row?.cache_read_tokens, row?.cache_write_tokens, row?.total_ms, row?.ttft_ms]).toEqual([0.5, 0, 0, 7, 0, 0]);
});

test("a cost reads as stored when it is a finite number, and as no cost otherwise", () => {
  const db = ledgerWith({ cache_anomaly: "unexpected_write", input_cost: Infinity, output_cost: 0.25, cache_read_cost: null, cache_write_cost: "free", total_cost: 0 });
  const [row] = queryAnomalies(db, {});
  expect([row?.input_cost, row?.output_cost, row?.cache_read_cost, row?.cache_write_cost, row?.total_cost]).toEqual([null, 0.25, null, null, 0]);
});

test("thinking reads as off only when stored as off, and estimated output as on only when stored as on", () => {
  const db = ledgerWith(
    { cache_anomaly: "a", thinking_enabled: 0, output_tokens_estimated: 0 },
    { cache_anomaly: "b", thinking_enabled: 1, output_tokens_estimated: 1 },
    { cache_anomaly: "c", thinking_enabled: 2, output_tokens_estimated: 2 },
  );
  expect(queryAnomalies(db, {}).map((row) => [row.cache_anomaly, row.thinking_enabled, row.output_tokens_estimated])).toEqual([
    ["c", 1, 0],
    ["b", 1, 1],
    ["a", 0, 0],
  ]);
});

test("each call's cost comes in time order, with a missing cost or one that isn't a number counted as nothing", () => {
  const db = ledgerWith(
    { ts: "2026-03-18T12:00:00+00:00", total_cost: 0.5 },
    { ts: "2026-03-18T09:00:00+00:00", total_cost: null },
    { ts: "2026-03-18T10:00:00+00:00", total_cost: Infinity },
    { ts: "2026-03-18T11:00:00+00:00", total_cost: "free" },
  );
  expect(usageCostEntries(db, {})).toEqual([
    { ts: "2026-03-18T09:00:00+00:00", total_cost: 0 },
    { ts: "2026-03-18T10:00:00+00:00", total_cost: 0 },
    { ts: "2026-03-18T11:00:00+00:00", total_cost: 0 },
    { ts: "2026-03-18T12:00:00+00:00", total_cost: 0.5 },
  ]);
});

const TSV_HEADER = [
  "ts", "character", "provider", "api_key_name", "model", "call_type",
  "input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "cache_ttl", "reasoning_effort",
  "tool_surface", "total_ms", "ttft_ms", "finish_reason", "thinking_enabled", "cache_state", "cache_anomaly",
  "input_cost", "output_cost", "cache_read_cost", "cache_write_cost", "cost_source", "total_cost", "stop_details",
].join("\t");

test("an export opens with the column names and writes each call on a line of its own, with every cost in plain decimals", () => {
  const db = ledgerWith(
    {
      ts: "2026-03-18T09:00:00+00:00", api_key_name: null, input_tokens: 1200, output_tokens: 300, cache_read_tokens: 40, cache_write_tokens: 2,
      cache_ttl: "5m", reasoning_effort: "high", tool_surface: "abc123", total_ms: 900, ttft_ms: 80, thinking_enabled: 1,
      cache_state: "warm", cache_anomaly: "unexpected_write", input_cost: 1.5e-7, output_cost: -1e-7, cache_read_cost: null,
      cache_write_cost: 0.25, cost_source: "pricing_catalog", total_cost: 1.5e21,
    },
    { ts: "2026-03-18T10:00:00+00:00", character: "nova", cache_ttl: null, input_cost: 2e-7, output_cost: 3, cache_read_cost: 0, cache_write_cost: 0, cost_source: null, total_cost: 1e21, stop_details: '{"category":"cyber"}' },
    { ts: "2026-03-18T11:00:00+00:00", character: "bo" },
  );
  expect(exportTsv(db, { character: "bo" }).split("\n")).toHaveLength(2);
  expect(exportTsv(db, { until: "2026-03-18T10:00:00+00:00" }).split("\n")).toEqual([
    TSV_HEADER,
    [
      "2026-03-18T09:00:00+00:00", "ada", "anthropic", "", "claude-opus-4-6", "message", "1200", "300", "40", "2", "5m", "high",
      "abc123", "900", "80", "end_turn", "true", "warm", "unexpected_write", "0.00000015", "-0.0000001", "", "0.25", "pricing_catalog",
      "1500000000000000000000", "",
    ].join("\t"),
    [
      "2026-03-18T10:00:00+00:00", "nova", "anthropic", "default", "claude-opus-4-6", "message", "10", "5", "0", "0", "", "",
      "", "100", "10", "end_turn", "false", "", "", "0.0000002", "3", "0", "0", "", "1000000000000000000000", '{"category":"cyber"}',
    ].join("\t"),
  ]);
  expect(exportTsv(ledgerWith(), {})).toBe(TSV_HEADER);
});

test("a warm streak counts a character's warm calls back from the latest, stopping at the first that wasn't warm", () => {
  const db = ledgerWith(
    { cache_state: "warm" },
    { cache_state: "cold" },
    { cache_state: "warm" },
    { character: "nova", cache_state: "warm" },
    { cache_state: "warm" },
  );
  expect(warmStreak(db, "ada")).toBe(2);
  expect(warmStreak(db, "nova")).toBe(1);
  expect(warmStreak(db, "bo")).toBe(0);
});

test("a sweep reprices the calls with no cost, or when forced every call the provider or a subscription didn't price", () => {
  const db = ledgerWith(
    { provider: "deepseek", model: "deepseek-chat", input_tokens: 7, output_tokens: 3, cache_read_tokens: 2, cache_write_tokens: 1, cache_ttl: "5m", total_cost: null },
    { cost_source: "pricing_catalog", total_cost: 2 },
    { cost_source: null, total_cost: 3 },
    { cost_source: "provider_reported", total_cost: 4 },
    { cost_source: "subscription", total_cost: 0 },
  );
  const unpriced = { id: 1, provider: "deepseek", model: "deepseek-chat", input_tokens: 7, output_tokens: 3, cache_read_tokens: 2, cache_write_tokens: 1, cache_ttl: "5m" };
  expect(nullCostRows(db)).toEqual([unpriced]);
  expect(allCostRows(db).map((row) => row.id)).toEqual([1, 2, 3]);
  expect(allCostRows(db)[0]).toEqual(unpriced);
});

test("a call's recent cost is the mean of the last twenty priced calls of its provider, model and call type", () => {
  const db = ledgerWith(
    { total_cost: 100 },
    ...Array.from({ length: 20 }, () => ({ total_cost: 1 })),
    { total_cost: null },
    { total_cost: 0 },
    { model: "claude-haiku-4-5", total_cost: 50 },
    { call_type: "wake", total_cost: 50 },
  );
  expect(recentCallCost(db, "anthropic", "claude-opus-4-6", "message")).toBe(1);
  expect(recentCallCost(db, "anthropic", "claude-haiku-4-5", "message")).toBe(50);
  expect(recentCallCost(db, "deepseek", "claude-opus-4-6", "message")).toBeUndefined();
});

test("a call whose stored cost isn't a number gives no recent cost", () => {
  const db = ledgerWith({ total_cost: "free" });
  expect(recentCallCost(db, "anthropic", "claude-opus-4-6", "message")).toBeUndefined();
});
