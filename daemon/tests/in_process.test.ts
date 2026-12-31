import { Database } from "bun:sqlite";
import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { compactionGenerate, handoverGenerate } from "../src/autonomy/in_process.ts";
import { newUsageBudget } from "../src/config/app.ts";
import type { LoadedConfig } from "../src/config/loader.ts";
import { emptyCatalog } from "../src/config/models.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { closeLedgers, ledgerFor } from "../src/ledger/record.ts";
import type { GenerateResponse, SidecarProvider, SidecarRequest } from "../src/llm/types.ts";
import { createRuntime, type ShoreRuntime } from "../src/runtime.ts";
import { restoreTestEnv, setTestEnv } from "./support/env.ts";
import { rejectionOf } from "./support/outcome.ts";
import { promptedAppConfig } from "./support/prompt_list.ts";
import { eventsForResponse } from "./support/stream.ts";
import { testTmp } from "./support/tmp.ts";

const KEY_ENV = "SHORE_IN_PROCESS_TEST_KEY";

afterAll(restoreTestEnv);
afterEach(closeLedgers);

function respond(request: SidecarRequest): GenerateResponse {
  return {
    model: request.model, content: "a label", content_blocks: [{ type: "text", text: "a label" }], finish_reason: "end_turn",
    usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0 }, timing: { total_ms: 1, time_to_first_token_ms: 1 },
  };
}

interface World {
  runtime: ShoreRuntime;
  config: LoadedConfig;
  sent: SidecarRequest[];
  ledger: () => Record<string, unknown>[];
}

async function withWorld(check: (w: World) => Promise<void>): Promise<void> {
  setTestEnv(KEY_ENV, "fixture-key");
  const root = await mkdtemp(testTmp("shore-in-process-"));
  const app = promptedAppConfig();
  app.chat.model = "fixture";
  app.chat.max_retries = 0;
  app.compaction.keep_recent_turns = 0;
  const models = emptyCatalog();
  models.chat.set("chat.fixture", {
    name: "fixture", qualifiedName: "chat.fixture", category: "chat", providerKey: "anthropic",
    sdk: "anthropic", modelId: "claude-sonnet-4-5", apiKeyEnv: KEY_ENV, maxContextTokens: 200_000, maxOutputTokens: 4096, cacheTtl: "1h",
  });
  const config: LoadedConfig = {
    app, models, providers: ProviderRegistry.empty(), rawTable: undefined,
    dirs: { config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache"), runtime: join(root, "runtime") },
  };
  const workspace = join(config.dirs.config, "characters", "ada", "workspace");
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, "SOUL.md"), "Ada");
  const sent: SidecarRequest[] = [];
  const providers: Record<string, SidecarProvider> = { anthropic: { generate: async (request) => respond(request), stream: async function* (request) { sent.push(request); yield* eventsForResponse(respond(request)); } } };
  const env = { [KEY_ENV]: "fixture-key" };
  const runtime = await createRuntime({ config, providers, env });
  const ledger = (): Record<string, unknown>[] => {
    const db = new Database(join(config.dirs.data, "shore.db"), { readonly: true });
    try {
      return db.query("SELECT character, call_type, cache_ttl, thinking_enabled FROM calls ORDER BY id").all() as Record<string, unknown>[];
    } finally {
      db.close();
    }
  };
  try {
    await check({ runtime, config, sent, ledger });
  } finally {
    await runtime.autonomy.shutdown();
    await runtime.shutdown();
  }
}

test("a segment label is on the ledger as the character's label call, made with the character's own config, thinking only when its options turn thinking on", async () => {
  await withWorld(async ({ runtime, config, ledger }) => {
    const asked: string[] = [];
    const label = compactionGenerate({ providers: runtime.providers, config: (character) => { asked.push(character); return config; }, env: { [KEY_ENV]: "fixture-key" } });
    const request = (options: SidecarRequest["provider_options"]): SidecarRequest => ({
      sdk: "anthropic", model: "claude-sonnet-4-5", api_key: "", messages: [{ role: "user", content: [{ type: "text", text: "label this" }] }], max_tokens: 64,
      ...(options === undefined ? {} : { provider_options: options }),
    }) as SidecarRequest;
    for (const options of [{ reasoning_effort: "high" }, undefined, { thinking_enabled: false, reasoning_effort: "high" }] as const) await label(request(options), { provider_key: "anthropic", api_key_env: KEY_ENV }, "ada");
    expect(ledger()).toEqual([
      { character: "ada", call_type: "label", cache_ttl: null, thinking_enabled: 1 },
      { character: "ada", call_type: "label", cache_ttl: null, thinking_enabled: 0 },
      { character: "ada", call_type: "label", cache_ttl: null, thinking_enabled: 0 },
    ]);
    expect(asked).toEqual(["ada", "ada", "ada"]);
  });
});

test("a label's and a handover's call say where the use of caches is logged when it is", async () => {
  for (const logged of [false, true]) {
    await withWorld(async ({ runtime, config, sent }) => {
      config.app.daemon.cache_forensics = logged;
      const deps = { providers: runtime.providers, config: () => config, env: { [KEY_ENV]: "fixture-key" } };
      const request = (): SidecarRequest => ({ sdk: "anthropic", model: "claude-sonnet-4-5", api_key: "", messages: [{ role: "user", content: [{ type: "text", text: "sum this up" }] }], max_tokens: 64, reasoning_replay: "all" });
      await compactionGenerate(deps)(request(), { provider_key: "anthropic", api_key_env: KEY_ENV }, "ada");
      await handoverGenerate(deps)(request(), { providerKey: "anthropic", apiKeyEnv: KEY_ENV }, "ada", {});
      const place = logged ? config.dirs.cache : undefined;
      expect(sent.map(({ context }) => [context?.call_type, context?.forensics_dir])).toEqual([["label", place], ["compaction", place]]);
    });
  }
});

test("a spent budget that pauses background calls stops a label made in the background, while a handover is still written", async () => {
  await withWorld(async ({ runtime, config, sent }) => {
    config.app.budgets = [{ ...newUsageBudget(), cost_usd: 1, limit_action: "pause_background" }];
    ledgerFor(join(config.dirs.data, "shore.db"))?.record({
      provider: "anthropic", model: "claude-sonnet-4-5", call_type: "message", character: "ada", finish_reason: "end_turn", thinking_enabled: false,
      usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0, total_cost_usd: 2 }, timing: { total_ms: 1, time_to_first_token_ms: 1 },
    });
    const deps = { providers: runtime.providers, config: () => config, env: { [KEY_ENV]: "fixture-key" } };
    const request = (): SidecarRequest => ({ sdk: "anthropic", model: "claude-sonnet-4-5", api_key: "", messages: [{ role: "user", content: [{ type: "text", text: "sum this up" }] }], max_tokens: 64, reasoning_replay: "all" });
    expect(await rejectionOf(compactionGenerate(deps)(request(), { provider_key: "anthropic", api_key_env: KEY_ENV }, "ada"))).toMatchObject({ name: "BudgetBlocked" });
    await handoverGenerate(deps)(request(), { providerKey: "anthropic", apiKeyEnv: KEY_ENV }, "ada", {});
    expect(sent.map(({ context }) => context?.call_type)).toEqual(["compaction"]);
  });
});
