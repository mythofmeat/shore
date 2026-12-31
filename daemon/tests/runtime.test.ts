import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { ZERO_USAGE } from "../src/call_store.ts";
import { characterCacheDir, characterThreadsIndex, characterWorkspaceDir, pluginsDir } from "../src/config/dirs.ts";
import { readReminders, writeReminders } from "../src/engine/reminders.ts";
import { readProjects } from "../src/engine/projects.ts";
import { markThreadRead } from "../src/engine/threads.ts";
import { writeDocument } from "../src/storage/documents.ts";
import { historyIndexPath } from "../src/memory/history_index.ts";
import { loadConfig, type LoadedConfig } from "../src/config/loader.ts";
import { HistoryStore } from "../src/engine/history_store.ts";
import { sha256Hex } from "../src/engine/picture_files.ts";
import type { ImageRef, Message } from "../src/engine/types.ts";
import type { PlanLimitsConfig } from "../src/config/app.ts";
import { agyAccount, agyLogins, configureAgyAccount, refreshAgyAccount } from "../src/llm/agy_account.ts";
import { CACHE_VERSION, cachePath, writeCache } from "../src/llm/discovery.ts";
import { claudeLoginSettings, claudePlanBlockFor, configureClaudePlanLimits, refreshClaudePlanLimits } from "../src/ledger/plan_limits.ts";
import { ledgerFor, prepareCallAccounting } from "../src/ledger/record.ts";
import { isSubscriptionCall, Ledger } from "../src/ledger/store.ts";
import type { SignInFlow } from "../src/llm/claude_sign_in.ts";
import { credentialStanding } from "../src/llm/credential_standing.ts";
import { nanoGptSubscriptionPath, writeNanoGptSubscription } from "../src/llm/nanogpt_subscription.ts";
import { secretStoreFor, storedSecret } from "../src/llm/secret_store.ts";
import { newWireScope, withWireScope } from "../src/llm/wire_capture.ts";
import { beginSignIn, pendingSignIn } from "../src/llm/sign_in.ts";
import type { GenerateResponse, SidecarProvider, SidecarRequest } from "../src/llm/types.ts";
import type { McpClient, McpServerSpec } from "../src/mcp/client.ts";
import { shoreLog } from "../src/log.ts";
import { realSink, type Notice } from "../src/notifications.ts";
import { createRuntime, mcpConfigView, startRuntimeClocks, type RuntimeOptions, type ShoreRuntime } from "../src/runtime.ts";
import { conversationOf, writeConversation } from "../src/storage/conversations.ts";
import { OutdatedDatabaseError } from "../src/storage/database.ts";
import { characterTexts, Texts } from "../src/texts/texts.ts";
import * as characterWorkspaceModule from "../src/tools/character_workspace.ts";
import * as agyConnectionModule from "../src/llm/providers/agy_connection.ts";
import type { AgyLogins } from "../src/llm/providers/agy_connection.ts";
import type { AgyAccount } from "../src/llm/providers/agy_usage.ts";
import { attachmentCacheDir } from "../src/storage/image_cache.ts";
import { providerCacheDir } from "../src/storage/provider_cache.ts";
import { noisePng } from "./support/test_images.ts";
import { outcomeOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";
import { until } from "./support/until.ts";
import { PROMPT_LIST_TOML } from "./support/prompt_list.ts";

const running: ShoreRuntime[] = [];

afterEach(async () => {
  for (const runtime of running.splice(0)) await stop(runtime);
});

async function stop(runtime: ShoreRuntime): Promise<void> {
  await runtime.autonomy.shutdown();
  await runtime.shutdown();
}

async function install(toml = "", characters: readonly string[] = ["ada"], root?: string): Promise<LoadedConfig> {
  const at = root ?? await mkdtemp(testTmp("shore-runtime-"));
  const configDir = join(at, "config");
  await mkdir(configDir, { recursive: true });
  for (const name of characters) {
    const workspace = join(configDir, "characters", name, "workspace");
    await mkdir(workspace, { recursive: true });
    await writeFile(join(workspace, "SOUL.md"), `# ${name}\n`);
  }
  await writeFile(join(configDir, "config.toml"), toml);
  return loadConfig(join(configDir, "config.toml"), {
    env: { SHORE_CONFIG_DIR: configDir, XDG_DATA_HOME: join(at, "data"), XDG_CACHE_HOME: join(at, "cache"), XDG_RUNTIME_DIR: join(at, "run") },
    onWarn: () => {},
  });
}

async function start(config: LoadedConfig, options: Partial<RuntimeOptions> = {}): Promise<ShoreRuntime> {
  const runtime = await createRuntime({ config, providers: {}, env: {}, ...options });
  running.push(runtime);
  return runtime;
}

async function stopped(runtime: ShoreRuntime): Promise<void> {
  running.splice(running.indexOf(runtime), 1);
  await stop(runtime);
}

async function put(path: string, bytes: Uint8Array): Promise<string> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, bytes);
  return path;
}

async function png(seed: number, size = 4): Promise<Buffer<ArrayBuffer>> {
  return Buffer.from(await noisePng(size, size, seed));
}

function shown(images: ImageRef[]): Message {
  return {
    msg_id: crypto.randomUUID(), role: "user", content: "look", images,
    content_blocks: [{ type: "text", text: "look" }], timestamp: "2026-10-01T10:00:00+10:00",
  };
}

