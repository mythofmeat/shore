import { afterAll, afterEach, describe, expect, jest, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { KeepaliveService } from "../src/cache/keepalive.ts";
import { LastRequestCache, type KeepaliveReprime } from "../src/cache/last_request.ts";
import { CachedRequestRefresher } from "../src/cache/refresh.ts";
import { TurnAutonomyBridge } from "../src/autonomy/registration.ts";

import type { LoadedConfig } from "../src/config/loader.ts";
import { emptyCatalog } from "../src/config/models.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { Diagnostics } from "../src/diagnostics.ts";
import { MessageStore } from "../src/engine/message_store.ts";
import type { Message } from "../src/engine/types.ts";
import { dispatchCommand } from "../src/handler/commands.ts";
import { buildCommandPathDeps, buildGenerationDeps } from "../src/handler/deps.ts";
import { runGeneration } from "../src/handler/generation.ts";
import type { GenerateResponse, SidecarRequest } from "../src/llm/types.ts";
import { createRuntime } from "../src/runtime.ts";
import { DEFAULT_HANDSHAKE } from "../src/swp/handshake.ts";
import { SessionRouter } from "../src/swp/session.ts";
import { required } from "../src/util/required.ts";
import { restoreTestEnv, setTestEnv } from "./support/env.ts";
import { eventsForResponse } from "./support/stream.ts";
import { testTmp } from "./support/tmp.ts";
import { until } from "./support/until.ts";
import { promptedAppConfig } from "./support/prompt_list.ts";
import { asConversation } from "./support/storage.ts";
import { testUploads } from "./support/uploads.ts";

const KEY_ENV = "SHORE_CACHE_REFRESH_KEY";

afterAll(restoreTestEnv);

async function withAda(check: (config: LoadedConfig, env: Record<string, string>) => Promise<void>): Promise<void> {
  setTestEnv(KEY_ENV, "fixture-key");
  const root = await mkdtemp(testTmp("shore-cache-refresh-"));
  const app = promptedAppConfig();
  app.chat.model = "fixture";
  const models = emptyCatalog();
  models.chat.set("chat.fixture", {
    name: "fixture", qualifiedName: "chat.fixture", category: "chat", providerKey: "anthropic",
    sdk: "anthropic", modelId: "claude-fixture", apiKeyEnv: KEY_ENV,
    maxContextTokens: 200_000, maxOutputTokens: 4096,
  });
  const config: LoadedConfig = {
    app, models, providers: ProviderRegistry.empty(), rawTable: undefined,
    dirs: { config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache"), runtime: join(root, "runtime") },
  };
  const workspace = join(config.dirs.config, "characters", "ada", "workspace");
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, "SOUL.md"), "Ada");
  await check(config, { [KEY_ENV]: "fixture-key" });
}

function turnRequest(): SidecarRequest {
  return { sdk: "anthropic", model: "claude-fixture", api_key: "fixture", messages: [{ role: "user", content: [{ type: "text", text: "the real turn" }] }], context: { character: "ada", call_type: "message", thinking_enabled: false, thread: "main" } } as unknown as SidecarRequest;
}

function message(msg_id: string, role: Message["role"], text: string): Message {
  return { msg_id, role, content: text, images: [], content_blocks: [{ type: "text", text }], alternatives: [], timestamp: new Date().toISOString() };
}

function neverPings(): KeepaliveService {
  return new KeepaliveService(() => { throw new Error("no ping expected"); });
}

test("a turn that finishes during a rebuild keeps its own request and keepalive prefix", async () => {
  await withAda(async (config, env) => {
    const store = await MessageStore.load(asConversation(join(config.dirs.data, "ada", "threads", "main", "active.jsonl")));
    expect(store.messageCount()).toBe(0);
    const keepalive = neverPings();
    const cache = new LastRequestCache(keepalive);
    const turn = turnRequest();
    const decision = await cache.reprimeFromDisk("ada", config.dirs.data, config, {
      env, thread: "main",
      mcpRegistry: { toolDefsFiltered: () => { cache.set("ada", turn, undefined, true, "main"); return []; } },
    });
    expect(decision.kind).toBe("superseded");
    expect(cache.get("ada")).toBe(turn);
    expect(keepalive.warmThread("ada")).toBe("main");
  });
});

