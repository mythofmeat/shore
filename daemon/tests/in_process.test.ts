import { Database } from "bun:sqlite";
import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { compactionGenerate, InProcessAutonomyExecutor } from "../src/autonomy/in_process.ts";
import type { WakeResult } from "../src/autonomy/runner.ts";
import { newUsageBudget, type AppConfig } from "../src/config/app.ts";
import type { LoadedConfig } from "../src/config/loader.ts";
import { emptyCatalog } from "../src/config/models.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import type { Message } from "../src/engine/types.ts";
import { closeLedgers } from "../src/ledger/record.ts";
import type { GenerateResponse, SidecarProvider, SidecarRequest } from "../src/llm/types.ts";
import { stopBackgroundCompactions } from "../src/memory/compaction/background.ts";
import { createRuntime, type ShoreRuntime } from "../src/runtime.ts";
import { required } from "../src/util/required.ts";
import { restoreTestEnv, setTestEnv } from "./support/env.ts";
import { promptedAppConfig } from "./support/prompt_list.ts";
import { NO_MCP } from "./support/rebuild.ts";
import { sizedImage } from "./support/sized_image.ts";
import { eventsForResponse } from "./support/stream.ts";
import { testTmp } from "./support/tmp.ts";
import { conversationOf, writeConversation } from "../src/storage/conversations.ts";

const KEY_ENV = "SHORE_IN_PROCESS_TEST_KEY";

afterAll(restoreTestEnv);
afterEach(closeLedgers);

interface Script {
  seen: SidecarRequest[];
  beat: Record<string, unknown>;
  duringBeat?: () => void;
  harness?: boolean;
}

function respond(request: SidecarRequest, blocks: GenerateResponse["content_blocks"]): GenerateResponse {
  return {
    model: request.model,
    content: blocks.flatMap((block) => block.type === "text" ? [block.text] : []).join(""),
    content_blocks: blocks,
    finish_reason: blocks.some((block) => block.type === "tool_use") ? "tool_use" : "end_turn",
    usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0 },
    timing: { total_ms: 1, time_to_first_token_ms: 1 },
  };
}

function harnessRun(script: Script): Pick<SidecarProvider, "streamWithTools"> {
  return {
    streamWithTools: async function* (request, tools) {
      script.seen.push(structuredClone(request));
      const native = required(tools.native);
      const shell = await native.shell();
      try {
        const start = await native.begin({ id: "harness-1", name: "read", input: script.beat });
        if ("refused" in start) throw new Error(start.refused);
        await start.finish({ output: "Ada", isError: false });
      } finally {
        shell.close();
      }
      yield* eventsForResponse(respond(request, [{ type: "text", text: "Done." }]));
    },
  };
}

function scripted(script: Script): SidecarProvider {
  return {
    ...(script.harness === true ? harnessRun(script) : {}),
    generate: async (request) => respond(request, [{ type: "text", text: "a label" }]),
    stream: async function* (request) {
      script.seen.push(structuredClone(request));
      const resultsIn = request.messages.at(-1)?.content.some((block) => block.type === "tool_result") === true;
      if (resultsIn) {
        yield* eventsForResponse(respond(request, [{ type: "text", text: "Done." }]));
        return;
      }
      script.duringBeat?.();
      yield* eventsForResponse(respond(request, [{ type: "tool_use", id: `beat-${String(script.seen.length)}`, name: "read", input: script.beat }]));
    },
  };
}

interface World {
  runtime: ShoreRuntime;
  config: LoadedConfig;
  script: Script;
  executor: InProcessAutonomyExecutor;
  ledger: () => Record<string, unknown>[];
  notices: string[][];
  foreground: { held: number };
}