function archive(data: string, messages: Message[]): void {
  mkdirSync(data, { recursive: true });
  const store = HistoryStore.open(join(data, "shore.db"));
  try {
    store.putSegment("ada", 0, { file: "0001.jsonl", compacted_at: "2026-10-01T11:00:00+10:00" }, messages);
  } finally {
    store.close();
  }
}

function archivedImages(data: string): ImageRef[] {
  const store = HistoryStore.open(join(data, "shore.db"));
  try {
    return store.readSegment("ada", 0).flatMap((message) => message.images);
  } finally {
    store.close();
  }
}

function query(data: string, sql: string): unknown[] {
  const db = new Database(join(data, "shore.db"), { readonly: true });
  try {
    return db.query(sql).all();
  } finally {
    db.close();
  }
}

function reply(request: SidecarRequest): GenerateResponse {
  return {
    content: "", content_blocks: [], finish_reason: "end_turn", model: request.model,
    usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 100, cache_creation_tokens: 0 },
    timing: { total_ms: 1, time_to_first_token_ms: 1 },
  };
}

function recording(sent: SidecarRequest[]): SidecarProvider {
  return {
    generate: (request) => {
      sent.push(request);
      return Promise.resolve(reply(request));
    },
    stream: () => {
      throw new Error("a keepalive ping doesn't stream");
    },
  };
}

function cachedPrefix(character: string, sdk: SidecarRequest["sdk"], intervalMs = 55 * 60_000) {
  return {
    sdk, model: "claude-x", api_key: "", max_tokens: 1, reasoning_replay: "all" as const,
    messages: [{ role: "user" as const, content: [{ type: "text" as const, text: "hello" }] }, { role: "assistant" as const, content: [{ type: "text" as const, text: "hi" }] }],
    keepalive_interval_ms: intervalMs, keepalive_pings: 3,
    context: { character, call_type: "message", thinking_enabled: false },
  };
}