function gatedRefresher(results: (() => KeepaliveReprime)[] = []): { refresher: CachedRequestRefresher; rebuilds: (string | undefined)[]; order: string[]; release: () => void; changes: { count: number } } {
  const rebuilds: (string | undefined)[] = [];
  const order: string[] = [];
  const changes = { count: 0 };
  let gate = Promise.withResolvers<void>();
  const refresher = new CachedRequestRefresher({
    disarm: (character) => { order.push(`disarm ${character}`); },
    invalidate: (character) => { order.push(`invalidate ${character}`); changes.count += 1; },
    changesTo: () => changes.count,
    rebuild: async (_character, thread) => {
      rebuilds.push(thread);
      await gate.promise;
      return results.shift()?.() ?? { kind: "superseded" };
    },
    delayMs: 0,
    retryMs: 1,
  });
  return { refresher, rebuilds, order, changes, release: () => { gate.resolve(); gate = Promise.withResolvers<void>(); } };
}

test("the cache is invalidated and keepalive disarmed before refresh returns, and no rebuild has started", () => {
  const { refresher, rebuilds, order } = gatedRefresher();
  refresher.refresh("ada", "model_setting_change", "main");
  expect(order).toEqual(["disarm ada", "invalidate ada"]);
  expect(rebuilds).toEqual([]);
  void refresher.stop();
});

test("several changes in a row share one rebuild, and the last change wins", async () => {
  const { refresher, rebuilds, release } = gatedRefresher();
  refresher.refresh("ada", "model_change", "first");
  refresher.refresh("ada", "thread_change", "second");
  refresher.refresh("ada", "model_setting_change", "third");
  await until(() => rebuilds.length === 1, "the first rebuild");
  expect(rebuilds).toEqual(["third"]);
  release();
  await refresher.stop();
  expect(rebuilds).toEqual(["third"]);
});

test("a change during a rebuild runs one more rebuild with the latest thread", async () => {
  const { refresher, rebuilds, release } = gatedRefresher();
  refresher.refresh("ada", "thread_change", "first");
  await until(() => rebuilds.length === 1, "the first rebuild");
  refresher.refresh("ada", "thread_change", "second");
  refresher.refresh("ada", "thread_change", "third");
  release();
  await until(() => rebuilds.length === 2, "the second rebuild");
  release();
  await refresher.stop();
  expect(rebuilds).toEqual(["first", "third"]);
});

test("a rebuild that fails, or lands mid-turn, tries again a few times and then stops, and not at all if a turn got there first", async () => {
  const failing = (): KeepaliveReprime => { throw new Error("database busy"); };
  const failed = gatedRefresher([failing, () => ({ kind: "disarm" }), () => ({ kind: "disarm" }), () => ({ kind: "disarm" }), () => ({ kind: "disarm" })]);
  failed.refresher.refresh("ada", "model_change", "main");
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    failed.release();
    await until(() => failed.rebuilds.length === attempt, `attempt ${String(attempt)}`);
  }
  failed.release();
  await Bun.sleep(30);
  await failed.refresher.stop();
  expect(failed.rebuilds).toEqual(["main", "main", "main", "main"]);

  const recovers = gatedRefresher([failing, () => ({ kind: "push", request: turnRequest(), keepalive: { intervalMs: undefined, pings: undefined } })]);
  recovers.refresher.refresh("ada", "model_change", "main");
  recovers.release();
  await until(() => recovers.rebuilds.length === 1, "the failed rebuild");
  recovers.release();
  await until(() => recovers.rebuilds.length === 2, "the retry");
  recovers.release();
  await Bun.sleep(30);
  await recovers.refresher.stop();
  expect(recovers.rebuilds).toEqual(["main", "main"]);

  const overtaken = gatedRefresher([() => { overtaken.changes.count += 1; throw new Error("database busy"); }]);
  overtaken.refresher.refresh("ada", "model_change", "main");
  overtaken.release();
  await until(() => overtaken.rebuilds.length === 1, "the overtaken rebuild");
  overtaken.release();
  await Bun.sleep(30);
  await overtaken.refresher.stop();
  expect(overtaken.rebuilds).toEqual(["main"]);
});

