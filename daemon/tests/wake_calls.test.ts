import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";

import { CacheTracker } from "../src/cache/tracker.ts";
import { closeLedgers } from "../src/ledger/record.ts";
import { Ledger } from "../src/ledger/store.ts";
import { conversationKey } from "../src/llm/providers/claude_agent.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { closeStorageConnections, databasePath } from "../src/storage/store.ts";
import { testTmp } from "./support/tmp.ts";

afterEach(() => {
  closeLedgers();
  closeStorageConnections();
});

async function install(): Promise<{ data: string; path: string }> {
  const data = join(await mkdtemp(testTmp("shore-wake-calls-")), "data");
  initializeDatabase(data);
  return { data, path: databasePath(data) };
}

test("a ledger from before calls recorded what woke them or why the model stopped gains the columns when it is opened, so the history index can still read it, and records go on", async () => {
  const { path } = await install();
  const old = new Database(path);
  old.run("ALTER TABLE calls DROP COLUMN wake_trigger");
  old.run("ALTER TABLE calls DROP COLUMN stop_details");
  old.close();
  const ledger = Ledger.open(path);
  try {
    ledger.record({
      provider: "anthropic", model: "claude-x", call_type: "wake", character: "ada", finish_reason: "end_turn", thinking_enabled: false,
      usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0 }, timing: { total_ms: 1, time_to_first_token_ms: 1 },
    });
    ledger.record({
      provider: "anthropic", model: "claude-x", call_type: "message", character: "ada", finish_reason: "refusal", stop_details: { category: "cyber" }, thinking_enabled: false,
      usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0 }, timing: { total_ms: 1, time_to_first_token_ms: 1 },
    });
    expect(ledger.database.query("SELECT call_type, wake_trigger, stop_details FROM calls ORDER BY id").values()).toEqual([["wake", null, null], ["message", null, '{"category":"cyber"}']]);
  } finally {
    ledger.close();
  }
});

test("a wake's calls, its tool-loop calls, a compaction and the replies after it all share the one Claude session of their thread", () => {
  const key = (callType: string | undefined, thread?: string): string => conversationKey({
    sdk: "claude_agent", model: "claude-x", api_key: "", messages: [], max_tokens: 1, reasoning_replay: "all",
    ...(callType === undefined ? {} : { context: { character: "ada", ledger: "/data/shore.db", call_type: callType, thinking_enabled: false, ...(thread === undefined ? {} : { thread }) } }),
  });
  const scope = (callType: string): string => key(callType).split("\u0000").slice(2).join("/");
  expect(["message", "tool_loop", "keepalive", "wake", "wake_tool_loop", "compaction"].map(scope))
    .toEqual(["", "", "", "", "", ""]);
  expect([key("wake", "ring") === key("message", "ring"), key("wake", "ring") === key("wake"), key("handover") === key("message")]).toEqual([true, false, false]);
});

test("a wake's first call may start cold, a follow-up that loses its cache is flagged, and so is a chat reply's", () => {
  const tracker = new CacheTracker(3600);
  const anomaly = (callType: string, read: number, write: number) => tracker.observe({
    ts: "2026-11-08T03:00:00Z", provider: "anthropic", sdk: "anthropic", model: "claude-fixture", thinking_enabled: false,
    cache_read_tokens: read, cache_write_tokens: write, call_type: callType,
  }).anomaly;
  expect([anomaly("message", 0, 10_000), anomaly("message", 10_000, 100), anomaly("wake", 0, 8_000), anomaly("wake_tool_loop", 8_000, 200), anomaly("wake_tool_loop", 0, 9_000)])
    .toEqual([undefined, undefined, undefined, undefined, "unexpected_write"]);
  expect([anomaly("message", 0, 10_000), anomaly("tool_loop", 10_000, 200), anomaly("tool_loop", 10_200, 200), anomaly("tool_loop", 0, 9_000)])
    .toEqual([undefined, undefined, undefined, "unexpected_write"]);
  expect([anomaly("message", 0, 10_000), anomaly("message", 10_000, 100), anomaly("message", 0, 9_000)]).toEqual([undefined, undefined, "unexpected_write"]);
});

test("a wake or its tool loop reading its own cache doesn't hide that the conversation's keepalive missed twice, while a reply reading it does", () => {
  const twice = (between: string): unknown[] => {
    const tracker = new CacheTracker(3600);
    const anomaly = (callType: string, read: number, write: number) => tracker.observe({
      ts: "2026-11-08T03:00:00Z", provider: "anthropic", sdk: "anthropic", model: "claude-fixture", thinking_enabled: false,
      cache_read_tokens: read, cache_write_tokens: write, call_type: callType,
    }).anomaly;
    anomaly("message", 0, 10_000);
    return [anomaly("keepalive", 0, 0), anomaly(between, 5_000, 100), anomaly("keepalive", 0, 0)];
  };
  expect(twice("wake")).toEqual(["cold_keepalive", undefined, "keepalive_double_miss"]);
  expect(twice("wake_tool_loop")).toEqual(["cold_keepalive", undefined, "keepalive_double_miss"]);
  expect(twice("message")).toEqual(["cold_keepalive", undefined, "cold_keepalive"]);
});