describe("a runtime coming up", () => {
  test("moves each character's old threads to projects and reminders once, saying so, and leaves a character with nothing old alone", async () => {
    const config = await install("", ["ada", "bo"]);
    const made = "2026-10-01T00:00:00.000Z";
    writeDocument(characterThreadsIndex(config.dirs.data, "ada"), JSON.stringify({ version: 1, home: "main", threads: [{ id: "main", created_at: made }, { id: "story", created_at: made, purpose: "Write it." }] }));
    const said = spyOn(shoreLog, "info").mockImplementation(() => {});
    const failed = spyOn(shoreLog, "error").mockImplementation(() => {});
    try {
      await start(config);
      expect(said.mock.calls.map(([line]) => String(line)).filter((line) => line.includes("to projects"))).toEqual(["shore: moved ada to projects and reminders: 1 projects, 0 reminders, 0 threads archived"]);
      expect(failed.mock.calls.map(([line]) => String(line)).filter((line) => line.includes("to projects"))).toEqual([]);
    } finally {
      said.mockRestore();
      failed.mockRestore();
    }
    expect(readProjects(config.dirs.data, "ada").projects.map((project) => [project.id, project.instructions])).toEqual([["story", "Write it."]]);
  });

  test("moves a character's alarms to reminders once, keeping their numbers, and says so", async () => {
    const config = await install("", ["ada", "bo"]);
    const alarm = { id: 7, at: "2026-12-21T05:21:00.000Z", note: "Write to Ren.", created_at: "2026-12-13T09:42:43.637Z", created_by: "character" as const };
    writeDocument(join(config.dirs.data, "ada", "alarms.json"), JSON.stringify({ version: 1, next_id: 9, alarms: [alarm] }));
    const said = spyOn(shoreLog, "info").mockImplementation(() => {});
    try {
      await start(config);
      expect(said.mock.calls.map(([line]) => String(line)).filter((line) => line.includes("alarms"))).toEqual(["shore: moved ada's 1 alarms to reminders.json; alarms.json is kept under retired/"]);
    } finally {
      said.mockRestore();
    }
    expect(readReminders(config.dirs.data, "ada")).toEqual({ version: 1, next_id: 9, reminders: [alarm] });
  });

  test("a reminder that goes off before the runtime takes messages fails, saying why, and is kept to be tried again", async () => {
    const config = await install("[wakes]\nenabled = true\n");
    const runtime = await start(config);
    writeReminders(config.dirs.data, "ada", { version: 1, next_id: 2, reminders: [{ id: 1, at: "2026-01-01T00:00:00.000Z", note: "Water the beans", created_at: "2025-12-31T00:00:00.000Z", created_by: "character" }] });
    const failed = spyOn(shoreLog, "error").mockImplementation(() => {});
    try {
      await runtime.reminders.ring("ada", Date.parse("2026-01-01T00:01:00.000Z"));
      const [kept] = readReminders(config.dirs.data, "ada").reminders;
      expect(kept?.waking?.failed?.text).toBe("Shore can't start a wake before it takes messages");
      expect(failed.mock.calls.map(([line]) => String(line))).toEqual([`shore: reminder 1 for ada failed: Shore can't start a wake before it takes messages; retrying at ${kept?.at ?? ""}`]);
    } finally {
      failed.mockRestore();
    }
  });

  test("makes the folders for its plugins and its runtime files", async () => {
    const config = await install();
    await start(config);
    expect([existsSync(pluginsDir(config.dirs.data)), existsSync(config.dirs.runtime)]).toEqual([true, true]);
  });

  test("rewrites a database an older version left, once, so that deleted rows give their space back", async () => {
    const config = await install();
    await mkdir(config.dirs.data, { recursive: true });
    const older = new Database(join(config.dirs.data, "shore.db"));
    older.run("CREATE TABLE older (x)");
    older.close();
    await start(config);
    expect(query(config.dirs.data, "PRAGMA auto_vacuum")).toEqual([{ auto_vacuum: 2 }]);
  });

  test("holds the image cache to image_cache_bytes, letting the least recently used pictures go first", async () => {
    const config = await install("[daemon]\nimage_cache_bytes = 1000\n");
    const dir = attachmentCacheDir(config.dirs.cache, "ada");
    const older = await put(join(dir, "20261101_090000_older.png"), Buffer.alloc(800, 1));
    const newer = await put(join(dir, "20261101_100000_newer.png"), Buffer.alloc(800, 2));
    const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000);
    await utimes(older, hoursAgo(3), hoursAgo(3));
    await utimes(newer, hoursAgo(2), hoursAgo(2));
    await start(config);
    expect([existsSync(older), existsSync(newer)]).toEqual([false, true]);
  });

  test("won't come up on the attachments of a release before 4.77 that were never moved, and leaves them where they are", async () => {
    const config = await install();
    const legacy = await put(join(config.dirs.data, "media", "ada", "attachments", "20260915_120000_cat.png"), await png(1));
    archive(config.dirs.data, [shown([{ path: legacy }])]);
    expect(await outcomeOf(start(config))).toThrow(new OutdatedDatabaseError(join(config.dirs.data, "shore.db"), [`pictures in ${join(config.dirs.data, "media", "ada", "attachments")}`]).message);
    expect(existsSync(legacy)).toBe(true);
    expect(archivedImages(config.dirs.data).map((image) => image.path)).toEqual([legacy]);
  });

  test("keeps the pictures it archives from the image cache and the workspace opening after both folders move", async () => {
    const root = await mkdtemp(testTmp("shore-runtime-"));
    const before = await install("", ["ada"], join(root, "old"));
    const cat = await png(3);
    const drawing = await png(4);
    const attachment = await put(join(attachmentCacheDir(before.dirs.cache, "ada"), "20261001_100000_cat.png"), cat);
    const art = await put(join(characterWorkspaceDir(before.dirs.config, "ada", before.dirs.workspace), "art", "drawing.png"), drawing);
    const first = await start(before);
    archive(before.dirs.data, [shown([{ path: attachment, sha256: sha256Hex(cat) }]), shown([{ path: art, sha256: sha256Hex(drawing) }])]);
    await stopped(first);

    await rename(join(root, "old"), join(root, "new"));
    const after = await install("", ["ada"], join(root, "new"));
    await start(after);

    const images = archivedImages(after.dirs.data);
    expect(images.map((image) => image.path)).toEqual([
      join(attachmentCacheDir(after.dirs.cache, "ada"), "20261001_100000_cat.png"),
      join(characterWorkspaceDir(after.dirs.config, "ada", after.dirs.workspace), "art", "drawing.png"),
    ]);
    expect(images.map((image) => readFileSync(image.path))).toEqual([cat, drawing]);
  });

  test("keeps the API traffic it captures in its cache folder, not in its database", async () => {
    const config = await install();
    const runtime = await start(config);
    runtime.callStore?.recordCall({ call_id: "kept", ts: new Date(), usage: ZERO_USAGE, request_body: "asked" });
    const kept = join(config.dirs.cache, "captures.db");
    expect(statSync(kept).mode & 0o777).toBe(0o600);
    const captures = new Database(kept, { readonly: true });
    try {
      expect(captures.query("SELECT call_id FROM capture_calls").values().flat()).toEqual(["kept"]);
    } finally {
      captures.close();
    }
    expect(query(config.dirs.data, "SELECT name FROM sqlite_master WHERE name GLOB 'capture_*'")).toEqual([]);
  });

  test("marks the calls its last run left pending as unresolved", async () => {
    const config = await install();
    await mkdir(config.dirs.data, { recursive: true });
    const path = join(config.dirs.data, "shore.db");
    Ledger.create(path, undefined, false).close();
    const db = new Database(path);
    db.query(
      "INSERT INTO call_attempts (id, started_at, status, character, provider, model, call_type) VALUES ('left', '2026-11-19T00:00:00Z', 'pending', 'ada', 'anthropic', 'claude-x', 'message')",
    ).run();
    db.close();
    await start(config);
    expect(query(config.dirs.data, "SELECT id, status FROM call_attempts")).toEqual([{ id: "left", status: "unresolved" }]);
  });

  test("removes the workspace index an older version kept in its cache", async () => {
    const config = await install();
    const dir = characterCacheDir(config.dirs.cache, "ada");
    const files = await Promise.all(["", "-wal", "-shm"].map(async (suffix) => await put(join(dir, `workspace_index.db${suffix}`), new Uint8Array())));
    await start(config);
    expect(files.filter((file) => existsSync(file))).toEqual([]);
  });

  test("takes the Claude logins' settings from its config", async () => {
    const config = await install('[providers.claude_agent]\n\n[[providers.claude_agent.keys]]\nname = "work"\ndir = "w"\n');
    await start(config);
    expect(claudeLoginSettings()).toEqual({ provider: "claude_agent", logins: [{ name: "work", dir: "w" }] });
  });

  test("reads the provider keys saved in its data folder", async () => {
    const config = await install();
    secretStoreFor(config.dirs.data).set("openai", "main", "sk-saved");
    await start(config);
    expect(storedSecret("openai", "main")).toBe("sk-saved");
  });

  test("remembers from its cache how its credentials last stood", async () => {
    const config = await install();
    await put(join(providerCacheDir(config.dirs.cache, "openai"), "credentials.json"), Buffer.from(JSON.stringify({
      credentials: { main: { standing: "invalid", detail: "401", checked_at: "2026-11-19T00:00:00Z" } },
    })));
    await start(config);
    expect(credentialStanding("openai", "main")?.standing).toBe("invalid");
  });

  test("indexes each character's history", async () => {
    const config = await install();
    await start(config);
    expect(existsSync(historyIndexPath(config.dirs.cache, "ada"))).toBe(true);
  });

  test("stops indexing the history of a character that's gone once it reloads", async () => {
    const config = await install("", ["ada", "bea"]);
    const runtime = await start(config);
    await rm(join(config.dirs.config, "characters", "bea"), { recursive: true });
    await runtime.registry.reloadRuntimeState(config);
    await runtime.refreshHistoryIndexes();
    expect(runtime.historyIndex.registeredCharacters()).toEqual(["ada"]);
  });

  test("gives what it reads from history each character's own texts while it runs, and Shore's once it stops", async () => {
    const config = await install("", ["ada", "bea"]);
    await mkdir(join(config.dirs.config, "characters", "ada"), { recursive: true });
    await writeFile(join(config.dirs.config, "characters", "ada", "config.toml"), '[texts]\npicture_gone = "gone.md"\n');
    await writeFile(join(config.dirs.config, "characters", "ada", "gone.md"), "(ada's picture {{name}} is gone)\n");
    const runtime = await start(config);
    expect(characterTexts("ada").render("picture_gone", { name: "x.png" })).toBe("(ada's picture x.png is gone)");
    expect(characterTexts("bea").render("picture_gone", { name: "x.png" })).toBe("[image omitted: x.png, no longer cached]");
    await stopped(runtime);
    expect(characterTexts("ada").render("picture_gone", { name: "x.png" })).toBe("[image omitted: x.png, no longer cached]");
  });

  test("stops the agy it started when it stops, so the daemon is not kept running by it", async () => {
    const runtime = await start(await install("", ["ada"]));
    const close = spyOn(agyConnectionModule, "closeAgy");
    try {
      await stopped(runtime);
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      close.mockRestore();
    }
  });

  test("closes the helpers its characters' tools ran through when it stops", async () => {
    const runtime = await start(await install("", ["ada"]));
    const close = spyOn(characterWorkspaceModule, "closeWorkspaceHelpers");
    try {
      await stopped(runtime);
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      close.mockRestore();
    }
  });
});

