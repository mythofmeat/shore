import { afterAll, describe, expect, jest, spyOn, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { TurnAutonomyBridge } from "../src/autonomy/registration.ts";
import { CharacterError, type CharacterRegistry } from "../src/characters.ts";
import { compact } from "../src/commands/compact.ts";
import { loadConfig, type LoadedConfig } from "../src/config/loader.ts";
import { emptyCatalog } from "../src/config/models.ts";
import { DEFAULT_SUBSCRIPTION_PROVIDERS, ProviderRegistry } from "../src/config/providers.ts";
import { Diagnostics } from "../src/diagnostics.ts";
import {
  applyReloadedConfig,
  buildCommandPathDeps,
  buildGenerationDeps,
  commandChangesState,
  commandOnlyReads,
  handlerRegistry,
  planLimitWarnings,
  usageBudgetWarnings,
  type CommandAssembly,
} from "../src/handler/deps.ts";
import type { UsageConfig } from "../src/ledger/budget.ts";
import { configureClaudePlanLimits, refreshClaudePlanLimits, type PlanCall } from "../src/ledger/plan_limits.ts";
import { configureAgyAccount } from "../src/llm/agy_account.ts";
import { closeLedgers } from "../src/ledger/record.ts";
import { isSubscriptionProvider, Ledger, setSubscriptionProviders } from "../src/ledger/store.ts";
import type { GenerateResponse, SidecarRequest } from "../src/llm/types.ts";
import { shoreLog } from "../src/log.ts";
import { McpTransportError, type McpClient, type McpServerSpec, type McpTool } from "../src/mcp/client.ts";
import type { Command } from "../src/protocol/client.ts";
import type { ServerMessage } from "../src/protocol/server.ts";
import { createRuntime, type ShoreRuntime } from "../src/runtime.ts";
import { DEFAULT_HANDSHAKE, type HandshakeProvider, type HistorySnapshot } from "../src/swp/handshake.ts";
import { SessionRouter } from "../src/swp/session.ts";
import { characterWorkspace } from "../src/tools/character_workspace.ts";
import { mcpServerKey } from "../src/tools/mcp_holder.ts";
import { Texts } from "../src/texts/texts.ts";
import { conversationOf, writeConversation } from "../src/storage/conversations.ts";
import { required } from "../src/util/required.ts";
import { restoreTestEnv, setTestEnv, unsetTestEnv } from "./support/env.ts";
import { outcomeOf } from "./support/outcome.ts";
import { promptedAppConfig } from "./support/prompt_list.ts";
import { eventsForResponse } from "./support/stream.ts";
import { testTmp } from "./support/tmp.ts";
import { until } from "./support/until.ts";
import { testUploads } from "./support/uploads.ts";

const KEY_ENV = "SHORE_COMMAND_DEPS_KEY";

afterAll(restoreTestEnv);

async function world(): Promise<{ config: LoadedConfig; env: Record<string, string> }> {
  setTestEnv(KEY_ENV, "fixture-key");
  const root = await mkdtemp(testTmp("shore-command-deps-"));
  const app = promptedAppConfig();
  app.chat.model = "fixture";
  const models = emptyCatalog();
  models.chat.set("chat.fixture", {
    name: "fixture", qualifiedName: "chat.fixture", category: "chat", providerKey: "anthropic",
    sdk: "anthropic", modelId: "claude-fixture", apiKeyEnv: KEY_ENV, maxContextTokens: 200_000, maxOutputTokens: 4096,
  });
  const config: LoadedConfig = {
    app, models, providers: ProviderRegistry.empty(), rawTable: undefined,
    dirs: { config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache"), runtime: join(root, "runtime") },
  };
  await mkdir(join(config.dirs.config, "characters", "ada", "workspace"), { recursive: true });
  await writeFile(join(config.dirs.config, "characters", "ada", "workspace", "SOUL.md"), "Ada");
  return { config, env: { [KEY_ENV]: "fixture-key" } };
}

test("the commands' dependencies hand each command the runtime's parts, with the daemon's environment", async () => {
  const { config, env } = await world();
  const runtime = await createRuntime({ config, providers: {}, env });
  try {
    const autonomy = new TurnAutonomyBridge(runtime.autonomy);
    const emitted: ServerMessage[] = [];
    const reads = { lastRead: () => undefined } as never;
    const deps = buildCommandPathDeps({ runtime, autonomy, diagnostics: new Diagnostics(), router: new SessionRouter(), handshake: DEFAULT_HANDSHAKE, providers: runtime.providers, env, reads, emitEvent: (message) => emitted.push(message) }).commands;
    expect([deps.reads, deps.compaction?.handover.env, deps.keepalive?.rebuild.env]).toEqual([reads, env, env]);

    const invalidated = spyOn(runtime.cache, "invalidate");
    const reprimed = spyOn(runtime.cache, "reprimeFromDisk").mockResolvedValue({ kind: "superseded" } as never);
    await deps.compaction?.repoint?.("ada", config, "main");
    expect([invalidated.mock.calls, reprimed.mock.calls.map(([character, , , rebuild]) => [character, rebuild.thread, rebuild.env])]).toEqual([[["ada", "compaction"]], [["ada", "main", env]]]);

    deps.threadsChanged?.("ada", "side");
    expect(emitted).toEqual([{ type: "threads_changed", character: "ada", thread: "side" }]);

    const noted = spyOn(runtime.historyIndex, "noteMutation");
    deps.historyIndex?.noteMutation?.("ada");
    expect(noted.mock.calls).toEqual([["ada"]]);

    const reloaded = spyOn(runtime.registry, "reloadRuntimeState");
    await deps.archive?.refreshDiscovery?.();
    expect(reloaded).toHaveBeenCalledTimes(1);

    const ensured = spyOn(autonomy, "ensureState");
    const settled = spyOn(autonomy, "settled");
    await deps.onCharacterCreated?.("ada");
    expect([reloaded.mock.calls.length, ensured.mock.calls.map(([character]) => character), settled.mock.calls]).toEqual([2, ["ada"], [["ada"]]]);
    const created = await deps.activate?.register("ada", runtime.registry.effectiveConfig("ada"));
    expect([created, settled.mock.calls.length]).toEqual([ensured.mock.results.at(-1)?.value as boolean, 2]);
  } finally {
    await runtime.shutdown();
  }
});

test("without an environment, reads or a place to send events, the commands get none of them", async () => {
  const { config, env } = await world();
  const runtime = await createRuntime({ config, providers: {}, env });
  try {
    const deps = buildCommandPathDeps({ runtime, autonomy: new TurnAutonomyBridge(runtime.autonomy), diagnostics: new Diagnostics(), router: new SessionRouter(), handshake: DEFAULT_HANDSHAKE, providers: runtime.providers }).commands;
    expect(["reads" in deps, "threadsChanged" in deps, "env" in required(deps.compaction).handover, "env" in required(deps.keepalive).rebuild]).toEqual([false, false, false, false]);
    const reprimed = spyOn(runtime.cache, "reprimeFromDisk").mockResolvedValue({ kind: "superseded" } as never);
    await deps.compaction?.repoint?.("ada", config, "main");
    expect(reprimed.mock.calls.map(([, , , rebuild]) => "env" in rebuild)).toEqual([false]);
  } finally {
    await runtime.shutdown();
  }
});

test("an archive reads the character's workspace setup from disk, not from what was loaded before", async () => {
  const { config, env } = await world();
  const runtime = await createRuntime({ config, providers: {}, env });
  try {
    const deps = buildCommandPathDeps({ runtime, autonomy: new TurnAutonomyBridge(runtime.autonomy), diagnostics: new Diagnostics(), router: new SessionRouter(), handshake: DEFAULT_HANDSHAKE, providers: runtime.providers, env }).commands;
    const before = characterWorkspace(runtime.registry.globalConfig(), "ada").promptFiles;
    await writeFile(join(config.dirs.config, "characters", "ada", "config.toml"), '[[prompt]]\nworkspace = "LATER.md"\n');
    expect([before.includes("LATER.md"), required(deps.archive?.workspace?.("ada")).promptFiles.includes("LATER.md")]).toEqual([false, true]);
  } finally {
    await runtime.shutdown();
  }
});

test("the compact command writes its handover with the thread's own model, on the ledger as its character's compaction", async () => {
  const { config, env } = await world();
  const asked: SidecarRequest[] = [];
  const answer = (request: SidecarRequest): GenerateResponse => {
    asked.push(request);
    const text = "<handover>They said x four times.</handover>";
    return { model: request.model, content: text, content_blocks: [{ type: "text", text }], finish_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0 }, timing: { total_ms: 1, time_to_first_token_ms: 1 } };
  };
  const providers = { anthropic: { generate: async (request: SidecarRequest) => answer(request), stream: async function* (request: SidecarRequest) { yield* eventsForResponse(answer(request)); } } };
  const runtime = await createRuntime({ config, providers, env });
  try {
    const deps = required(buildCommandPathDeps({ runtime, autonomy: new TurnAutonomyBridge(runtime.autonomy), diagnostics: new Diagnostics(), router: new SessionRouter(), handshake: DEFAULT_HANDSHAKE, providers: runtime.providers, env }).commands.compaction);
    spyOn(runtime.cache, "reprimeFromDisk").mockResolvedValue({ kind: "superseded" } as never);
    const engine = await runtime.registry.getOrCreate("ada", "main");
    for (const [index, role] of (["user", "assistant", "user", "assistant"] as const).entries()) {
      await engine.appendMessage({ msg_id: `m_${String(index)}`, role, content: "x", content_blocks: [{ type: "text", text: "x" }], images: [], timestamp: "2026-11-24T00:00:00Z" });
    }
    expect(await compact(engine, { config: runtime.config, ...deps }, { keep_turns: 1 })).toMatchObject({ compacted_turns: 1, handover: "They said x four times." });
    expect(asked.map((request) => [request.model, request.context?.character, request.context?.thread, request.context?.call_type, request.context?.foreground])).toEqual([[required(config.models.chat.values().next().value).modelId, "ada", "main", "compaction", true]]);
  } finally {
    await runtime.shutdown();
  }
});

describe("the message handler's registry", () => {
  test("names the character asked for or the default one, and says why when it can't", () => {
    const registry = handlerRegistry({
      resolveCharacter: (selected) => {
        if (selected === "ghost") throw new CharacterError("not_found", "no character named ghost");
        if (selected === "odd") throw "the registry is unreadable";
        return selected ?? "ada";
      },
    });
    expect(["bo", null, "ghost", "odd"].map((name) => registry.resolveCharacter(name))).toEqual([
      { name: "bo" }, { name: "ada" }, { error: "no character named ghost" }, { error: "the registry is unreadable" },
    ]);
  });

  test("keeps a thread the character has and sends a missing or unknown one to the latest, unless the registry can't list threads", () => {
    const listThreads = () => [{ id: "main" }, { id: "side" }] as unknown as ReturnType<CharacterRegistry["listThreads"]>;
    const latestThread = () => "main";
    const full = handlerRegistry({ resolveCharacter: () => "ada", listThreads, latestThread });
    expect(["side", "gone", null].map((thread) => full.resolveThread?.("ada", thread))).toEqual(["side", "main", "main"]);
    for (const partial of [{}, { listThreads }, { latestThread }]) {
      const registry = handlerRegistry({ resolveCharacter: () => "ada", ...partial });
      expect(["gone", null].map((thread) => registry.resolveThread?.("ada", thread))).toEqual(["gone", null]);
    }
  });
});

test("a command's effects, as its arguments select them, say whether it changes state and whether it only reads", () => {
  const command = (name: string, args: unknown): Command => ({ name, args });
  expect([
    command("config", { key: "chat.model" }), command("config", { key: "chat.model", value: "fast" }), command("config", null), command("config", ["value"]),
    command("compact", { dry_run: true }), command("compact", {}), command("status", {}), command("switch_character", { name: "ada" }), command("no_such_command", {}),
  ].map((cmd) => [commandChangesState(cmd), commandOnlyReads(cmd)])).toEqual([
    [false, true], [true, false], [false, true], [false, true],
    [false, true], [true, false], [false, true], [false, false], [true, false],
  ]);
});

describe("budget and plan limit warnings after a turn", () => {
  const NOW = Date.parse("2026-03-18T12:00:00Z");
  const daily = { name: "daily", period: "day" as const, cost_usd: 1, warn_fractions: [0.5] };
  const nowhere = (name: string): string => join(testTmp("shore-deps-missing"), name, "shore.db");
  const OPUS: PlanCall = { sdk: "claude_agent", model: "opus" };
  const GEMINI: PlanCall = { sdk: "agy", model: "gemini-4-carbon" };

  function spentLedger(cost: number): string {
    const path = join(mkdtempSync(testTmp("shore-deps-ledger-")), "shore.db");
    const ledger = Ledger.create(path);
    ledger.database.query(
      `INSERT INTO calls (ts, character, provider, api_key_name, model, call_type, input_tokens, output_tokens,
         cache_read_tokens, cache_write_tokens, total_ms, ttft_ms, finish_reason, thinking_enabled, total_cost)
       VALUES ('2026-03-18T11:00:00+00:00', 'ada', 'anthropic', 'default', 'claude-opus-4-6', 'message', 10, 5, 0, 0, 100, 10, 'end_turn', 0, ?1)`,
    ).run(cost);
    ledger.close();
    return path;
  }

  test("a character with a budget is warned from the ledger as it crosses a threshold", async () => {
    try {
      const warnings = usageBudgetWarnings(spentLedger(0.8), () => ({ timezone: "utc", budgets: [daily] }), () => NOW);
      expect((await warnings("ada")).map((warning) => [warning.budget, warning.crossed_warn_at])).toEqual([["daily", [0.5]]]);
    } finally {
      closeLedgers();
    }
  });

  test("a character with no budget is never warned and the ledger isn't opened, and a ledger that can't be opened warns of nothing", async () => {
    const errors = spyOn(shoreLog, "error").mockImplementation(() => {});
    try {
      const unbudgeted: [string, UsageConfig | undefined][] = [["none", undefined], ["empty", { budgets: [] }], ["unset", {}]];
      for (const [name, usage] of unbudgeted) {
        expect(await usageBudgetWarnings(nowhere(name), () => usage, () => NOW)("ada")).toEqual([]);
      }
      expect(errors.mock.calls).toEqual([]);
      expect(await usageBudgetWarnings(nowhere("budgeted"), () => ({ timezone: "utc", budgets: [daily] }), () => NOW)("ada")).toEqual([]);
      expect(errors.mock.calls).toHaveLength(1);
    } finally {
      errors.mockRestore();
      closeLedgers();
    }
  });

  test("plan limit warnings come once the plan's limits are known, and the ledger isn't opened before", async () => {
    const errors = spyOn(shoreLog, "error").mockImplementation(() => {});
    configureClaudePlanLimits({
      home: mkdtempSync(testTmp("shore-deps-plan-")),
      fetch: () => Promise.resolve({ status: "ok", poll: { subscription_type: "pro", five_hour: { percent_used: 0.85, resets_at: new Date(NOW + 3_600_000).toISOString() }, seven_day: null } }),
    });
    try {
      const warnings = planLimitWarnings(spentLedger(0), () => undefined, () => NOW);
      expect([await warnings("ada", OPUS), await planLimitWarnings(nowhere("unknown plan"), () => undefined, () => NOW)("ada", OPUS), errors.mock.calls]).toEqual([[], [], []]);
      await refreshClaudePlanLimits(0, NOW);
      expect((await warnings("ada", OPUS)).map((warning) => [warning.window, warning.crossed_warn_at])).toEqual([["five_hour", [0.8]]]);
      expect(await planLimitWarnings(nowhere("known plan"), () => undefined, () => NOW)("ada", OPUS)).toEqual([]);
      expect(errors.mock.calls).toHaveLength(1);
    } finally {
      errors.mockRestore();
      configureClaudePlanLimits();
      closeLedgers();
    }
  });

  test("after a reply on agy, agy's limits are read again first and its warnings are for the models the reply used", async () => {
    const errors = spyOn(shoreLog, "error").mockImplementation(() => {});
    const resets = new Date(NOW + 3_600_000).toISOString();
    let reads = 0;
    configureAgyAccount(() => {
      reads += 1;
      return Promise.resolve({ signedIn: true, detail: "", limits: [
        { group: "Gemini Models", label: "Five Hour Limit Remaining", percentLeft: 15, resetsAt: resets },
        { group: "Claude and GPT models", label: "Five Hour Limit Remaining", percentLeft: 1, resetsAt: resets },
      ] });
    });
    try {
      const warnings = planLimitWarnings(spentLedger(0), () => undefined, () => NOW);
      expect((await warnings("ada", GEMINI)).map((warning) => [warning.limit, warning.crossed_warn_at])).toEqual([["agy Gemini Models 5-hour limit", [0.8]]]);
      expect([reads, await warnings("ada", GEMINI), reads]).toEqual([1, [], 2]);
      expect([await planLimitWarnings(nowhere("agy"), () => undefined, () => NOW)("ada", GEMINI), reads, errors.mock.calls.length]).toEqual([[], 3, 1]);
    } finally {
      errors.mockRestore();
      configureAgyAccount();
      closeLedgers();
    }
  });
});

interface Daemon {
  configDir: string;
  configPath: string;
  env: Record<string, string>;
  runtime: ShoreRuntime;
  autonomy: TurnAutonomyBridge;
  router: SessionRouter;
  frames: Map<number, ServerMessage[]>;
  assembly: CommandAssembly;
  load: (toml: string) => Promise<LoadedConfig>;
}

function mcpServers(tools: Record<string, McpTool[]> = {}) {
  const connected: string[] = [];
  const shut: string[] = [];
  const refusing = new Set<string>();
  const shutdowns: { held?: Promise<void> } = {};
  const connectMcp = (spec: McpServerSpec): Promise<McpClient> => {
    connected.push(spec.name);
    if (refusing.has(spec.name)) return Promise.reject(new Error(`${spec.name} refused`));
    return Promise.resolve({
      server: spec.name,
      listTools: () => Promise.resolve(tools[spec.name] ?? []),
      call: () => Promise.reject(new McpTransportError(`${spec.name} went away`)),
      shutdown: async () => {
        shut.push(spec.name);
        await shutdowns.held;
      },
    } as unknown as McpClient);
  };
  return { connected, shut, refusing, shutdowns, connectMcp };
}

async function withDaemon(
  options: { toml?: string; handshake?: HandshakeProvider; connectMcp?: (spec: McpServerSpec) => Promise<McpClient>; env?: boolean },
  run: (daemon: Daemon) => Promise<void>,
): Promise<void> {
  setTestEnv(KEY_ENV, "fixture-key");
  const root = await mkdtemp(testTmp("shore-command-deps-"));
  const configDir = join(root, "config");
  const configPath = join(configDir, "config.toml");
  await mkdir(join(configDir, "characters", "ada", "workspace"), { recursive: true });
  await writeFile(join(configDir, "characters", "ada", "workspace", "SOUL.md"), "Ada");
  await writeFile(configPath, options.toml ?? "");
  const env = { [KEY_ENV]: "fixture-key", SHORE_CONFIG_DIR: configDir, SHORE_DATA_DIR: join(root, "data"), SHORE_CACHE_DIR: join(root, "cache"), SHORE_RUNTIME_DIR: join(root, "run") };
  const load = async (toml: string): Promise<LoadedConfig> => {
    await writeFile(configPath, toml);
    return loadConfig(configPath, { env, onWarn: () => {}, deferEnvironment: true });
  };
  const runtime = await createRuntime({ config: await load(options.toml ?? ""), configPath, providers: {}, env, ...(options.connectMcp === undefined ? {} : { connectMcp: options.connectMcp }) });
  const router = new SessionRouter();
  const frames = new Map<number, ServerMessage[]>();
  for (const id of [1, 2, 3]) {
    const received: ServerMessage[] = [];
    frames.set(id, received);
    router.registerSession({ id, clientType: "test", clientName: `test-${String(id)}`, capabilities: [], character: null, thread: null }, (message) => {
      received.push(message);
      return Promise.resolve();
    });
  }
  const autonomy = new TurnAutonomyBridge(runtime.autonomy);
  const assembly: CommandAssembly = {
    runtime, autonomy, diagnostics: new Diagnostics(), router, handshake: options.handshake ?? DEFAULT_HANDSHAKE, providers: runtime.providers,
    ...(options.env === false ? {} : { env }),
  };
  try {
    await run({ configDir, configPath, env, runtime, autonomy, router, frames, assembly, load });
  } finally {
    await runtime.autonomy.shutdown();
    await runtime.shutdown();
  }
}

const cachedRequest = { sdk: "anthropic", model: "claude-fixture", api_key: "", messages: [], max_tokens: 1 } as unknown as SidecarRequest;

test("a chat turn's tools work in that turn's thread, and stop with its signal", async () => {
  await withDaemon({}, async ({ runtime, env }) => {
    const turn = { thread: "side", send: () => {}, now: () => "", newMessageId: () => "m", signal: new AbortController().signal };
    const tools = buildGenerationDeps({ runtime, providers: runtime.providers, autonomy: new TurnAutonomyBridge(runtime.autonomy), diagnostics: new Diagnostics(), env, uploads: testUploads(), emitEvent: () => {} }).tools?.("ada", turn);
    expect([tools?.thread, tools?.signal === turn.signal]).toEqual(["side", true]);
  });
});

test("releasing a deleted character forgets its keepalive, autonomy, cached request, captured calls and open threads, and leaves the sessions on it, so that they go to nobody else", async () => {
  await withDaemon({}, async ({ runtime, autonomy, router, assembly }) => {
    router.setSelectedCharacter(1, "ada");
    router.setSelectedCharacter(2, "bo");
    autonomy.ensureState("ada", runtime.registry.effectiveConfig("ada"));
    await autonomy.settled("ada");
    runtime.cache.set("ada", cachedRequest, undefined, true, "side");
    runtime.callStore?.recordCall({ call_id: "c-1", ts: new Date(), character: "ada", usage: { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 }, request_body: "{}" });
    const seen = () => [runtime.keepalive.warmThread("ada"), runtime.autonomy.characters(), runtime.cache.cachedCharacters(), runtime.callStore?.callCount(), router.characterFor(1), router.characterFor(2)];
    const open = await runtime.registry.getOrCreate("ada");
    expect(seen()).toEqual(["side", ["ada"], ["ada"], 1, "ada", "bo"]);
    await buildCommandPathDeps(assembly).commands.archive?.releaseCharacter?.("ada");
    expect(seen()).toEqual([undefined, [], [], 0, "ada", "bo"]);
    expect(await runtime.registry.getOrCreate("ada")).not.toBe(open);
    expect(autonomy.ensureState("ada", runtime.registry.effectiveConfig("ada"))).toBe(true);
  });
});

test("an archive rebuilds the cached request only when the thread is the one being kept warm, or about to be, or the latest when none is", async () => {
  await withDaemon({}, async ({ runtime, assembly }) => {
    const { config, registry, cache, cacheRefresh } = runtime;
    await registry.createThread("ada", "side");
    await registry.createThread("ada", "late");
    const index = required(registry.threads("ada"));
    for (const record of index.threads) writeConversation(conversationOf(config.dirs.data, "ada", record.id), `${JSON.stringify({ msg_id: record.id, role: "user", timestamp: record.id === "late" ? "2026-11-03T00:00:00Z" : "2026-11-02T00:00:00Z", content_blocks: [{ type: "text", text: "hello" }], images: [], alternatives: [] })}\n`);
    const reprimed = spyOn(cache, "reprimeFromDisk").mockResolvedValue({ kind: "superseded" } as never);
    const repoint = required(buildCommandPathDeps(assembly).commands.compaction?.repoint);
    const rebuilt = async (): Promise<(string | undefined)[]> => {
      reprimed.mockClear();
      for (const { id } of index.threads) await repoint("ada", config, id);
      return reprimed.mock.calls.map(([, , , rebuild]) => rebuild.thread);
    };
    expect(await rebuilt()).toEqual(["late"]);
    cache.set("ada", cachedRequest, undefined, true, "side");
    expect(await rebuilt()).toEqual(["side"]);
    cacheRefresh.refresh("ada", "thread_change", "main");
    expect(await rebuilt()).toEqual(["main"]);
  });
});

test("a cached request refreshed with no thread named is rebuilt for the one it was for", async () => {
  await withDaemon({}, async ({ runtime, assembly }) => {
    const asked = spyOn(runtime.cacheRefresh, "refresh").mockImplementation(() => {});
    const wired = buildCommandPathDeps(assembly).dispatchRuntime;
    wired.refreshCachedRequest("ada");
    runtime.cache.set("ada", cachedRequest, undefined, true, "side");
    wired.refreshCachedRequest("ada", "model_setting_change");
    wired.refreshCachedRequest("ada", "thread_change", "main");
    expect(asked.mock.calls).toEqual([["ada", "model_change", undefined], ["ada", "model_setting_change", "side"], ["ada", "thread_change", "main"]]);
  });
});

test("a refreshed prompt rebuilds the character's cached request, with the daemon's environment when there is one", async () => {
  for (const withEnv of [true, false]) {
    await withDaemon({ env: withEnv }, async ({ runtime, env, assembly }) => {
      const invalidated = spyOn(runtime.cache, "invalidate");
      const reprimed = spyOn(runtime.cache, "reprimeFromDisk").mockResolvedValue({ kind: "superseded" } as never);
      buildCommandPathDeps(assembly).runtime.notifyPromptSnapshotRefreshed("ada");
      await until(() => reprimed.mock.calls.length > 0, "the reprime");
      expect([invalidated.mock.calls, reprimed.mock.calls.map(([character, , , rebuild]) => [character, rebuild.mcpRegistry === runtime.mcp, rebuild.env])]).toEqual([
        [["ada", "prompt_reload"]], [["ada", true, withEnv ? env : undefined]],
      ]);
      expect(reprimed.mock.calls.map(([, , , rebuild]) => "env" in rebuild)).toEqual([withEnv]);
    });
  }
});

test("the global config is read again from its file with the daemon's environment, leaving its .env for later, and not at all when it won't load", async () => {
  const PROBE = "SHORE_COMMAND_DEPS_PROBE";
  unsetTestEnv(PROBE);
  await withDaemon({}, async ({ configDir, configPath, env, assembly }) => {
    const reload = buildCommandPathDeps(assembly).dispatchRuntime;
    await writeFile(join(configDir, ".env"), `${PROBE}=from-dotenv\n`);
    await writeFile(configPath, '[chat]\nmodel = "fast"\n');
    const loaded = reload.reloadGlobalConfig();
    expect([loaded?.app.chat.model, loaded?.dirs.data, process.env[PROBE]]).toEqual(["fast", env.SHORE_DATA_DIR, undefined]);
    await writeFile(configPath, "[chat\n");
    const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      expect(reload.reloadGlobalConfig()).toBeUndefined();
      expect(warned.mock.calls.map(([line]) => String(line).startsWith(`shore: could not re-read ${configPath}: `))).toEqual([true]);
    } finally {
      warned.mockRestore();
    }
  });
});