async function withWorld(check: (w: World) => Promise<void>, configure: (app: AppConfig) => void = () => {}, modelId = "claude-sonnet-4-5", harness = false): Promise<void> {
  setTestEnv(KEY_ENV, "fixture-key");
  const root = await mkdtemp(testTmp("shore-in-process-"));
  const app = promptedAppConfig();
  app.chat.model = "fixture";
  app.chat.max_retries = 0;
  app.compaction.keep_recent_turns = 0;
  app.tools.enabled = ["read"];
  configure(app);
  const models = emptyCatalog();
  models.chat.set("chat.fixture", {
    name: "fixture", qualifiedName: "chat.fixture", category: "chat", providerKey: "anthropic",
    sdk: "anthropic", modelId, apiKeyEnv: KEY_ENV, maxContextTokens: 200_000, maxOutputTokens: 4096, cacheTtl: "1h",
  });
  const config: LoadedConfig = {
    app, models, providers: ProviderRegistry.empty(), rawTable: undefined,
    dirs: { config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache"), runtime: join(root, "runtime") },
  };
  const workspace = join(config.dirs.config, "characters", "ada", "workspace");
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, "SOUL.md"), "Ada");
  await writeFile(join(workspace, "lamp.png"), await sizedImage(2000, 1500));
  const script: Script = { seen: [], beat: { file_path: "SOUL.md" }, harness };
  const providers = { anthropic: scripted(script) };
  const env = { [KEY_ENV]: "fixture-key" };
  const runtime = await createRuntime({ config, providers, env });
  const notices: string[][] = [];
  const foreground = { held: 0 };
  const executor = new InProcessAutonomyExecutor({
    registry: runtime.registry, cache: runtime.cache, providers, rebuild: { ...NO_MCP, env }, env,
    notifyCompactionComplete: (title, body) => { notices.push([title, body]); },
    beginForeground: () => {
      foreground.held += 1;
      return () => { foreground.held -= 1; };
    },
  });
  const ledger = (): Record<string, unknown>[] => {
    const db = new Database(join(config.dirs.data, "shore.db"), { readonly: true });
    try {
      return db.query("SELECT character, call_type, cache_ttl, thinking_enabled FROM calls ORDER BY id").all() as Record<string, unknown>[];
    } finally {
      db.close();
    }
  };
  try {
    await check({ runtime, config, script, executor, ledger, notices, foreground });
  } finally {
    await stopBackgroundCompactions(config.dirs.data);
    await runtime.autonomy.shutdown();
    await runtime.shutdown();
  }
}

async function wake(executor: InProcessAutonomyExecutor): Promise<WakeResult> {
  return await executor.runWake("ada", { thread: "main", fired: [{ name: "lamp", reason: "Trim the lamp.", at: Date.now() }], limitMs: 60_000, interrupted: () => false }, { news: () => [], newsHeard: () => {} });
}

test("a wake's calls are on the ledger as the character's wake, with the cache time its model asks for", async () => {
  await withWorld(async ({ executor, script, ledger }) => {
    expect((await wake(executor)).events.map((event) => [event.kind, event.detail.split(" →")[0]])).toEqual([["tool_use", "Tool: read"], ["message_skipped", "Wake completed — no message sent"]]);
    expect(script.seen.map((request) => request.context?.call_type)).toEqual(["wake", "wake_tool_loop"]);
    expect(ledger()).toEqual([
      { character: "ada", call_type: "wake", cache_ttl: "1h", thinking_enabled: 0 },
      { character: "ada", call_type: "wake_tool_loop", cache_ttl: "1h", thinking_enabled: 0 },
    ]);
  });
});

test("a wake holds background work off while it asks the model, and lets go when it ends", async () => {
  await withWorld(async ({ executor, script, foreground }) => {
    const during: number[] = [];
    script.duringBeat = () => { during.push(foreground.held); };
    await wake(executor);
    expect([during, foreground.held]).toEqual([[1], 0]);
  });
});

test("a wake on a harness that runs its own tools has them run as the character's", async () => {
  await withWorld(async ({ executor, script }) => {
    expect((await wake(executor)).events.map((event) => [event.kind, event.detail])).toEqual([["tool_use", "Tool: read → Ada"], ["message_skipped", "Wake completed — no message sent"]]);
    expect(script.seen.map((request) => request.context?.call_type)).toEqual(["wake"]);
  }, () => {}, "claude-sonnet-4-5", true);
});