test("while a rebuild is waiting or running, its thread counts as the warm one, so archiving that thread can still move it", async () => {
  const { refresher, rebuilds, release } = gatedRefresher();
  refresher.refresh("ada", "thread_change", "side");
  expect(refresher.targetThread("ada")).toBe("side");
  await until(() => rebuilds.length === 1, "the rebuild");
  expect(refresher.targetThread("ada")).toBe("side");
  expect(refresher.targetThread("nova")).toBeUndefined();
  refresher.refresh("ada", "thread_change", "main");
  expect(refresher.targetThread("ada")).toBe("main");
  release();
  await until(() => rebuilds.length === 2, "the rebuild of the new target");
  release();
  await refresher.stop();
  expect(rebuilds).toEqual(["side", "main"]);
});

test("changing the model answers before the rebuild runs, and the rebuild then re-arms keepalive", async () => {
  await withAda(async (config, env) => {
    const runtime = await createRuntime({ config, providers: {}, env });
    try {
      const commands = buildCommandPathDeps({
        runtime, autonomy: new TurnAutonomyBridge(runtime.autonomy), diagnostics: new Diagnostics(),
        router: new SessionRouter(), handshake: DEFAULT_HANDSHAKE, providers: runtime.providers, env,
      });
      const engine = await runtime.registry.getOrCreate("ada", "main");
      await engine.appendMessage(message("m_1", "user", "hello"));
      await engine.appendMessage(message("m_2", "assistant", "hi"));
      runtime.cache.set("ada", turnRequest(), undefined, true, "main");
      const frame = await dispatchCommand(commands, { name: "switch_model", args: { name: "fixture" } }, {
        session: { sessionId: 1, clientId: 1, clientType: "test", clientName: "test", capabilities: [], selectedCharacter: "ada", selectedThread: "main" },
        rid: "change",
        kind: "command",
      });
      expect(frame.type).toBe("command_output");
      expect(runtime.cache.get("ada")).toBeUndefined();
      expect(runtime.keepalive.warmThread("ada")).toBeUndefined();
      await until(() => runtime.cache.get("ada") !== undefined, "the detached rebuild");
      expect(runtime.keepalive.warmThread("ada")).toBe("main");
    } finally {
      await runtime.autonomy.shutdown();
      await runtime.shutdown();
    }
  });
});

test("a refresh rebuilds the request of the thread it is for, though the character has written elsewhere since", async () => {
  await withAda(async (config, env) => {
    const runtime = await createRuntime({ config, providers: {}, env });
    try {
      await runtime.registry.createThread("ada", "roof", {});
      for (const [index, thread] of ["main", "roof"].entries()) {
        const engine = await runtime.registry.getOrCreate("ada", thread);
        const at = (second: number) => new Date(Date.now() - 60_000 + index * 10_000 + second * 1000).toISOString();
        await engine.appendMessage({ ...message(`m_${thread}_1`, "user", `hello from ${thread}`), timestamp: at(1) });
        await engine.appendMessage({ ...message(`m_${thread}_2`, "assistant", "hi"), timestamp: at(2) });
      }
      expect(runtime.registry.latestThread("ada")).toBe("roof");
      runtime.cacheRefresh.refresh("ada", "prompt_reload", "main");
      await until(() => runtime.cache.get("ada") !== undefined, "the rebuild");
      expect(runtime.keepalive.warmThread("ada")).toBe("main");
      expect(JSON.stringify(runtime.cache.get("ada")?.messages)).toContain("hello from main");
    } finally {
      await runtime.autonomy.shutdown();
      await runtime.shutdown();
    }
  });
});