describe("applying a reloaded config", () => {
  test("takes in its .env and subscription providers, indexes the characters there now and says what changed", async () => {
    const PROBE = "SHORE_COMMAND_DEPS_APPLIED";
    unsetTestEnv(PROBE);
    await withDaemon({}, async ({ configDir, runtime, autonomy, assembly, load }) => {
      autonomy.ensureState("ada", runtime.registry.effectiveConfig("ada"));
      await autonomy.settled("ada");
      await mkdir(join(configDir, "characters", "bo", "workspace"), { recursive: true });
      await writeFile(join(configDir, "characters", "bo", "workspace", "SOUL.md"), "Bo");
      await writeFile(join(configDir, ".env"), `${PROBE}=applied\n`);
      setSubscriptionProviders([]);
      const summary = await applyReloadedConfig(assembly, await load("[compaction]\nkeep_recent_turns = 7\n"));
      await autonomy.settled("ada");
      expect(summary).toEqual({ characterDiscoveryChanged: true, droppedEngines: 0 });
      expect([process.env[PROBE], DEFAULT_SUBSCRIPTION_PROVIDERS.map((provider) => isSubscriptionProvider(provider)), runtime.historyIndex.registeredCharacters().sort(), runtime.registry.effectiveConfig("ada").app.compaction.keep_recent_turns]).toEqual([
        "applied", DEFAULT_SUBSCRIPTION_PROVIDERS.map(() => true), ["ada", "bo"], 7,
      ]);
      await runtime.registry.getOrCreate("bo", "main");
      await rm(join(configDir, "characters", "bo"), { recursive: true });
      expect(await applyReloadedConfig(assembly, await load(""))).toEqual({ characterDiscoveryChanged: true, droppedEngines: 1 });
    });
  });

  test("shows every session that has a character its history again, past one whose history can't be read", async () => {
    const asked: unknown[][] = [];
    const handshake = {
      ...DEFAULT_HANDSHAKE,
      history: (character: string | null, thread?: string | null): Promise<HistorySnapshot> => {
        asked.push([character, thread]);
        if (thread === "broken") return Promise.reject(new Error("history unreadable"));
        return Promise.resolve({ messages: [], previousSegment: null, handover: null, config: {}, selectedCharacter: character, selectedThread: thread ?? null, revision: 1 });
      },
    };
    const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      await withDaemon({ handshake }, async ({ router, frames, assembly, load }) => {
        router.setSelectedCharacter(1, "ada");
        router.setSelectedThread(1, "broken");
        router.setSelectedCharacter(3, "ada");
        router.setSelectedThread(3, "side");
        await applyReloadedConfig(assembly, await load(""));
        expect([asked, [1, 2, 3].map((id) => frames.get(id)?.map((frame) => frame.type))]).toEqual([[["ada", "broken"], ["ada", "side"]], [[], [], ["history"]]]);
        expect(warned.mock.calls.filter(([line]) => String(line).startsWith("shore: could not push history to session 1: "))).toHaveLength(1);
      });
    } finally {
      warned.mockRestore();
    }
  });
});

