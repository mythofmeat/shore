import { afterEach, expect, spyOn, test } from "bun:test";
import { join } from "node:path";

import { setSubscriptionProviders } from "../src/ledger/store.ts";
import { shoreLog } from "../src/log.ts";
import { markOldClaudeAgentCallsAsSubscription } from "../src/storage/claude_agent_calls_migration.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { withStorage } from "../src/storage/store.ts";
import { testTmp } from "./support/tmp.ts";

afterEach(() => {
  setSubscriptionProviders(["opencode-go", "opencode"]);
});

function withCalls(calls: [character: string, provider: string][]): string {
  const data = join(testTmp(`claude-agent-calls-${crypto.randomUUID()}`), "data");
  initializeDatabase(data);
  withStorage(data, (db) => {
    const insert = db.query(`INSERT INTO calls (ts, character, provider, model, call_type, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, total_ms, ttft_ms, finish_reason, thinking_enabled)
      VALUES ('2026-01-01T00:00:00Z', ?1, ?2, 'claude', 'message', 1, 1, 0, 0, 1, 1, 'end_turn', 0)`);
    for (const [character, provider] of calls) insert.run(character, provider);
  });
  return data;
}

function costs(data: string): [string, string, string | null, number | null][] {
  return withStorage(data, (db) => db.query("SELECT character, provider, cost_source, total_cost FROM calls ORDER BY id").values() as [string, string, string | null, number | null][]);
}

function said(run: () => void): string[] {
  const info = spyOn(shoreLog, "info").mockImplementation(() => {});
  try {
    run();
    return info.mock.calls.map((call) => String(call[0]));
  } finally {
    info.mockRestore();
  }
}

test("old claude_agent calls with no cost are recorded once as subscription calls at $0, for the characters it is a subscription for", () => {
  setSubscriptionProviders([], [["ada", ["claude_agent"]]]);
  const data = withCalls([["ada", "claude_agent"], ["ada", "claude_agent"], ["bea", "claude_agent"], ["ada", "openrouter"]]);

  expect(said(() => markOldClaudeAgentCallsAsSubscription(data))).toEqual(["shore: recorded 2 old claude_agent calls that had no cost as subscription calls at $0; this happens once"]);
  expect(costs(data)).toEqual([
    ["ada", "claude_agent", "subscription", 0],
    ["ada", "claude_agent", "subscription", 0],
    ["bea", "claude_agent", "pricing_catalog", null],
    ["ada", "openrouter", "pricing_catalog", null],
  ]);

  setSubscriptionProviders(["claude_agent"]);
  expect(said(() => markOldClaudeAgentCallsAsSubscription(data))).toEqual([]);
  expect(costs(data)[2]).toEqual(["bea", "claude_agent", "pricing_catalog", null]);
});

test("says so for a single call, and nothing when there was none", () => {
  setSubscriptionProviders(["claude_agent"]);
  expect(said(() => markOldClaudeAgentCallsAsSubscription(withCalls([["ada", "claude_agent"]])))).toEqual(["shore: recorded 1 old claude_agent calls that had no cost as subscription calls at $0; this happens once"]);
  expect(said(() => markOldClaudeAgentCallsAsSubscription(withCalls([["ada", "openrouter"]])))).toEqual([]);
});