test("a rebuild that starts the moment a turn arms its keepalive finds the turn's reply already written, so the keepalive stays armed", async () => {
  await withAda(async (config, env) => {
    config.app.tools.enabled = [];
    const reply = (request: SidecarRequest): GenerateResponse => ({ model: request.model, content: "hi", content_blocks: [{ type: "text", text: "hi" }], finish_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0 }, timing: { total_ms: 1, time_to_first_token_ms: 1 } });
    const runtime = await createRuntime({ config, providers: { anthropic: { generate: async (request) => reply(request), stream: (request) => eventsForResponse(reply(request)) } }, env });
    try {
      const engine = await runtime.registry.getOrCreate("ada", "main");
      let rebuild: Promise<KeepaliveReprime> | undefined;
      const set = runtime.cache.set.bind(runtime.cache);
      const armed = spyOn(runtime.cache, "set").mockImplementation((...args) => {
        set(...args);
        rebuild = runtime.cache.reprimeFromDisk("ada", config.dirs.data, config, { env, thread: "main", mcpRegistry: { toolDefsFiltered: () => [] } });
      });
      const append = engine.appendMessage.bind(engine);
      const written = spyOn(engine, "appendMessage").mockImplementation(async (msg) => {
        await rebuild;
        await append(msg);
      });
      const session = { sessionId: 1, clientId: 1, clientType: "test", clientName: "test", capabilities: [], selectedCharacter: "ada", selectedThread: "main" };
      const deps = buildGenerationDeps({ runtime, providers: runtime.providers, autonomy: new TurnAutonomyBridge(runtime.autonomy), diagnostics: new Diagnostics(), env, uploads: testUploads(), emitEvent: () => {} });
      await runGeneration(deps, {
        meta: { session, rid: "chat", kind: "message" },
        body: { rid: "chat", text: "hello", stream: true, images: [], image_data: [] },
        charName: "ada", regen: false, rid: "chat", signal: new AbortController().signal, send: async () => {},
      });
      expect(written.mock.calls.map(([msg]) => msg.role)).toEqual(["user", "assistant"]);
      expect((await required(rebuild)).kind).toBe("push");
      expect(runtime.keepalive.warmThread("ada")).toBe("main");
      armed.mockRestore();
      written.mockRestore();
    } finally {
      await runtime.autonomy.shutdown();
      await runtime.shutdown();
    }
  });
});

