import { Database } from "bun:sqlite";
import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { compactionGenerate, InProcessAutonomyExecutor } from "../src/autonomy/in_process.ts";
import type { LoadedConfig } from "../src/config/loader.ts";
import { emptyCatalog } from "../src/config/models.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import type { Message } from "../src/engine/types.ts";
import { closeLedgers } from "../src/ledger/record.ts";
import type { GenerateResponse, SidecarProvider, SidecarRequest } from "../src/llm/types.ts";
import { stopBackgroundCompactions } from "../src/memory/compaction/background.ts";
import { createRuntime, type ShoreRuntime } from "../src/runtime.ts";
import { restoreTestEnv, setTestEnv } from "./support/env.ts";
import { promptedAppConfig } from "./support/prompt_list.ts";
import { NO_MCP } from "./support/rebuild.ts";
import { eventsForResponse } from "./support/stream.ts";
import { testTmp } from "./support/tmp.ts";
import { conversationOf, writeConversation } from "../src/storage/conversations.ts";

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
  executor: InProcessAutonomyExecutor;
  ledger: () => Record<string, unknown>[];
  notices: string[][];
  foreground: string[];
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
  const providers: Record<string, SidecarProvider> = { anthropic: { generate: async (request) => respond(request), stream: async function* (request) { yield* eventsForResponse(respond(request)); } } };
  const env = { [KEY_ENV]: "fixture-key" };
  const runtime = await createRuntime({ config, providers, env });
  const notices: string[][] = [];
  const foreground: string[] = [];
  const executor = new InProcessAutonomyExecutor({
    registry: runtime.registry, cache: runtime.cache, rebuild: { ...NO_MCP, env },
    notifyCompactionComplete: (title, body) => { notices.push([title, body]); },
    beginForeground: () => {
      foreground.push("held");
      return () => { foreground.push("let go"); };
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
    await check({ runtime, config, executor, ledger, notices, foreground });
  } finally {
    await stopBackgroundCompactions(config.dirs.data);
    await runtime.autonomy.shutdown();
    await runtime.shutdown();
  }
}

function said(id: string, role: Message["role"], text: string, extra: Partial<Message> = {}): Message {
  return { msg_id: id, role, content: text, images: [], content_blocks: [{ type: "text", text }], timestamp: "2026-11-18T10:00:00.000Z", ...extra };
}

test("an idle compaction with nothing to compact says so, and after a deep-idle archive the conversation Shore holds is read again from disk and the user is told, each holding background work off while it runs", async () => {
  await withWorld(async ({ runtime, config, executor, notices, foreground }) => {
    expect(await executor.runCompaction("ada", "idle")).toEqual({ failed: "Compaction skipped: empty_or_changed" });
    const talk = [said("a", "user", "is the lamp lit"), said("b", "assistant", "it is"), said("c", "user", "and the door"), said("d", "assistant", "shut"), said("e", "assistant", "a note from a wake", { origin: "autonomous" })];
    await mkdir(join(config.dirs.data, "ada", "threads", "main"), { recursive: true });
    writeConversation(conversationOf(config.dirs.data, "ada", "main"), talk.map((message) => `${JSON.stringify(message)}\n`).join(""));
    const engine = await runtime.registry.getOrCreate("ada");
    expect(engine.messages()).toHaveLength(5);
    expect(await executor.runDeepArchive("ada")).toEqual({ turnCount: 0, deepArchiveDone: true });
    expect(engine.messages().map((message) => message.msg_id)).toEqual(["e"]);
    expect(notices).toEqual([["Shore - ada", "Idle conversation compacted (4 messages)"]]);
    expect(foreground).toEqual(["held", "let go", "held", "let go"]);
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
