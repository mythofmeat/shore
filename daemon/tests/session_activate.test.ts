import { beforeEach, expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import type { AutonomyService } from "../src/autonomy/service.ts";
import { KeepaliveService } from "../src/cache/keepalive.ts";
import { LastRequestCache } from "../src/cache/last_request.ts";
import { sessionActivateCommand, type SessionActivateContext } from "../src/commands/activate.ts";
import { defaultAppConfig } from "../src/config/app.ts";
import type { LoadedConfig } from "../src/config/loader.ts";
import { emptyCatalog } from "../src/config/models.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { closeLedgers, setCallObserver } from "../src/ledger/record.ts";
import type { GenerateResponse, SidecarRequest, Usage } from "../src/llm/types.ts";
import { freshLedger, openLedger } from "./support/ledger_fixture.ts";
import { testTmp } from "./support/tmp.ts";

const T0 = Date.UTC(2026, 11, 2, 12);
const INTERVAL_MS = 3_000_500;

beforeEach(() => {
  setCallObserver(undefined);
  closeLedgers();
});

function request(context: Partial<NonNullable<SidecarRequest["context"]>> = {}): SidecarRequest {
  return {
    sdk: "anthropic", model: "claude-fixture", api_key: "fixture", max_tokens: 1024,
    messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
    context: { character: "ada", call_type: "message", thinking_enabled: false, thread: "main", ...context },
  } as SidecarRequest;
}

function reply(usage: Usage): GenerateResponse {
  return { content: "", content_blocks: [], finish_reason: "end_turn", usage, timing: { total_ms: 10, time_to_first_token_ms: 10 }, model: "claude-fixture" };
}

async function activation(answer: () => Promise<GenerateResponse>, cache?: (lastRequest: LastRequestCache) => void) {
  const root = testTmp(`session-activate-${crypto.randomUUID()}`);
  const config: LoadedConfig = {
    app: defaultAppConfig(), models: emptyCatalog(), providers: ProviderRegistry.empty(), rawTable: undefined,
    dirs: { config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache"), runtime: join(root, "runtime") },
  };
  await mkdir(config.dirs.data, { recursive: true });
  const keepalive = new KeepaliveService(answer, () => T0);
  const lastRequest = new LastRequestCache(keepalive);
  cache?.(lastRequest);
  const ctx: SessionActivateContext = {
    keepalive, lastRequest, config, dataDir: config.dirs.data,
    autonomy: { status: () => ({ state: "Active" }) } as unknown as AutonomyService,
    register: () => Promise.resolve(true),
    rebuild: { mcpRegistry: { toolDefsFiltered: () => [] } },
    now: () => T0,
  };
  const activated = await sessionActivateCommand("ada", ctx);
  expect([activated.character, activated.registered, activated.triggers]).toEqual(["ada", true, "Active"]);
  return activated.keepalive;
}

const never = (): Promise<GenerateResponse> => Promise.reject(new Error("no ping expected"));
const cold = (pings = 3) => (lastRequest: LastRequestCache) => { lastRequest.set("ada", request(), { intervalMs: INTERVAL_MS, pings }, false, "main"); };
const primed = (usage: Partial<Usage>): Usage => ({ input_tokens: 0, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0, ...usage });

test("with no cached request and none to rebuild from disk, keepalive is unavailable", async () => {
  expect(await activation(never)).toEqual({ status: "unavailable", detail: "no cached or rebuildable request" });
});

test("with a cached request that keeps no keepalive, keepalive is off", async () => {
  expect(await activation(never, (lastRequest) => { lastRequest.set("ada", request(), undefined, true, "main"); })).toEqual({ status: "off" });
});

test("with a ping already scheduled, keepalive resumes it without priming", async () => {
  const resumed = await activation(never, (lastRequest) => { lastRequest.set("ada", request(), { intervalMs: INTERVAL_MS, pings: 3 }, true, "main"); });
  expect(resumed).toEqual({ status: "resumed", interval_secs: 3000, next_ping_at: "2026-12-02T12:50:00.500+00:00", seconds_until_ping: 3000 });
});

test("a priming call that writes or reads the cache primes keepalive, saying whether it wrote", async () => {
  expect(await activation(async () => reply(primed({ input_tokens: 5, cache_creation_tokens: 1 })), cold())).toEqual({
    status: "primed", input_tokens: 5, cache_read_tokens: 0, cache_creation_tokens: 1, wrote_cache: true,
    interval_secs: 3000, next_ping_at: "2026-12-02T12:50:00.500+00:00", seconds_until_ping: 3000,
  });
  expect(await activation(async () => reply(primed({ input_tokens: 5, cache_read_tokens: 2 })), cold())).toMatchObject({ status: "primed", cache_read_tokens: 2, cache_creation_tokens: 0, wrote_cache: false });
});

test("a primed keepalive with no pings left still says when the next one would be", async () => {
  expect(await activation(async () => reply(primed({ cache_read_tokens: 2 })), cold(0))).toMatchObject({ status: "primed", next_ping_at: "2026-12-02T12:50:00.500+00:00", seconds_until_ping: 3000 });
});

test("a priming call that reads and writes no cache leaves keepalive disarmed", async () => {
  expect(await activation(async () => reply(primed({ input_tokens: 5 })), cold())).toEqual({
    status: "skipped", detail: "The priming call was billed but read and wrote no cached tokens; keepalive remains disarmed",
  });
});

test("a priming call that fails or a budget stops says why", async () => {
  expect(await activation(never, cold())).toEqual({ status: "failed", detail: "Error: no ping expected" });

  const ledger = freshLedger();
  const db = openLedger(ledger.path);
  db.query(
    `INSERT INTO calls (ts, character, provider, api_key_name, model, call_type, input_tokens, output_tokens,
       cache_read_tokens, cache_write_tokens, total_ms, ttft_ms, finish_reason, thinking_enabled, cost_source, total_cost)
     VALUES (?1, 'ada', 'anthropic', 'default', 'claude-fixture', 'message', 10, 5, 0, 0, 100, 10, 'end_turn', 1, 'pricing_catalog', 5.0)`,
  ).run(new Date(T0).toISOString());
  db.close();
  try {
    const budgeted = request({ ledger: ledger.path, usage: { timezone: "utc", budgets: [{ name: "tiny", period: "month", cost_usd: 1, limit_action: "block", warn_fractions: [], usage_kinds: [] }] } });
    const stopped = await activation(never, (lastRequest) => { lastRequest.set("ada", budgeted, { intervalMs: INTERVAL_MS, pings: 3 }, false, "main"); });
    expect(stopped.status).toBe("skipped");
    expect((stopped as { detail: string }).detail).toContain("tiny");
  } finally {
    ledger.cleanup();
  }
});
