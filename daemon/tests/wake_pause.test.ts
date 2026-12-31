import { afterAll, afterEach, expect, spyOn, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { defaultPlanLimitPolicy, newUsageBudget, type UsageBudgetConfig } from "../src/config/app.ts";
import type { LoadedConfig } from "../src/config/loader.ts";
import { emptyCatalog } from "../src/config/models.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { writeProjects } from "../src/engine/projects.ts";
import type { ModelledThread } from "../src/engine/threads.ts";
import { wakePause } from "../src/handler/wake_pause.ts";
import { configureClaudePlanLimits, observeClaudeRateLimit, type ClaudePlanCheck } from "../src/ledger/plan_limits.ts";
import { closeLedgers } from "../src/ledger/record.ts";
import { Ledger } from "../src/ledger/store.ts";
import { configureAgyAccount } from "../src/llm/agy_account.ts";
import type { Sdk } from "../src/llm/types.ts";
import { shoreLog } from "../src/log.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { restoreTestEnv } from "./support/env.ts";
import { openLedger } from "./support/ledger_fixture.ts";
import { promptedAppConfig } from "./support/prompt_list.ts";
import { testTmp } from "./support/tmp.ts";

const HOUR = 3_600_000;
const KEYS = { FIRST_KEY: "sk-first", SPARE_KEY: "sk-spare" };

afterEach(() => {
  closeLedgers();
  configureClaudePlanLimits();
  configureAgyAccount();
});
afterAll(restoreTestEnv);

interface Spent { key: string; cost: number }

async function character(model: string, budgets: Partial<UsageBudgetConfig>[] = [], spent: Spent[] = [{ key: "first", cost: 5 }]) {
  const root = testTmp(`wake-pause-${crypto.randomUUID()}`);
  const dirs = { config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache"), runtime: join(root, "run") };
  for (const dir of Object.values(dirs)) await mkdir(dir, { recursive: true });
  initializeDatabase(dirs.data);
  const app = promptedAppConfig();
  app.chat.model = model;
  app.usage = { timezone: "utc" };
  app.budgets = budgets.map((budget) => ({ ...newUsageBudget(), period: "month", cost_usd: 1, limit_action: "pause_wakes", ...budget }));
  const models = emptyCatalog();
  const add = (name: string, sdk: Sdk, providerKey: string, modelId: string): void => {
    models.chat.set(`chat.${name}`, { name, qualifiedName: `chat.${name}`, category: "chat", providerKey, sdk, modelId, maxContextTokens: 100_000, maxOutputTokens: 1024 });
  };
  add("paid", "openai", "openai", "gpt-test");
  add("claude", "claude_agent", "claude_agent", "claude-opus-5-6");
  add("gemini", "agy", "agy", "gemini-4-carbon");
  add("agy-claude", "agy", "agy", "claude-opus-5-6");
  const providers = ProviderRegistry.fromSection({ openai: { keys: [{ name: "first", api_key_env: "FIRST_KEY" }, { name: "spare", api_key_env: "SPARE_KEY" }] } });
  const ledger = join(dirs.data, "shore.db");
  Ledger.create(ledger).close();
  const db = openLedger(ledger);
  for (const { key, cost } of spent) {
    db.query(
      `INSERT INTO calls (ts, character, provider, api_key_name, model, call_type, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
         total_ms, ttft_ms, finish_reason, thinking_enabled, cost_source, total_cost)
       VALUES (?1, 'ada', 'openai', ?2, 'gpt-test', 'message', 10, 5, 0, 0, 100, 10, 'end_turn', 1, 'pricing_catalog', ?3)`,
    ).run(new Date().toISOString(), key, cost);
  }
  db.close();
  const config: LoadedConfig = { app, models, providers, dirs, rawTable: undefined };
  return { config, paused: async (thread: ModelledThread = {}, env: NodeJS.ProcessEnv = KEYS) => await wakePause(config, "ada", thread, env) };
}

test("a character's wakes are paused while a budget that stops them is spent, which it names, and no longer once the budget has room", async () => {
  for (const [limit_action, pauses] of [["warn", false], ["block", true], ["pause_background", true], ["pause_wakes", true]] as const) {
    const { config, paused } = await character("paid", [{ name: "monthly", limit_action }]);
    const why = await paused();
    expect([limit_action, why?.startsWith("budget \"monthly\" is over its month limit ($5.00/$1.00); resets ")]).toEqual([limit_action, pauses ? true : undefined]);
    config.app.budgets = config.app.budgets.map((budget) => ({ ...budget, cost_usd: 20 }));
    expect(await paused()).toBeUndefined();
  }
});

test("a budget for one key pauses them only when no other key is left to use", async () => {
  const onFirst = { name: "first", api_key: "first" };
  const { paused } = await character("paid", [onFirst]);
  expect(await paused(), "the spare key has room").toBeUndefined();
  expect(await paused({}, { FIRST_KEY: "sk-first" }), "there is no spare key").toStartWith("budget \"first\" is over");
  expect(await paused({}, { SPARE_KEY: "sk-spare" }), "only the spare key is there").toBeUndefined();
  expect(await paused({}, {}), "without any key the wake is left to say so itself").toBeUndefined();
  const onSpare = await character("paid", [{ name: "spare", api_key: "spare" }], [{ key: "spare", cost: 5 }]);
  expect(await onSpare.paused(), "the first key has room").toBeUndefined();
  const both = await character("paid", [onFirst, { name: "spare", api_key: "spare" }], [{ key: "first", cost: 5 }, { key: "spare", cost: 5 }]);
  expect(await both.paused()).toStartWith("budget \"spare\" is over");
  const all = await character("paid", [{ name: "all" }, onFirst]);
  expect(await all.paused(), "a budget for every key").toStartWith("budget \"all\" is over");
});

test("a full window of a Claude plan pauses the wakes that would run on it, by the model of the thread, else of its project, else of the character, until the window starts over", async () => {
  const { config, paused } = await character("claude");
  writeProjects(config.dirs.data, "ada", { version: 1, projects: [{ id: "garden", name: "Garden", created_at: "2026-11-18T14:30:00.000Z", created_by: "user", chat_model: "paid", history: [] }] });
  const resetsAt = Date.now() + HOUR;
  configureClaudePlanLimits();
  expect(await paused(), "nothing is known of the plan").toBeUndefined();
  observeClaudeRateLimit({ status: "rejected", rateLimitType: "five_hour", resetsAt: resetsAt / 1000 });
  expect(await paused()).toStartWith("Claude 5-hour limit is at 100% (limit 100%, background work paused); resets ");
  expect(await paused({ project: "garden" })).toBeUndefined();
  expect(await paused({ project: "garden", chat_model: "claude" })).toStartWith("Claude 5-hour limit");
  expect(await paused({ chat_model: "paid" })).toBeUndefined();
  observeClaudeRateLimit({ status: "rejected", rateLimitType: "five_hour", resetsAt: (Date.now() - 1000) / 1000 });
  expect(await paused(), "the window has started over").toBeUndefined();
});

test("a lower limit that pauses wakes holds them back from there on, before the window is full", async () => {
  const { config, paused } = await character("claude");
  config.app.plan_limits.seven_day = { ...defaultPlanLimitPolicy(), limit_fraction: 0.8, limit_action: "pause_wakes" };
  configureClaudePlanLimits();
  const weekUsed = (utilization: number): void => { observeClaudeRateLimit({ status: "allowed", rateLimitType: "seven_day", utilization, resetsAt: (Date.now() + 72 * HOUR) / 1000 }); };
  weekUsed(0.79);
  expect(await paused()).toBeUndefined();
  weekUsed(0.82);
  expect(await paused()).toStartWith("Claude weekly limit is at 82% (limit 80%, wakes paused); resets ");
});

test("wakes held back by both of a plan's windows wait for the weekly one, which they name, and for the other one once only that holds them back", async () => {
  const { config, paused } = await character("claude");
  configureClaudePlanLimits();
  for (const [rateLimitType, hours] of [["five_hour", 1], ["seven_day", 72]] as const) observeClaudeRateLimit({ status: "rejected", rateLimitType, resetsAt: (Date.now() + hours * HOUR) / 1000 });
  expect(await paused()).toStartWith("Claude weekly limit is at 100% (limit 100%, background work paused); resets ");
  config.app.plan_limits.seven_day.limit_action = "warn";
  expect(await paused()).toStartWith("Claude 5-hour limit is at 100%");
});

test("a plan last read more than five minutes ago is read again first", async () => {
  const { paused } = await character("claude");
  const reading = (percent_used: number): ClaudePlanCheck => ({ status: "ok", poll: { subscription_type: "pro", five_hour: { percent_used, resets_at: null }, seven_day: null } });
  const readings = [reading(1), reading(0.2)];
  configureClaudePlanLimits({ fetch: () => Promise.resolve(readings.shift() ?? { status: "logged_out" }) });
  expect(await paused()).toStartWith("Claude 5-hour limit is at 100%");
  expect(await paused(), "it isn't read again at every look").toStartWith("Claude 5-hour limit is at 100%");
  expect(readings.length).toBe(1);
  const later = spyOn(Date, "now").mockReturnValue(Date.now() + 5 * 60_000);
  try {
    expect(await paused()).toBeUndefined();
  } finally {
    later.mockRestore();
  }
});

test("a full window of agy's pauses only the wakes whose model it is for", async () => {
  configureAgyAccount(() => Promise.resolve({
    signedIn: true, detail: "",
    limits: [
      { group: "Gemini Models", label: "Five Hour Limit Remaining", percentLeft: 0, resetsAt: new Date(Date.now() + HOUR).toISOString() },
      { group: "Claude and GPT models", label: "Five Hour Limit Remaining", percentLeft: 60, resetsAt: new Date(Date.now() + HOUR).toISOString() },
    ],
  }));
  const { paused } = await character("gemini");
  expect(await paused()).toStartWith("agy Gemini Models 5-hour limit is at 100%");
  expect(await paused({ chat_model: "agy-claude" })).toBeUndefined();
});

test("a wake whose model can't be found is not held back, so that it fails with why", async () => {
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    const { config, paused } = await character("paid", [{ name: "monthly" }]);
    config.models.chat.clear();
    config.app.chat.model = undefined;
    expect(await paused()).toBeUndefined();
    expect(warned.mock.calls.length).toBe(1);
    expect(String(warned.mock.calls[0]?.[0])).toContain("could not tell whether ada's wakes are paused: ");
  } finally {
    warned.mockRestore();
  }
});
