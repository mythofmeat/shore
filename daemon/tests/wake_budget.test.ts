import { mkdir, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, expect, test } from "bun:test";

import { wakeBudgetBlock } from "../src/autonomy/wake_budget.ts";
import { newUsageBudget } from "../src/config/app.ts";
import type { LoadedConfig } from "../src/config/loader.ts";
import { emptyCatalog } from "../src/config/models.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { closeLedgers } from "../src/ledger/record.ts";
import { Ledger } from "../src/ledger/store.ts";
import { restoreTestEnv } from "./support/env.ts";
import { openLedger } from "./support/ledger_fixture.ts";
import { promptedAppConfig } from "./support/prompt_list.ts";
import { testTmp } from "./support/tmp.ts";

const KEY_ENV = "SHORE_WAKE_BUDGET_KEY";

afterAll(() => {
  closeLedgers();
  restoreTestEnv();
});

async function spentConfig(withChatModel: boolean): Promise<LoadedConfig> {
  const root = await mkdtemp(testTmp("shore-wake-budget-"));
  const dirs = { config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache"), runtime: join(root, "runtime") };
  await mkdir(dirs.data, { recursive: true });
  const ledgerPath = join(dirs.data, "shore.db");
  Ledger.create(ledgerPath).close();
  const ledger = openLedger(ledgerPath);
  ledger.query(`INSERT INTO calls (ts, character, provider, api_key_name, model, call_type, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
      total_ms, ttft_ms, finish_reason, thinking_enabled, cost_source, total_cost)
    VALUES (?1, 'ada', 'anthropic', 'default', 'claude-wake', 'wake', 10, 5, 0, 0, 100, 10, 'end_turn', 0, 'pricing_catalog', 5.0)`).run(new Date().toISOString());
  ledger.close();
  const app = promptedAppConfig();
  app.usage.timezone = "utc";
  app.wakes.model = "anthropic:claude-wake";
  app.budgets = [{ ...newUsageBudget(), name: "evenings", period: "month", cost_usd: 1, limit_action: "pause_wakes", api_key: "default" }];
  const models = emptyCatalog();
  if (withChatModel) {
    models.chat.set("chat.talk", {
      name: "talk", qualifiedName: "chat.talk", category: "chat", providerKey: "anthropic",
      sdk: "anthropic", modelId: "claude-talk", apiKeyEnv: KEY_ENV, maxContextTokens: 200_000, maxOutputTokens: 4096,
    });
  }
  const providers = ProviderRegistry.fromSection({ anthropic: { keys: [{ name: "default", api_key_env: KEY_ENV }] } });
  return { app, models, providers, dirs, rawTable: undefined };
}

test("a usage budget holds no wake back when no chat model can be found, as that wake is skipped anyway, even when wakes have a model of their own", async () => {
  const env = { [KEY_ENV]: "sk-test" };
  expect([
    wakeBudgetBlock(await spentConfig(true), "ada", "main", {}, env, Date.now())?.budget_name,
    wakeBudgetBlock(await spentConfig(false), "ada", "main", {}, env, Date.now()),
  ]).toEqual(["evenings", undefined]);
});