describe("a runtime's MCP servers", () => {
  test("changing their tools rebuilds the requests it had cached with them", async () => {
    const runtime = await start(await install('[chat]\nmodel = "anthropic:claude-x"\n[providers.anthropic]\napi_key_env = "SHORE_RUNTIME_KEY"\n[tools]\nenabled = ["notes__*"]\n' + PROMPT_LIST_TOML), { env: { SHORE_RUNTIME_KEY: "sk-from-env" } });
    const stale = cachedPrefix("ada", "anthropic");
    runtime.cache.set("ada", stale);
    spyOn(runtime.mcp, "toolDefsFiltered").mockReturnValue([{ name: "notes__search", description: "Search the notes", input_schema: {} }]);
    await runtime.refreshMcpCaches();
    expect(runtime.cache.get("ada")?.tools?.map((tool) => tool.name)).toEqual(["notes__search"]);
  });

  test("a server that can't be reached at start is still held, and is tried again", async () => {
    const config = await install('[mcp.notes]\ncommand = "notes"\n');
    const tried: string[] = [];
    const quiet = [spyOn(shoreLog, "error").mockImplementation(() => {}), spyOn(shoreLog, "warn").mockImplementation(() => {})];
    try {
      const runtime = await start(config, { connectMcp: (spec) => { tried.push(spec.name); return Promise.reject(new Error("refused")); }, mcpRegistryOptions: { recoveryWait: () => new Promise((resolve) => { setTimeout(resolve, 5); }), random: () => 0 } });
      expect(runtime.mcp.serverStatus(config.app.mcp).map((status) => [status.name, status.state])[0]).toEqual(["notes", "unavailable"]);
      await until(() => tried.length > 1, "the server being tried again");
      await stopped(runtime);
    } finally {
      for (const spy of quiet) spy.mockRestore();
    }
  });

  test("a server's bearer token is read from the runtime's own environment", async () => {
    const config = await install('[mcp.keyed]\nurl = "http://keyed.test"\nbearer_token_env = "SHORE_RUNTIME_MCP_TOKEN"\n');
    const headers: Record<string, string>[] = [];
    const connectMcp = (spec: McpServerSpec): Promise<McpClient> => {
      if (spec.transport.kind === "http") headers.push(spec.transport.headers);
      return Promise.resolve({ server: spec.name, listTools: () => Promise.resolve([]), call: () => Promise.resolve(null), shutdown: () => Promise.resolve() } as unknown as McpClient);
    };
    await start(config, { connectMcp, env: { SHORE_RUNTIME_MCP_TOKEN: "tk-runtime" } });
    expect(headers).toEqual([{ Authorization: "Bearer tk-runtime" }]);
  });

  test("a server's command starts in the folder its config names, which is under the plugins folder unless it is a whole path", async () => {
    const config = await install('[mcp.garden]\ncommand = "beds"\nworking_dir = "garden"\n[mcp.shed]\ncommand = "tools"\nworking_dir = "/srv/garden"\n');
    const folders: Record<string, string | undefined> = {};
    const connectMcp = (spec: McpServerSpec): Promise<McpClient> => {
      if (spec.transport.kind === "stdio") folders[spec.name] = spec.transport.cwd;
      return Promise.resolve({ server: spec.name, listTools: () => Promise.resolve([]), call: () => Promise.resolve(null), shutdown: () => Promise.resolve() } as unknown as McpClient);
    };
    await start(config, { connectMcp });
    expect(folders).toEqual({ garden: join(config.dirs.data, "plugins", "garden"), shed: "/srv/garden" });
  });

  test("a server in a character's own config is connected, once for every character that defines it alike, and only those characters get its tools", async () => {
    const shared = '[mcp.notes]\ncommand = "notes"\n';
    const config = await install('[mcp.web]\nurl = "http://web.test"\n', ["ada", "bea", "cy", "dee"]);
    await writeFile(join(config.dirs.config, "characters", "ada", "config.toml"), shared);
    await writeFile(join(config.dirs.config, "characters", "bea", "config.toml"), shared);
    await writeFile(join(config.dirs.config, "characters", "cy", "config.toml"), '[mcp.notes]\ncommand = "notes"\nargs = ["--cy"]\n');
    const connected: string[] = [];
    const connectMcp = (spec: McpServerSpec): Promise<McpClient> => {
      connected.push(spec.transport.kind === "stdio" ? [spec.name, ...spec.transport.args].join(" ") : spec.name);
      return Promise.resolve({
        server: spec.name,
        listTools: () => Promise.resolve([{ server: spec.name, name: "find", description: "find", input_schema: { type: "object" }, repeatable: false }]),
        call: () => Promise.resolve(spec.transport.kind === "stdio" ? spec.transport.args.join(" ") || "shared" : "web"),
        shutdown: () => Promise.resolve(),
      } as unknown as McpClient);
    };
    const runtime = await start(config, { connectMcp });
    expect(connected.sort()).toEqual(["notes", "notes --cy", "web"]);
    const seen = (character: string) => runtime.mcp.toolDefsFiltered(["mcp__*"], runtime.registry.effectiveConfig(character).app.mcp).map((tool) => tool.name);
    expect(["ada", "bea", "cy", "dee"].map(seen)).toEqual([
      ["mcp__notes__find", "mcp__web__find"], ["mcp__notes__find", "mcp__web__find"], ["mcp__notes__find", "mcp__web__find"], ["mcp__web__find"],
    ]);
    const answer = async (character: string) => await runtime.mcp.call("mcp__notes__find", {}, new Texts(), runtime.registry.effectiveConfig(character).app.mcp);
    expect([await answer("ada"), await answer("cy")]).toEqual(["shared", "--cy"]);
    expect(await outcomeOf(answer("dee"))).toThrow("mcp__notes__find");
  });
});

