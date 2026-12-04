import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { KeepaliveService } from "../src/cache/keepalive.ts";
import { LastRequestCache } from "../src/cache/last_request.ts";
import { CommandError } from "../src/commands/errors.ts";
import { classify, keepalivePingNowCommand, type KeepalivePingContext } from "../src/commands/keepalive.ts";
import type { LoadedConfig } from "../src/config/loader.ts";
import { emptyCatalog } from "../src/config/models.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import type { Message } from "../src/engine/types.ts";
import type { GenerateResponse, SidecarRequest } from "../src/llm/types.ts";
import { promptedAppConfig } from "./support/prompt_list.ts";
import { rejectionOf } from "./support/outcome.ts";
import { restoreTestEnv, setTestEnv } from "./support/env.ts";
import { testTmp } from "./support/tmp.ts";
import { conversationOf, writeConversation } from "../src/storage/conversations.ts";

const KEY_ENV = "SHORE_KEEPALIVE_COMMAND_KEY";

afterAll(restoreTestEnv);

function said(msg_id: string, role: Message["role"], text: string): Message {
  return { msg_id, role, content: text, images: [], content_blocks: [{ type: "text", text }], timestamp: "2026-11-30T10:00:00.000Z" };
}

function answer(read: number, write: number): GenerateResponse {
  return {
    content: "", content_blocks: [], finish_reason: "end_turn", model: "claude-fixture",
    usage: { input_tokens: 7, output_tokens: 1, cache_read_tokens: read, cache_creation_tokens: write },
    timing: { total_ms: 120, time_to_first_token_ms: 120 },
  };
}

interface World { ctx: KeepalivePingContext; cache: LastRequestCache; sent: SidecarRequest[] }

async function world(reply: () => GenerateResponse, history: Message[] = [], chat = true): Promise<World> {
  setTestEnv(KEY_ENV, "fixture-key");
  const root = await mkdtemp(testTmp("shore-keepalive-command-"));
  const app = promptedAppConfig();
  const models = emptyCatalog();
  if (chat) app.chat.model = "fixture";
  if (chat) models.chat.set("chat.fixture", {
    name: "fixture", qualifiedName: "chat.fixture", category: "chat", providerKey: "anthropic",
    sdk: "anthropic", modelId: "claude-fixture", apiKeyEnv: KEY_ENV, maxContextTokens: 200_000, maxOutputTokens: 4096,
  });
  const config: LoadedConfig = {
    app, models, providers: ProviderRegistry.empty(), rawTable: undefined,
    dirs: { config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache"), runtime: join(root, "runtime") },
  };
  const workspace = join(config.dirs.config, "characters", "ada", "workspace");
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, "SOUL.md"), "Ada");
  if (history.length > 0) {
    await mkdir(join(config.dirs.data, "ada", "threads", "main"), { recursive: true });
    writeConversation(conversationOf(config.dirs.data, "ada", "main"), history.map((message) => `${JSON.stringify(message)}\n`).join(""));
  }
  const sent: SidecarRequest[] = [];
  const keepalive = new KeepaliveService((request) => {
    sent.push(request);
    return Promise.resolve(reply());
  });
  const cache = new LastRequestCache(keepalive);
  const rebuild = { env: { [KEY_ENV]: "fixture-key" }, mcpRegistry: { toolDefsFiltered: () => [] } };
  return { ctx: { keepalive, lastRequest: cache, config, dataDir: config.dirs.data, rebuild }, cache, sent };
}

function cached(w: World): void {
  w.cache.set("ada", {
    sdk: "anthropic", model: "claude-fixture", api_key: "fixture",
    messages: [{ role: "user", content: [{ type: "text", text: "the real turn" }] }],
    context: { character: "ada", call_type: "message", thinking_enabled: false, thread: "main" },
  } as SidecarRequest);
}

describe("a keepalive ping sent now", () => {
  test("on the cached request reports what it read and wrote, and that a read is what it is for", async () => {
    const w = await world(() => answer(900, 0));
    cached(w);
    expect(await keepalivePingNowCommand("ada", w.ctx)).toEqual({
      status: "warm", character: "ada", source: "cached_last_request", input_tokens: 7, cache_read_tokens: 900, cache_creation_tokens: 0,
      note: "Read the cached prefix, which is what the keepalive exists to do.",
    });
  });

  test("that reads nothing is cold, and says whether it paid to write the prefix again", async () => {
    const rewrote = await world(() => answer(0, 1));
    cached(rewrote);
    expect(await keepalivePingNowCommand("ada", rewrote.ctx)).toMatchObject({
      status: "cold", cache_read_tokens: 0, cache_creation_tokens: 1,
      note: "Read 0 and paid a write: this ping recreated the prefix at full price rather than refreshing it. The autonomous keepalive treats this as proof the prefix is gone and disarms.",
    });
    const missed = await world(() => answer(0, 0));
    cached(missed);
    expect(await keepalivePingNowCommand("ada", missed.ctx)).toMatchObject({
      status: "cold", cache_creation_tokens: 0,
      note: "Read 0 cached tokens, and this provider itemises no write — the prefix is not in the cache, so the ping paid full input price for nothing. The autonomous keepalive disarms on this.",
    });
  });

  test("with nothing cached rebuilds the request from the conversation on disk, or skips when it can't be rebuilt", async () => {
    const rebuilt = await world(() => answer(900, 0), [said("a", "user", "is the lamp lit"), said("b", "assistant", "it is")]);
    expect(await keepalivePingNowCommand("ada", rebuilt.ctx)).toMatchObject({ status: "warm", source: "rebuilt_from_disk", cache_read_tokens: 900 });
    expect(rebuilt.sent).toHaveLength(1);
    const modelless = await world(() => answer(900, 0), [said("a", "user", "is the lamp lit")], false);
    expect(await keepalivePingNowCommand("ada", modelless.ctx)).toEqual({ status: "skipped", character: "ada", reason: "no cached or rebuildable request" });
    expect(modelless.sent).toEqual([]);
  });

  test("that the provider refuses fails saying why", async () => {
    const w = await world(() => { throw new Error("overloaded"); });
    cached(w);
    const refused = await rejectionOf(keepalivePingNowCommand("ada", w.ctx));
    expect([refused instanceof CommandError && refused.code, (refused as Error).message]).toEqual(["internal_error", "keepalive ping failed: Error: overloaded"]);
  });
});

describe("a ping's outcome", () => {
  test("counts no tokens when the provider reports none, and keeps the reason a ping was skipped or failed", () => {
    expect(classify(false, { status: "sent", cold: true })).toEqual({ kind: "sent", fromCachedRequest: false, cold: true, usage: { inputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 } });
    expect(classify(true, { status: "skipped", cold: false, reason: "budget", detail: "over the daily budget" })).toEqual({ kind: "skipped", detail: "over the daily budget" });
    expect(classify(true, { status: "failed", cold: false, detail: "overloaded" })).toEqual({ kind: "failed", detail: "overloaded" });
    expect(classify(true, { status: "skipped", cold: false })).toEqual({ kind: "skipped", detail: "" });
  });
});