test("a picture a wake reads whole is sent at the size its model takes", async () => {
  await withWorld(async ({ executor, script }) => {
    script.beat = { file_path: "lamp.png", original: true };
    await wake(executor);
    const images = script.seen[1]?.messages.at(-1)?.content.flatMap((block) => block.type === "tool_result" && Array.isArray(block.content) ? block.content : []).flatMap((part) => part.type === "image" && part.source.type === "base64" ? [part.source.data] : []) ?? [];
    expect(images).toHaveLength(1);
    const sent = await new Bun.Image(Buffer.from(images[0] ?? "", "base64")).metadata();
    expect([sent.width, sent.height]).toEqual([1270, 952]);
  });
});

function said(id: string, role: Message["role"], text: string, extra: Partial<Message> = {}): Message {
  return { msg_id: id, role, content: text, images: [], content_blocks: [{ type: "text", text }], timestamp: "2026-11-18T10:00:00.000Z", ...extra };
}

test("an idle compaction with nothing to compact says so, and after a deep-idle archive the conversation Shore holds is read again from disk and the user is told", async () => {
  await withWorld(async ({ runtime, config, executor, notices }) => {
    expect(await executor.runCompaction("ada", "idle")).toEqual({ events: [], failed: "Compaction skipped: empty_or_changed" });
    const talk = [said("a", "user", "is the lamp lit"), said("b", "assistant", "it is"), said("c", "user", "and the door"), said("d", "assistant", "shut"), said("e", "assistant", "a note from a wake", { origin: "autonomous" })];
    await mkdir(join(config.dirs.data, "ada", "threads", "main"), { recursive: true });
    writeConversation(conversationOf(config.dirs.data, "ada", "main"), talk.map((message) => `${JSON.stringify(message)}\n`).join(""));
    const engine = await runtime.registry.getOrCreate("ada");
    expect(engine.messages()).toHaveLength(5);
    expect(await executor.runDeepArchive("ada")).toEqual({ turnCount: 0, events: [], deepArchiveDone: true });
    expect(engine.messages().map((message) => message.msg_id)).toEqual(["e"]);
    expect(notices).toEqual([["Shore - ada", "Idle conversation compacted (4 messages)"]]);
  });
});

test("a wake's calls count as background, so a budget that pauses background calls stops a wake it is crossed during", async () => {
  await withWorld(async ({ config, executor, script }) => {
    script.duringBeat = () => {
      const db = new Database(join(config.dirs.data, "shore.db"));
      try {
        db.query(`INSERT INTO calls (ts, character, provider, api_key_name, model, call_type, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
          total_ms, ttft_ms, finish_reason, thinking_enabled, cost_source, total_cost)
          VALUES (?1, 'ada', 'anthropic', 'default', 'claude-sonnet-4-5', 'message', 10, 5, 0, 0, 100, 10, 'end_turn', 0, 'pricing_catalog', 5.0)`).run(new Date().toISOString());
      } finally {
        db.close();
      }
    };
    await wake(executor);
    expect(script.seen.map((request) => request.context?.call_type)).toEqual(["wake"]);
  }, (app) => {
    app.budgets = [{ ...newUsageBudget(), name: "background", period: "month", cost_usd: 1, warn_fractions: [1], limit_action: "pause_background" }];
  });
});

test("a segment label is on the ledger as the character's label call, thinking only when its options turn thinking on", async () => {
  await withWorld(async ({ runtime, config, ledger }) => {
    const label = compactionGenerate({ providers: runtime.providers, config, env: { [KEY_ENV]: "fixture-key" } });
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
  });
});

test("a wake the user has already interrupted asks the model nothing", async () => {
  await withWorld(async ({ executor, script }) => {
    const result = await executor.runWake("ada", { thread: "main", fired: [{ name: "lamp", reason: "Trim the lamp.", at: Date.now() }], limitMs: 60_000, interrupted: () => true }, { news: () => [], newsHeard: () => {} });
    expect(script.seen).toEqual([]);
    expect(result.interrupted).toBe(true);
  });
});