describe("a runtime's notifications", () => {
  test("follow each character's own config, and the main config for a character without one", async () => {
    const config = await install('[notifications]\nvia = "notify_send"\n', ["ada", "bea"]);
    await writeFile(join(config.dirs.config, "characters", "ada", "config.toml"), '[notifications]\nvia = "off"\n');
    const runtime = await start(config);
    const sent = spyOn(realSink, "notifySend").mockImplementation(async () => {});
    try {
      for (const character of ["ada", "bea"]) runtime.notifier.notify(character, "message_complete", character, "hello");
      expect(sent.mock.calls).toEqual([["bea", "hello", undefined]]);
    } finally {
      sent.mockRestore();
    }
  });

  test("are named by the thread's label, are of what its read mark leaves unread, and are dropped by a runtime that has shut down", async () => {
    const notices: Notice[] = [];
    const config = await install();
    const runtime = await start(config, { browsers: { inFront: async () => false, show: async (notice) => { notices.push(notice); } } });
    const said = (minute: number) => `${JSON.stringify({ msg_id: `m${String(minute)}`, role: "assistant", content: "hello", images: [], content_blocks: [{ type: "text", text: "hello" }], timestamp: `2026-12-26T10:0${String(minute)}:00.000Z` })}\n`;
    const { data } = config.dirs;
    for (const [thread, label] of [["garden", "The garden"], ["roof", undefined]] as const) {
      await runtime.registry.createThread("ada", thread, label === undefined ? {} : { label });
      writeConversation(conversationOf(data, "ada", thread), said(1) + said(3));
      markThreadRead(data, "ada", thread, Date.parse("2026-12-26T10:02:00.000Z"));
      runtime.notifier.notifyUnread(["message_complete"], { character: "ada", thread, body: "hello" });
    }
    runtime.notifier.notifyUnread(["message_complete"], { character: "ada", thread: "gone", body: "hello" });
    markThreadRead(data, "ada", "roof", Date.parse("2026-12-26T10:03:00.000Z"));
    await runtime.notifier.settle();
    expect(notices).toEqual([{ title: "The garden · ada", body: "hello", about: { character: "ada", thread: "garden" }, unread: true }]);

    const closing = spyOn(runtime.notifier, "close");
    await stopped(runtime);
    expect(closing).toHaveBeenCalledTimes(1);
  });
});