describe("reloading MCP servers", () => {
  const NOTES = '[mcp.notes]\ncommand = "notes"\n';
  const SEARCH = '[mcp.search]\ncommand = "search"\n';

  const held = (assembly: CommandAssembly) => [...assembly.runtime.mcp.registries.values()];
  const statuses = (runtime: ShoreRuntime) => runtime.mcp.serverStatus(runtime.registry.globalConfig().app.mcp).map((server) => [server.name, server.state]);

  const rebuilt = (runtime: ShoreRuntime) => {
    runtime.cache.set("ada", cachedRequest, undefined, false);
    spyOn(runtime.cache, "reprimeFromDisk").mockResolvedValue({ kind: "superseded" } as never);
    const invalidated = spyOn(runtime.cache, "invalidate");
    return () => invalidated.mock.calls.filter(([, reason]) => reason === "mcp_reload");
  };

  test("the same servers keep running as they are, and the cached requests are left alone", async () => {
    const mcp = mcpServers();
    await withDaemon({ toml: NOTES, connectMcp: mcp.connectMcp }, async ({ runtime, assembly, load }) => {
      const running = held(assembly);
      const reloads = rebuilt(runtime);
      await applyReloadedConfig(assembly, await load(NOTES));
      expect([mcp.connected, mcp.shut, held(assembly), reloads()]).toEqual([["notes"], [], running, []]);
    });
  });

  test("a changed server is connected anew and the old one shut down, past the one that stays", async () => {
    const mcp = mcpServers();
    await withDaemon({ toml: NOTES + SEARCH, connectMcp: mcp.connectMcp }, async ({ runtime, assembly, load }) => {
      await applyReloadedConfig(assembly, await load(NOTES + '[mcp.search]\ncommand = "search"\nargs = ["--deep"]\n'));
      expect([mcp.connected, mcp.shut, statuses(runtime)]).toEqual([["notes", "search", "search"], ["search"], [["notes", "connected"], ["search", "connected"]]]);
    });
  });

  test("new servers are connected, the running ones kept, and every cached request rebuilt with the new tools, past one that fails", async () => {
    for (const withEnv of [true, false]) {
      const mcp = mcpServers();
      await withDaemon({ toml: NOTES, connectMcp: mcp.connectMcp, env: withEnv }, async ({ runtime, env, assembly, load }) => {
        runtime.cache.set("ada", cachedRequest, undefined, false);
        runtime.cache.set("bo", cachedRequest, undefined, false);
        const invalidated = spyOn(runtime.cache, "invalidate");
        const reprimed = spyOn(runtime.cache, "reprimeFromDisk").mockImplementation((character) => character === "ada" ? Promise.reject(new Error("disk gone")) : Promise.resolve({ kind: "superseded" }));
        const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
        try {
          await applyReloadedConfig(assembly, await load(NOTES + SEARCH));
          expect([mcp.connected, mcp.shut, statuses(runtime)]).toEqual([
            ["notes", "search"], [], [["notes", "connected"], ["search", "connected"]],
          ]);
          expect(invalidated.mock.calls).toEqual([["ada", "mcp_reload"], ["bo", "mcp_reload"]]);
          expect(reprimed.mock.calls.map(([character, , , rebuild]) => [character, rebuild.mcpRegistry === runtime.mcp, "env" in rebuild, rebuild.env])).toEqual([
            ["ada", true, withEnv, withEnv ? env : undefined], ["bo", true, withEnv, withEnv ? env : undefined],
          ]);
          expect(warned.mock.calls.map(([line]) => String(line))).toContain("shore: keepalive reprime failed for ada: Error: disk gone");
        } finally {
          warned.mockRestore();
        }
      });
    }
  });

  test("servers that all fail to connect leave the running ones in place, and are not retried", async () => {
    const mcp = mcpServers();
    const quiet = [spyOn(shoreLog, "error").mockImplementation(() => {}), spyOn(shoreLog, "warn").mockImplementation(() => {})];
    try {
      await withDaemon({ toml: NOTES, connectMcp: mcp.connectMcp }, async ({ runtime, assembly, load }) => {
        const running = held(assembly);
        const reloads = rebuilt(runtime);
        mcp.refusing.add("search");
        const config = await load(SEARCH);
        jest.useFakeTimers();
        try {
          await applyReloadedConfig(assembly, config);
          jest.advanceTimersByTime(5_000);
        } finally {
          jest.useRealTimers();
        }
        await new Promise((resolve) => { setImmediate(resolve); });
        expect([mcp.connected, mcp.shut, held(assembly), reloads()]).toEqual([["notes", "search"], [], running, []]);
      });
    } finally {
      for (const spy of quiet) spy.mockRestore();
    }
  });

  test("a server that can't be reached with its new settings goes on being served over the connection it had, to each character its own, until a reload reaches it", async () => {
    const mcp = mcpServers({ notes: [{ server: "notes", name: "find", description: "find", input_schema: { type: "object", properties: {} }, repeatable: false }] });
    const quiet = [spyOn(shoreLog, "error").mockImplementation(() => {}), spyOn(shoreLog, "warn").mockImplementation(() => {})];
    const at = (deep: string) => `[mcp.notes]\ncommand = "notes"\nargs = ["${deep}"]\n`;
    try {
      await withDaemon({ toml: at("one"), connectMcp: mcp.connectMcp }, async ({ configDir, runtime, assembly, load }) => {
        const own = join(configDir, "characters", "bo", "config.toml");
        await mkdir(join(configDir, "characters", "bo", "workspace"), { recursive: true });
        await writeFile(join(configDir, "characters", "bo", "workspace", "SOUL.md"), "Bo");
        await writeFile(own, at("bo's"));
        await applyReloadedConfig(assembly, await load(at("one")));
        const serving = (character: string) => runtime.mcp.serverStatus(runtime.registry.effectiveConfig(character).app.mcp).map((server) => [server.name, server.state]);
        const offered = (character: string) => runtime.mcp.tools(runtime.registry.effectiveConfig(character).app.mcp).map((tool) => tool.full_name);
        const heldBy = (character: string) => {
          const [[name, server] = []] = [...runtime.registry.effectiveConfig(character).app.mcp];
          return name === undefined || server === undefined ? undefined : runtime.mcp.registries.get(mcpServerKey(name, server));
        };
        const [adas, bos] = [heldBy("ada"), heldBy("bo")];
        expect([adas === undefined, bos === undefined, adas === bos]).toEqual([false, false, false]);

        mcp.refusing.add("notes");
        await writeFile(own, at("bo's new"));
        for (const again of ["two", "three"]) {
          await applyReloadedConfig(assembly, await load(at(again)));
          expect([offered("ada"), offered("bo"), serving("ada"), mcp.shut]).toEqual([["mcp__notes__find"], ["mcp__notes__find"], [["notes", "connected"]], []]);
          expect([heldBy("ada") === adas, heldBy("bo") === bos]).toEqual([true, true]);
        }

        mcp.refusing.clear();
        await applyReloadedConfig(assembly, await load(at("three")));
        expect([offered("ada"), serving("ada"), mcp.shut]).toEqual([["mcp__notes__find"], [["notes", "connected"]], ["notes", "notes"]]);
        expect(heldBy("ada") === adas).toBe(false);
      });
    } finally {
      for (const spy of quiet) spy.mockRestore();
    }
  });

  test("a server that could never be reached is looked for at its new settings, not at the old ones", async () => {
    const mcp = mcpServers();
    const quiet = [spyOn(shoreLog, "error").mockImplementation(() => {}), spyOn(shoreLog, "warn").mockImplementation(() => {})];
    try {
      mcp.refusing.add("notes");
      await withDaemon({ toml: NOTES, connectMcp: mcp.connectMcp }, async ({ assembly, load }) => {
        const [before] = held(assembly);
        await applyReloadedConfig(assembly, await load('[mcp.notes]\ncommand = "notes"\nargs = ["--deep"]\n'));
        expect([held(assembly).length, held(assembly)[0] === before]).toEqual([1, false]);
      });
    } finally {
      for (const spy of quiet) spy.mockRestore();
    }
  });

  test("taking every server away shuts the running ones down", async () => {
    const mcp = mcpServers();
    await withDaemon({ toml: NOTES, connectMcp: mcp.connectMcp }, async ({ assembly, load }) => {
      await applyReloadedConfig(assembly, await load(""));
      expect([mcp.shut, held(assembly)]).toEqual([["notes"], []]);
    });
  });

  const recoveries = (runtime: ShoreRuntime) => {
    runtime.cache.set("ada", cachedRequest, undefined, false);
    spyOn(runtime.cache, "reprimeFromDisk").mockResolvedValue({ kind: "superseded" } as never);
    const invalidated = spyOn(runtime.cache, "invalidate");
    return () => invalidated.mock.calls.filter(([, reason]) => reason === "mcp_recovery");
  };

  const tool = (name: string): McpTool => ({ server: "search", name, description: name, input_schema: { type: "object", properties: {} }, repeatable: false });

  test("a server that comes back with new tools after its registry was replaced leaves the cached requests alone", async () => {
    const tools = { search: [tool("find")] };
    const mcp = mcpServers(tools);
    const quiet = [spyOn(shoreLog, "error").mockImplementation(() => {}), spyOn(shoreLog, "warn").mockImplementation(() => {})];
    try {
      await withDaemon({ toml: NOTES, connectMcp: mcp.connectMcp }, async ({ runtime, assembly, load }) => {
        await applyReloadedConfig(assembly, await load(NOTES + SEARCH));
        const refreshed = recoveries(runtime);
        const replaced = required(held(assembly).find((registry) => registry.serverStatus()[0]?.name === "search"));
        const back = await load(NOTES);
        tools.search = [tool("find"), tool("more")];
        let release = (): void => {};
        mcp.shutdowns.held = new Promise((resolve) => { release = resolve; });
        jest.useFakeTimers();
        try {
          expect(await outcomeOf(replaced.call("mcp__search__find", {}, new Texts()))).toThrow("search went away");
          jest.advanceTimersByTime(5_000);
        } finally {
          jest.useRealTimers();
        }
        await until(() => mcp.connected.length === 3, "the search server coming back");
        const reloading = applyReloadedConfig(assembly, back);
        await until(() => !runtime.mcp.holds(replaced), "the registry being replaced");
        release();
        await reloading;
        expect(refreshed()).toEqual([]);
      });
    } finally {
      for (const spy of quiet) spy.mockRestore();
    }
  });

  test("a reloaded server that comes back later with new tools rebuilds the cached requests", async () => {
    const mcp = mcpServers({ search: [tool("find")] });
    const quiet = [spyOn(shoreLog, "error").mockImplementation(() => {}), spyOn(shoreLog, "warn").mockImplementation(() => {})];
    try {
      await withDaemon({ toml: NOTES, connectMcp: mcp.connectMcp }, async ({ runtime, assembly, load }) => {
        mcp.refusing.add("search");
        const both = await load(NOTES + SEARCH);
        let refreshed = (): unknown[] => [];
        jest.useFakeTimers();
        try {
          await applyReloadedConfig(assembly, both);
          refreshed = recoveries(runtime);
          mcp.refusing.delete("search");
          jest.advanceTimersByTime(5_000);
        } finally {
          jest.useRealTimers();
        }
        await until(() => refreshed().length > 0, "the refresh");
        expect([refreshed(), runtime.mcp.tools(runtime.registry.globalConfig().app.mcp).map((found) => found.full_name)]).toEqual([[["ada", "mcp_recovery"]], ["mcp__search__find"]]);
      });
    } finally {
      for (const spy of quiet) spy.mockRestore();
    }
  });
});