test("a message sent right after a model change uses the new model, with the rebuild not yet done", async () => {
  await withAda(async (config, env) => {
    config.models.chat.set("anthropic:claude-other", {
      name: "other", qualifiedName: "anthropic:claude-other", category: "chat", providerKey: "anthropic",
      sdk: "anthropic", modelId: "claude-other", apiKeyEnv: KEY_ENV,
      maxContextTokens: 200_000, maxOutputTokens: 4096,
    });
    config.app.tools.enabled = [];
    const seen: SidecarRequest[] = [];
    const reply = (request: SidecarRequest): GenerateResponse => {
      seen.push(request);
      return { model: request.model, content: "hi", content_blocks: [{ type: "text", text: "hi" }], finish_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0 }, timing: { total_ms: 1, time_to_first_token_ms: 1 } };
    };
    const runtime = await createRuntime({ config, providers: { anthropic: { generate: async (request) => reply(request), stream: (request) => eventsForResponse(reply(request)) } }, env });
    try {
      const autonomy = new TurnAutonomyBridge(runtime.autonomy);
      const commands = buildCommandPathDeps({ runtime, autonomy, diagnostics: new Diagnostics(), router: new SessionRouter(), handshake: DEFAULT_HANDSHAKE, providers: runtime.providers, env });
      const session = { sessionId: 1, clientId: 1, clientType: "test", clientName: "test", capabilities: [], selectedCharacter: "ada", selectedThread: "main" };
      const held = Promise.withResolvers<void>();
      const reprime = runtime.cache.reprimeFromDisk.bind(runtime.cache);
      const rebuilt = spyOn(runtime.cache, "reprimeFromDisk").mockImplementation(async (...args) => {
        await held.promise;
        return await reprime(...args);
      });
      expect((await dispatchCommand(commands, { name: "switch_model", args: { name: "other" } }, { session, rid: "change", kind: "command" })).type).toBe("command_output");
      const deps = buildGenerationDeps({ runtime, providers: runtime.providers, autonomy, diagnostics: new Diagnostics(), env, uploads: testUploads(), emitEvent: () => {} });
      await runGeneration(deps, {
        meta: { session, rid: "chat", kind: "message" },
        body: { rid: "chat", text: "hello", stream: true, images: [], image_data: [] },
        charName: "ada", regen: false, rid: "chat", signal: new AbortController().signal, send: async () => {},
      });
      expect(required(seen.at(-1)).model).toBe("claude-other");
      held.resolve();
      await until(() => rebuilt.mock.calls.length > 0, "the rebuild");
      await until(() => runtime.keepalive.warmThread("ada") === "main", "keepalive to come back");
      const armed = await Promise.resolve(runtime.cache.get("ada"));
      expect(required(armed).model).toBe("claude-other");
      rebuilt.mockRestore();
    } finally {
      await runtime.autonomy.shutdown();
      await runtime.shutdown();
    }
  });
});