describe("a runtime's keepalive", () => {
  test("pings through the provider for the request's sdk with the key from the runtime's environment, and fails a ping for an sdk with no provider", async () => {
    const config = await install('[providers.anthropic]\napi_key_env = "SHORE_RUNTIME_KEY"\n', ["ada", "bea"]);
    const sent: SidecarRequest[] = [];
    const runtime = await start(config, { providers: { anthropic: recording(sent) }, env: { SHORE_RUNTIME_KEY: "sk-from-env" } });
    runtime.keepalive.arm(cachedPrefix("ada", "anthropic"), true);
    runtime.keepalive.arm(cachedPrefix("bea", "openai"), true);
    const pinged = await runtime.keepalive.pingNow("ada");
    const unsupported = await runtime.keepalive.pingNow("bea");
    expect(pinged.status).toBe("sent");
    expect(sent.map((request) => [request.model, request.api_key])).toEqual([["claude-x", "sk-from-env"]]);
    expect(unsupported.status).toBe("failed");
    expect(unsupported.detail).toContain("unsupported sdk: openai");
  });

  test("sends no ping for a cache that was kept warm until Shore was paused, though it is resumed before one is due, until the character replies again", async () => {
    const sent: SidecarRequest[] = [];
    const runtime = await start(await install(), { providers: { anthropic: recording(sent) }, env: { ANTHROPIC_API_KEY: "sk-from-env" } });
    const pingedAnHourAfterReplying = async (meanwhile: () => void): Promise<number> => {
      runtime.keepalive.arm(cachedPrefix("ada", "anthropic"), true);
      meanwhile();
      const clock = spyOn(Date, "now").mockReturnValue(Date.now() + 3_600_000);
      try {
        await runtime.keepalive.tick();
      } finally {
        clock.mockRestore();
      }
      return sent.splice(0).length;
    };
    const quiet = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      expect(await pingedAnHourAfterReplying(() => { runtime.halt.set(true); runtime.halt.set(false); })).toBe(0);
      expect(await pingedAnHourAfterReplying(() => {})).toBe(1);
    } finally {
      quiet.mockRestore();
    }
  });
});

describe("a runtime's keepalive when the use of caches is logged", () => {
  test("says in each ping where that is, also when the request it keeps warm didn't", async () => {
    for (const logged of [false, true]) {
      const config = await install(`[daemon]\ncache_forensics = ${String(logged)}\n`);
      const sent: SidecarRequest[] = [];
      const runtime = await start(config, { providers: { anthropic: recording(sent) }, env: { ANTHROPIC_API_KEY: "sk-from-env" } });
      runtime.keepalive.arm(cachedPrefix("ada", "anthropic"), true);
      expect((await runtime.keepalive.pingNow("ada")).status).toBe("sent");
      expect(sent.map(({ context }) => [context?.call_type, context?.forensics_dir])).toEqual([["keepalive", logged ? config.dirs.cache : undefined]]);
    }
  });
});

describe("a runtime's keepalive for a character with its own provider key", () => {
  test("pings with the key the character's own config names, and the main config's for the others", async () => {
    const config = await install('[providers.anthropic]\napi_key_env = "SHORE_MAIN_KEY"\n', ["ada", "bea"]);
    await writeFile(join(config.dirs.config, "characters", "ada", "config.toml"), '[providers.anthropic]\napi_key_env = "SHORE_ADA_KEY"\n');
    const sent: SidecarRequest[] = [];
    const runtime = await start(config, { providers: { anthropic: recording(sent) }, env: { SHORE_MAIN_KEY: "sk-main", SHORE_ADA_KEY: "sk-ada" } });
    runtime.keepalive.arm(cachedPrefix("ada", "anthropic"), true);
    runtime.keepalive.arm(cachedPrefix("bea", "anthropic"), true);
    await runtime.keepalive.pingNow("ada");
    await runtime.keepalive.pingNow("bea");
    expect(sent.map((request) => request.api_key)).toEqual(["sk-ada", "sk-main"]);
  });
});

describe("a runtime shutting down", () => {
  test("drops the cached request it was waiting to rebuild, and indexes no more history", async () => {
    const config = await install();
    const runtime = await createRuntime({ config, providers: {}, env: {} });
    runtime.cacheRefresh.refresh("ada", "compaction", "main");
    expect(runtime.cacheRefresh.targetThread("ada")).toBe("main");
    await stop(runtime);
    expect(runtime.cacheRefresh.targetThread("ada")).toBeUndefined();
    const index = historyIndexPath(config.dirs.cache, "ada");
    await rm(index);
    runtime.historyIndex.noteMutation("ada");
    await runtime.historyIndex.runOnce();
    expect(existsSync(index)).toBe(false);
  });

  test("shuts its MCP servers down", async () => {
    const config = await install('[mcp.notes]\nurl = "http://mcp.test"\n');
    const shutDown: string[] = [];
    const connectMcp = (spec: McpServerSpec): Promise<McpClient> => Promise.resolve({
      server: spec.name,
      listTools: () => Promise.resolve([]),
      call: () => Promise.resolve(null),
      shutdown: () => {
        shutDown.push(spec.name);
        return Promise.resolve();
      },
    } as unknown as McpClient);
    await stopped(await start(config, { connectMcp }));
    expect(shutDown).toEqual(["notes"]);
  });

  test("lets the runtime that comes after it record its own HTTP exchanges", async () => {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("pong") });
    try {
      await stopped(await start(await install()));
      const runtime = await start(await install());
      const scope = newWireScope("after", { character: "ada", call_type: "message" });
      expect(await withWireScope(scope, async () => await (await fetch(`http://127.0.0.1:${String(server.port)}/ping`)).text())).toBe("pong");
      await until(() => (runtime.callStore?.httpCallsFor("after").length ?? 0) > 0, "the exchange being recorded", 2_000);
      expect(runtime.callStore?.httpCallsFor("after").map((call) => call.url)).toEqual([`http://127.0.0.1:${String(server.port)}/ping`]);
    } finally {
      await server.stop(true);
    }
  });

  test("ends the sign-ins still waiting for their codes", async () => {
    const runtime = await start(await install());
    const ended: string[] = [];
    const flow = { close: () => { ended.push("flow"); } } as unknown as SignInFlow;
    await beginSignIn("claude_agent", "work", () => Promise.resolve({ flow, detail: "work" }), (detail) => { ended.push(detail); });
    await stopped(runtime);
    expect([ended, pendingSignIn("claude_agent", "work")]).toEqual([["flow", "work"], undefined]);
  });

  test("no longer keeps the NanoGPT subscription in its cache", async () => {
    const config = await install();
    await stopped(await start(config));
    let fetched = 0;
    const fetchImpl = (() => {
      fetched += 1;
      return Promise.resolve(new Response("{}"));
    }) as unknown as typeof fetch;
    await prepareCallAccounting({ ...cachedPrefix("ada", "openai"), provider_key: "nanogpt" }, fetchImpl);
    expect([fetched, existsSync(nanoGptSubscriptionPath(config.dirs.cache))]).toEqual([0, false]);
  });
});