describe("a refresher on its own clock", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  async function settle(): Promise<void> {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  }

  function clocked(results: (() => KeepaliveReprime)[] = [], timing: { delayMs?: number; retryMs?: number } = {}) {
    const rebuilds: (string | undefined)[] = [];
    const changes = { count: 0 };
    let gate = Promise.withResolvers<void>();
    const refresher = new CachedRequestRefresher({
      disarm: () => {},
      invalidate: () => { changes.count += 1; },
      changesTo: () => changes.count,
      rebuild: async (_character, thread) => {
        rebuilds.push(thread);
        await gate.promise;
        return results.shift()?.() ?? { kind: "superseded" };
      },
      ...timing,
    });
    const open = (): void => {
      gate.resolve();
      gate = Promise.withResolvers<void>();
    };
    const release = async (): Promise<void> => {
      open();
      await settle();
    };
    return { refresher, rebuilds, open, release };
  }

  test("waits 300 ms after a change before rebuilding", async () => {
    jest.useFakeTimers();
    const { refresher, rebuilds, release } = clocked();
    refresher.refresh("ada", "model_change", "main");
    jest.advanceTimersByTime(299);
    expect(rebuilds).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(rebuilds).toEqual(["main"]);
    await release();
    expect(refresher.targetThread("ada")).toBeUndefined();
    expect(jest.getTimerCount()).toBe(0);
    await refresher.stop();
  });

  test("retries a failed rebuild after 30 s, then 60 s, then 120 s, and then gives up", async () => {
    jest.useFakeTimers();
    const disarm = (): KeepaliveReprime => ({ kind: "disarm" });
    const { refresher, rebuilds, release } = clocked([disarm, disarm, disarm, disarm]);
    refresher.refresh("ada", "model_change", "main");
    jest.advanceTimersByTime(300);
    await release();
    const seen: number[] = [];
    for (const wait of [30_000, 60_000, 120_000]) {
      jest.advanceTimersByTime(wait - 1);
      seen.push(rebuilds.length);
      jest.advanceTimersByTime(1);
      jest.advanceTimersByTime(1);
      seen.push(rebuilds.length);
      await release();
    }
    expect(seen).toEqual([1, 2, 2, 3, 3, 4]);
    expect(jest.getTimerCount()).toBe(0);
    await refresher.stop();
  });

  test("a change while a rebuild runs waits for it, then rebuilds at once", async () => {
    jest.useFakeTimers();
    const { refresher, rebuilds, release } = clocked();
    refresher.refresh("ada", "model_change", "first");
    refresher.refresh("ada", "model_change", "first");
    jest.advanceTimersByTime(300);
    await settle();
    refresher.refresh("ada", "thread_change", "second");
    jest.advanceTimersByTime(300);
    await settle();
    expect(rebuilds).toEqual(["first"]);
    await release();
    jest.advanceTimersByTime(0);
    expect(rebuilds).toEqual(["first", "second"]);
    await release();
    await refresher.stop();
  });

  test("a change at any moment as a rebuild finishes is rebuilt in turn", async () => {
    jest.useFakeTimers();
    const missed: number[] = [];
    for (let ticks = 0; ticks < 12; ticks += 1) {
      const { refresher, rebuilds, open, release } = clocked();
      refresher.refresh("ada", "model_change", "first");
      jest.advanceTimersByTime(300);
      open();
      for (let i = 0; i < ticks; i += 1) await Promise.resolve();
      refresher.refresh("ada", "thread_change", "second");
      await settle();
      jest.advanceTimersByTime(300);
      await settle();
      if (!rebuilds.includes("second")) missed.push(ticks);
      await release();
      await refresher.stop();
    }
    expect(missed).toEqual([]);
  });

  test("stopping waits for the rebuild under way, rebuilds nothing more, and cancels every waiting rebuild and retry", async () => {
    jest.useFakeTimers();
    const { refresher, rebuilds, release } = clocked([() => ({ kind: "disarm" }), () => ({ kind: "disarm" })]);
    refresher.refresh("ada", "model_change", "main");
    refresher.refresh("bo", "model_change", "main");
    jest.advanceTimersByTime(300);
    await release();
    await release();
    expect(rebuilds).toEqual(["main", "main"]);
    refresher.refresh("cy", "model_change", "side");
    refresher.refresh("dee", "model_change", "side");
    expect(jest.getTimerCount()).toBe(3);
    jest.advanceTimersByTime(300);
    expect(rebuilds).toEqual(["main", "main", "side"]);
    let stopped = false;
    const stopping = refresher.stop().then(() => { stopped = true; });
    await settle();
    expect(stopped).toBe(false);
    expect(refresher.targetThread("dee")).toBeUndefined();
    await release();
    await stopping;
    expect(rebuilds).toEqual(["main", "main", "side"]);
    expect(jest.getTimerCount()).toBe(0);
    refresher.refresh("ada", "model_change", "late");
    expect(refresher.targetThread("ada")).toBeUndefined();
    jest.advanceTimersByTime(300_000);
    expect(rebuilds).toEqual(["main", "main", "side"]);
  });

  test("stopping during the wait leaves no timer behind", async () => {
    jest.useFakeTimers();
    const { refresher, rebuilds } = clocked();
    refresher.refresh("ada", "model_change", "main");
    await refresher.stop();
    expect(jest.getTimerCount()).toBe(0);
    jest.advanceTimersByTime(300);
    expect(rebuilds).toEqual([]);
  });

  test("neither its wait nor its retries keep the daemon alive", async () => {
    const set = spyOn(globalThis, "setTimeout");
    try {
      const refs = (ms: number) => set.mock.results.filter((_, at) => set.mock.calls[at]?.[1] === ms).map((result) => (result.value as ReturnType<typeof setTimeout>).hasRef());
      const waiting = clocked();
      waiting.refresher.refresh("ada", "model_change", "main");
      expect(refs(300)).toEqual([false]);
      await waiting.refresher.stop();
      const retrying = clocked([() => ({ kind: "disarm" })], { delayMs: 0, retryMs: 50_000 });
      retrying.refresher.refresh("ada", "model_change", "main");
      await until(() => retrying.rebuilds.length === 1, "the rebuild");
      retrying.open();
      await until(() => refs(50_000).length === 1, "the retry to be set");
      expect(refs(50_000)).toEqual([false]);
      await retrying.refresher.stop();
    } finally {
      set.mockRestore();
    }
  });
});