describe("a runtime's MCP server settings", () => {
  test("carry each server's headers, and a bearer token only when the variable it names is set", async () => {
    const config = await install('[mcp.open]\nurl = "http://open.test"\nheaders = { X-Team = "shore" }\n[mcp.keyed]\nurl = "http://keyed.test"\nheaders = { X-Team = "shore" }\nbearer_token_env = "SHORE_MCP_TOKEN"\n');
    const said = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      const withToken = mcpConfigView(config, { SHORE_MCP_TOKEN: "tk-1" });
      expect([withToken["open"]?.headers, withToken["keyed"]?.headers]).toEqual([{ "X-Team": "shore" }, { "X-Team": "shore", Authorization: "Bearer tk-1" }]);
      expect(said).not.toHaveBeenCalled();
      expect(mcpConfigView(config, {})["keyed"]?.headers).toEqual({ "X-Team": "shore" });
      expect(said.mock.calls.map((call) => String(call[0]))).toEqual(["shore: mcp.keyed.bearer_token_env names $SHORE_MCP_TOKEN, which is not set; connecting without credentials"]);
    } finally {
      said.mockRestore();
    }
  });

  test("whose tools can't be listed drop the requests cached with them", async () => {
    const runtime = await start(await install('[chat]\nmodel = "anthropic:claude-x"\n[providers.anthropic]\napi_key_env = "SHORE_RUNTIME_KEY"\n[tools]\nenabled = ["notes__*"]\n' + PROMPT_LIST_TOML), { env: { SHORE_RUNTIME_KEY: "sk-from-env" } });
    runtime.cache.set("ada", cachedPrefix("ada", "anthropic"));
    const said = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      spyOn(runtime.mcp, "toolDefsFiltered").mockImplementation(() => { throw new Error("the notes server is down"); });
      await runtime.refreshMcpCaches();
    } finally {
      said.mockRestore();
    }
    expect(runtime.cache.get("ada")).toBeUndefined();
  });
});

describe("a runtime's clocks", () => {
  test("clear away the calls over thirty days old and price the ones recorded without a cost as soon as they start", async () => {
    const config = await install();
    const runtime = await start(config);
    for (const [call_id, daysOld] of [["old", 31], ["recent", 29]] as const) {
      runtime.callStore?.recordCall({ call_id, ts: new Date(Date.now() - daysOld * 24 * 3_600_000), usage: ZERO_USAGE, request_body: "asked" });
    }
    ledgerFor(join(config.dirs.data, "shore.db"))?.record({
      provider: "deepseek", model: "deepseek-chat", call_type: "message", character: "ada", finish_reason: "end_turn", thinking_enabled: false,
      usage: { input_tokens: 1000, output_tokens: 500, cache_read_tokens: 0, cache_creation_tokens: 0 }, timing: { total_ms: 1, time_to_first_token_ms: 1 },
    });
    const kept = () => runtime.callStore?.queryCalls({ limit: 10 }).map((call) => call.call_id);
    const cost = () => query(config.dirs.data, "SELECT total_cost, cost_source FROM calls");
    expect([kept()?.length, cost()]).toEqual([2, [{ total_cost: null, cost_source: "pricing_catalog" }]]);
    const catalog = spyOn(globalThis, "fetch").mockImplementation((() => Promise.resolve(Response.json({ data: [{ id: "deepseek/deepseek-chat", pricing: { prompt: "0.001", completion: "0.002" } }] }))) as unknown as typeof fetch);
    const clocks = startRuntimeClocks(runtime);
    try {
      await until(() => kept()?.length === 1 && !JSON.stringify(cost()).includes("null"), "the old call going and the unpriced one being priced");
      expect([kept(), cost()]).toEqual([["recent"], [{ total_cost: 2, cost_source: "pricing_catalog" }]]);
    } finally {
      await clocks.stop();
      catalog.mockRestore();
    }
  });

  test("price ledger rows every six hours unless told otherwise, without holding the process open", async () => {
    const runtime = await start(await install());
    const set = spyOn(globalThis, "setInterval");
    try {
      const clocks = startRuntimeClocks(runtime);
      const sweeps = set.mock.results.filter((_, at) => set.mock.calls[at]?.[1] === 6 * 3_600_000).map((result) => (result.value as ReturnType<typeof setInterval>).hasRef());
      await clocks.stop();
      expect(sweeps).toEqual([false]);
    } finally {
      set.mockRestore();
    }
  });

  test("have a newer agy looked for as the daemon starts, and again each day it runs", async () => {
    const runtime = await start(await install());
    const agy = agyConnectionModule.sharedAgyConnection();
    const update = spyOn(agy, "update").mockResolvedValue();
    const tidy = spyOn(agy, "tidy").mockResolvedValue();
    const set = spyOn(globalThis, "setInterval");
    try {
      const clocks = startRuntimeClocks(runtime);
      const daily = set.mock.calls.filter(([, ms]) => ms === 24 * 3_600_000).map(([run]) => run as () => void);
      await until(() => update.mock.calls.length === 1, "the look for a newer agy as the daemon starts", 3_000);
      await Bun.sleep(0);
      for (const run of daily) run();
      await until(() => update.mock.calls.length === 2, "the look for a newer agy a day later", 3_000);
      await clocks.stop();
    } finally {
      set.mockRestore();
      tidy.mockRestore();
      update.mockRestore();
    }
  });
});