describe("the last request cache", () => {
  const NOW = Date.UTC(2026, 11, 2, 9, 0, 0);

  function caching(read = 2000) {
    const sent: SidecarRequest[] = [];
    let now = NOW;
    const keepalive = new KeepaliveService(async (request) => {
      sent.push(request);
      return { model: request.model, content: "", content_blocks: [], finish_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: read, cache_creation_tokens: 0 }, timing: { total_ms: 1, time_to_first_token_ms: 1 } };
    }, () => now);
    return { cache: new LastRequestCache(keepalive), keepalive, sent, advance: (ms: number) => { now += ms; } };
  }

  test("arms a request it is given warm unless told otherwise, so the first ping is due an interval on", () => {
    const { cache, keepalive } = caching();
    cache.set("ada", turnRequest(), { intervalMs: 60_000, pings: 3 });
    expect(keepalive.nextPingAt("ada")).toBe(NOW + 60_000);
  });

  test("pings a request with no context of its own as a keepalive of the character's thread, without thinking", async () => {
    const { cache, keepalive, sent } = caching();
    const { context: _context, ...bare } = turnRequest();
    cache.set("ada", bare, { intervalMs: 60_000, pings: 3 }, true, "side");
    await keepalive.pingNow("ada");
    expect(sent[0]?.context).toMatchObject({ character: "ada", call_type: "keepalive", thinking_enabled: false, thread: "side" });
  });

  test("lets a wake that read as much as the request cached refresh it", () => {
    const { cache, keepalive, advance } = caching();
    cache.set("ada", turnRequest(), { intervalMs: 60_000, pings: 3, cachedTokens: 1000 });
    advance(30_000);
    keepalive.observe("ada", "claude-fixture", "wake", undefined, { cache_read_tokens: 1000 }, { sdk: "anthropic", model: "claude-fixture", context: { character: "ada", call_type: "wake", thinking_enabled: false, thread: "main" } });
    expect(keepalive.nextPingAt("ada")).toBe(NOW + 90_000);
  });

  test("counts invalidating a request as a change, and forgives the keepalive's last miss", async () => {
    const { cache, keepalive, advance } = caching(0);
    const before = cache.changesTo("ada");
    cache.invalidate("ada", "model_change");
    expect(cache.changesTo("ada")).not.toBe(before);
    for (let miss = 0; miss < 2; miss += 1) {
      cache.set("ada", turnRequest(), { intervalMs: 1000, pings: 3 });
      advance(10_000);
      await keepalive.tick();
      cache.invalidate("ada", "model_change");
    }
    expect(keepalive.halted).toBeUndefined();
  });

  test("a rebuild that finds the conversation mid-turn caches nothing and disarms the keepalive", async () => {
    await withAda(async (config, env) => {
      const store = await MessageStore.load(asConversation(join(config.dirs.data, "ada", "threads", "main", "active.jsonl")));
      await store.append(message("m_1", "user", "hello"));
      const { cache, keepalive } = caching();
      cache.set("ada", turnRequest(), { intervalMs: 60_000, pings: 3 }, true, "main");
      expect(keepalive.warmThread("ada")).toBe("main");
      const decision = await cache.reprimeFromDisk("ada", config.dirs.data, config, { env, thread: "main", mcpRegistry: { toolDefsFiltered: () => [] } });
      expect(decision.kind).toBe("disarm");
      expect(keepalive.warmThread("ada")).toBeUndefined();
    });
  });
});