describe("a runtime's Claude plan", () => {
  test("is read through the Claude provider's plan check, and not at all without one", async () => {
    const BLOCKING: PlanLimitsConfig = {
      five_hour: { warn_fractions: [], limit_fraction: 0.9, limit_action: "block" },
      seven_day: { warn_fractions: [], limit_fraction: 1, limit_action: "block" },
    };
    const call: SidecarRequest = { ...cachedPrefix("ada", "claude_agent"), context: { character: "ada", call_type: "message", thinking_enabled: false, usage: { timezone: "utc", plan_limits: BLOCKING } } };
    const planned: SidecarProvider = {
      ...recording([]),
      planLimits: () => Promise.resolve({ status: "ok", poll: { subscription_type: "pro", five_hour: { percent_used: 0.95, resets_at: null }, seven_day: null } }),
    };
    try {
      await stopped(await start(await install(), { providers: { claude_agent: planned } }));
      await refreshClaudePlanLimits(0);
      const withCheck = claudePlanBlockFor(call)?.budget_name;
      await stopped(await start(await install()));
      await refreshClaudePlanLimits(0);
      expect([withCheck, claudePlanBlockFor(call)?.budget_name]).toEqual(["Claude 5-hour limit", undefined]);
    } finally {
      configureClaudePlanLimits();
    }
  });
});

describe("a runtime's agy account", () => {
  test("is read, and its logins are kept, by the agy provider, and not at all without one", async () => {
    const account: AgyAccount = { signedIn: true, detail: "", limits: [{ group: "Gemini Models", label: "Weekly Limit Remaining", percentLeft: 77, resetsAt: undefined }] };
    const asked: unknown[] = [];
    const logins = { logins: [{ id: "login-1", name: "ada@example.com", inUse: true, next: false, signedIn: true }] } as unknown as AgyLogins;
    const signedIn: SidecarProvider = {
      ...recording([]),
      agyAccount(this: SidecarProvider, login) {
        asked.push([this === signedIn, login]);
        return Promise.resolve(account);
      },
      agyLogins: logins,
    };
    try {
      await stopped(await start(await install(), { providers: { agy: signedIn } }));
      await refreshAgyAccount(0, 5);
      expect([asked, agyAccount(), agyLogins()]).toStrictEqual([[[true, "login-1"]], { account, checkedAt: 5 }, logins]);
      await stopped(await start(await install(), { providers: { claude_agent: signedIn } }));
      await refreshAgyAccount(0, 6);
      expect([asked.length, agyAccount(), agyLogins()]).toStrictEqual([1, undefined, undefined]);
    } finally {
      configureAgyAccount();
    }
  });
});

describe("a runtime's subscriptions", () => {
  test("bill the providers its config marks as a subscription, not a default one it marks otherwise, and the NanoGPT models its cached subscription covers", async () => {
    const config = await install("[providers.anthropic]\nsubscription = true\n\n[providers.claude_agent]\nsubscription = false\n");
    const fetchedAt = new Date().toISOString();
    const model = (id: string, included: boolean) => ({ provider_key: "nanogpt", model_id: id, sdk: "openai", subscription_included: included, discovered_at: fetchedAt });
    await writeCache(cachePath(config.dirs.cache, "nanogpt"), { version: CACHE_VERSION, provider_key: "nanogpt", fetched_at: fetchedAt, models: [model("covered", true), model("extra", false)] });
    await writeNanoGptSubscription(nanoGptSubscriptionPath(config.dirs.cache), {
      version: 1, fetched_at: fetchedAt, active: true, state: "active",
      weeklyInputTokens: { used: 0, remaining: 60_000_000, limit: 60_000_000, resetAt: "2026-11-09T00:00:00+00:00" },
    });
    await start(config);
    expect([isSubscriptionCall("anthropic", "claude-x"), isSubscriptionCall("claude_agent", "claude-x"), isSubscriptionCall("opencode", "x"), isSubscriptionCall("nanogpt", "covered"), isSubscriptionCall("nanogpt", "extra")])
      .toEqual([true, false, true, true, false]);
  });

  test("keep NanoGPT's subscription in the cache while it runs", async () => {
    await start(await install());
    let fetched = 0;
    const fetchImpl = (() => {
      fetched += 1;
      return Promise.resolve(new Response("{}"));
    }) as unknown as typeof fetch;
    const said = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      await prepareCallAccounting({ ...cachedPrefix("ada", "openai"), provider_key: "nanogpt" }, fetchImpl);
    } finally {
      said.mockRestore();
    }
    expect(fetched).toBe(1);
  });
});
