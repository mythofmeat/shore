import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { TurnAutonomyBridge } from "../src/autonomy/registration.ts";
import type { AutonomyService } from "../src/autonomy/service.ts";
import { KeepaliveService } from "../src/cache/keepalive.ts";
import { LastRequestCache } from "../src/cache/last_request.ts";
import type { CommandDeps, CommandSession } from "../src/commands/dispatch.ts";
import { CommandError } from "../src/commands/errors.ts";
import { commandCatalogue, runRegisteredOperation, type CommandOperationContext } from "../src/commands/registry.ts";
import { defaultAppConfig } from "../src/config/app.ts";
import { loadConfig, type LoadedConfig } from "../src/config/loader.ts";
import { emptyCatalog } from "../src/config/models.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { Diagnostics } from "../src/diagnostics.ts";
import { ConversationEngine } from "../src/engine/conversation.ts";
import { historyIndexPath } from "../src/memory/history_index.ts";
import { dispatchCommand } from "../src/handler/commands.ts";
import { buildCommandPathDeps } from "../src/handler/deps.ts";
import type { SidecarRequest } from "../src/llm/types.ts";
import type { ServerMessage } from "../src/protocol/server.ts";
import { createRuntime, type ShoreRuntime } from "../src/runtime.ts";
import { DEFAULT_HANDSHAKE } from "../src/swp/handshake.ts";
import { SessionRouter } from "../src/swp/session.ts";
import { restoreTestEnv, setTestEnv } from "./support/env.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

const KEY_ENV = "SHORE_COMMAND_REGISTRY_KEY";
const T0 = Date.UTC(2026, 10, 30, 12);

afterAll(restoreTestEnv);

interface Bare { session: CommandSession; deps: CommandDeps; engine: ConversationEngine; frames: ServerMessage[] }

async function bare(): Promise<Bare> {
  const root = await mkdtemp(testTmp("shore-command-registry-"));
  const configPath = join(root, "config", "config.toml");
  await mkdir(join(root, "config"), { recursive: true });
  await writeFile(configPath, '[providers.local]\nsdk = "openai"\nbase_url = "http://127.0.0.1:9/v1"\nno_auth = true\ndiscover = true\n');
  const env = { XDG_CONFIG_HOME: root, XDG_DATA_HOME: join(root, "data-home"), XDG_CACHE_HOME: join(root, "cache-home"), XDG_RUNTIME_DIR: join(root, "run-home") };
  const config = loadConfig(configPath, { env, onWarn: () => {} });
  await mkdir(config.dirs.data, { recursive: true });
  const frames: ServerMessage[] = [];
  const session: CommandSession = {
    config, configPath, dataDir: config.dirs.data, characterName: "ada", activeModel: undefined, env,
    runtime: { adoptGlobalConfig: () => {}, notifyPromptSnapshotRefreshed: () => {} },
    emit: (frame) => { frames.push(frame); },
  };
  const autonomy = { status: () => undefined } as unknown as AutonomyService;
  const deps: CommandDeps = { autonomy, diagnostics: new Diagnostics(), callStore: undefined, ledgerPath: undefined };
  return { session, deps, engine: await ConversationEngine.load("ada", config.dirs.data), frames };
}

async function refusal(run: () => unknown): Promise<unknown> {
  const error = await rejectionOf(Promise.resolve().then(run));
  return error instanceof CommandError ? [error.code, error.message] : error;
}

describe("the operations offered", () => {
  test("mark the fields that take long text and the ones that hold secrets, and the requests that only read", () => {
    const operations = new Map<string, { fields: unknown; policies?: unknown }>(commandCatalogue().map((operation) => [operation.name, operation]));
    const field = (name: string, key: string): Record<string, unknown> => (operations.get(name)?.fields as Record<string, Record<string, unknown>> | undefined)?.[key] ?? {};
    expect([
      field("segments", "value")["multiline"], field("config", "value")["multiline"], field("edit", "content")["multiline"], field("inject_system", "text")["multiline"],
      field("create_project", "instructions")["multiline"], field("edit_project", "instructions")["multiline"], field("compact", "focus")["multiline"],
    ]).toEqual([true, true, true, true, true, true, true]);
    expect([field("add_credential", "secret")["secret"], field("update_credential", "secret")["secret"], field("finish_sign_in", "code")["secret"]]).toEqual([true, true, true]);
    expect([operations.get("run_tool")?.policies, operations.get("add_credential")?.policies]).toEqual([
      [{ condition: { kind: "equals", field: "describe", value: true }, effects: ["read"], confirmation: "none" }],
      [{ condition: { kind: "equals", field: "no_check", value: true }, effects: ["config_write"], confirmation: "none" }],
    ]);
  });

  test("are available when what they need is there: a character for a character's operation, and each prerequisite", async () => {
    const b = await bare();
    const available = (context: CommandOperationContext) => Object.fromEntries(commandCatalogue(context)
      .filter((operation) => ["list_models", "status", "run_tool", "keepalive_ping_now"].includes(operation.name))
      .map((operation) => [operation.name, operation.available]));
    expect(available({ session: b.session, deps: b.deps })).toEqual({ list_models: true, status: false, run_tool: false, keepalive_ping_now: false });
    expect(available({ session: b.session, deps: b.deps, engine: b.engine })).toEqual({ list_models: true, status: true, run_tool: false, keepalive_ping_now: false });
    const tools = { ...b.deps, runTool: { tools: () => ({}), mcpTools: () => [] } };
    expect(available({ session: b.session, deps: tools, engine: b.engine })).toMatchObject({ run_tool: true });
    expect(commandCatalogue().every((operation) => !("available" in operation))).toBe(true);
  });

  test("include the conversation requests, which need a character to be available", async () => {
    const b = await bare();
    const requests = async (engine?: ConversationEngine) => {
      const found = await runRegisteredOperation("discover_operations", { session: b.session, deps: b.deps, ...(engine === undefined ? {} : { engine }) }, {});
      return found.requests.filter((request) => request.scope === "character").map((request) => request.available);
    };
    const without = await requests();
    expect(without.length).toBeGreaterThan(0);
    expect(without.every((each) => !each)).toBe(true);
    expect((await requests(b.engine)).every((each) => each)).toBe(true);
  });
});

describe("running an operation", () => {
  test("is refused when what it needs is missing: a character, a ledger, a thread registry, or a part this build lacks", async () => {
    const b = await bare();
    expect(await refusal(() => runRegisteredOperation("list_threads", { session: b.session, deps: b.deps }, {}))).toEqual(["invalid_request", "This operation requires a character"]);
    expect(await refusal(() => runRegisteredOperation("usage", { session: b.session, deps: b.deps }, {})))
      .toEqual(["internal_error", "Usage reports require a configured usage ledger"]);
    expect(await refusal(() => runRegisteredOperation("all_threads", { session: b.session, deps: b.deps }, {})))
      .toEqual(["internal_error", "Thread commands require a character registry"]);
    expect(await refusal(() => runRegisteredOperation("export_character", { session: b.session, deps: b.deps }, { character: "ada" })))
      .toEqual(["internal_error", "export_character is not available in this build"]);
  });

  test("a tool run passes on the tool's frames and the request's cancellation, and describes the tool when asked to", async () => {
    const b = await bare();
    const deps = { ...b.deps, runTool: { tools: () => ({}), mcpTools: () => [] } };
    const ran = await runRegisteredOperation("run_tool", { session: b.session, deps, engine: b.engine }, { tool: "bash", input: { command: "echo lit" } });
    expect(["tool" in ran && ran.tool, "ok" in ran && ran.ok, b.frames.map((frame) => frame.type)]).toEqual(["bash", true, ["tool_call", "tool_result"]]);
    const described = await runRegisteredOperation("run_tool", { session: b.session, deps, engine: b.engine }, { tool: "bash", describe: true });
    expect(["ok" in described, "description" in described]).toEqual([false, true]);
    const cancelled = new AbortController();
    cancelled.abort();
    expect(await rejectionOf(runRegisteredOperation("run_tool", { session: { ...b.session, signal: cancelled.signal }, deps, engine: b.engine }, { tool: "bash", input: { command: "echo lit" } }))).toBeDefined();
  });

  test("models are listed and refreshed with the fetch the daemon was given", async () => {
    const b = await bare();
    const fetchImpl = (async () => Response.json({ data: [{ id: "m-1" }, { id: "m-2" }] })) as unknown as typeof fetch;
    const context = { session: b.session, deps: { ...b.deps, fetchImpl } };
    expect(await runRegisteredOperation("refresh_provider_models", context, { provider: "local" })).toMatchObject({ provider: "local", model_count: 2 });
    expect((await runRegisteredOperation("list_provider_models", context, { provider: "local" })).discovered.map((model) => model.model_id)).toEqual(["m-1", "m-2"]);
  });

  test("a keepalive ping and a session's activation go to the keepalive the daemon runs, on the daemon's clock", async () => {
    const b = await bare();
    const keepalive = new KeepaliveService(() => Promise.reject(new Error("no ping expected")), () => T0);
    const lastRequest = new LastRequestCache(keepalive);
    lastRequest.set("ada", {
      sdk: "anthropic", model: "claude-fixture", api_key: "fixture", messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
      context: { character: "ada", call_type: "message", thinking_enabled: false, thread: "main" },
    } as SidecarRequest, { intervalMs: 3_000_000, pings: 3 }, true, "main");
    const deps: CommandDeps = {
      ...b.deps, now: () => T0, keepalive: { keepalive, lastRequest, rebuild: { mcpRegistry: { toolDefsFiltered: () => [] } } },
      activate: { register: () => Promise.resolve(false) },
    };
    const activated = await runRegisteredOperation("session_activate", { session: b.session, deps, engine: b.engine }, {});
    expect(activated).toMatchObject({ character: "ada", registered: false, keepalive: { status: "resumed", seconds_until_ping: 3000 } });
    expect(await refusal(() => runRegisteredOperation("keepalive_ping_now", { session: b.session, deps, engine: b.engine }, {})))
      .toEqual(["internal_error", "keepalive ping failed: Error: no ping expected"]);
  });
});

type Run = (name: string, args: Record<string, unknown>, thread?: string | null) => Promise<ServerMessage>;

interface Daemon { runtime: ShoreRuntime; run: Run; events: ServerMessage[]; context: (thread?: string) => Promise<CommandOperationContext> }

async function withAda(check: (daemon: Daemon) => Promise<void>): Promise<void> {
  setTestEnv(KEY_ENV, "fixture-key");
  const root = await mkdtemp(testTmp("shore-command-registry-daemon-"));
  const app = defaultAppConfig();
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
  const workspace = join(config.dirs.config, "characters", "ada", "workspace");
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, "SOUL.md"), "Ada");
  const env = { [KEY_ENV]: "fixture-key" };
  const runtime = await createRuntime({ config, providers: {}, env });
  const events: ServerMessage[] = [];
  try {
    const paths = buildCommandPathDeps({
      runtime, autonomy: new TurnAutonomyBridge(runtime.autonomy), diagnostics: new Diagnostics(),
      router: new SessionRouter(), handshake: DEFAULT_HANDSHAKE, providers: runtime.providers, env, emitEvent: (event) => { events.push(event); },
    });
    const run: Run = async (name, args, thread = "main") => await dispatchCommand(paths, { name, args }, {
      session: { sessionId: 1, clientId: 1, clientType: "test", clientName: "test", capabilities: [], selectedCharacter: "ada", selectedThread: thread },
      rid: name,
      kind: "command",
    });
    const context = async (thread?: string): Promise<CommandOperationContext> => ({
      engine: await ConversationEngine.load("ada", config.dirs.data),
      deps: paths.commands,
      session: { config, configPath: paths.configPath, dataDir: config.dirs.data, characterName: "ada", activeModel: undefined, runtime: paths.runtime, ...(thread === undefined ? {} : { thread }) },
    });
    await check({ runtime, run, events, context });
  } finally {
    await runtime.autonomy.shutdown();
    await runtime.shutdown();
  }
}

const output = (message: ServerMessage): unknown => (message.type === "command_output" ? message.data : message);

describe("operations on a character's threads", () => {
  test("a thread's model can be cleared by naming no model, and a model that is named is the catalog's name for it", async () => {
    await withAda(async ({ runtime, run }) => {
      await runtime.registry.createThread("ada", "side");
      const model = () => runtime.registry.listThreads("ada").find((thread) => thread.id === "side")?.chat_model;
      expect((await run("thread_model", { name: "side", model: "fixture" })).type).toBe("command_output");
      expect(model()).toBe("chat.fixture");
      expect((await run("thread_model", { name: "side", model: "" })).type).toBe("command_output");
      expect(model()).toBeUndefined();
    });
  });

  test("a change to a thread tells clients the thread it changed, and a listing tells them nothing", async () => {
    await withAda(async ({ runtime, run, events, context }) => {
      await runtime.registry.createThread("ada", "side");
      await run("thread_label", { name: "side", label: "Side" });
      await run("thread_pin", { name: "side", pinned: true }, "main");
      await run("thread_project", { name: "side" }, "main");
      await run("thread_hide", { name: "side", hidden: true }, "main");
      expect(events.filter((event) => event.type === "threads_changed")).toEqual([
        { type: "threads_changed", character: "ada", thread: "side" },
        { type: "threads_changed", character: "ada", thread: "side" },
        { type: "threads_changed", character: "ada", thread: "side" },
        { type: "threads_changed", character: "ada", thread: "side" },
      ]);
      events.length = 0;
      const { deps, ...rest } = await context();
      await runRegisteredOperation("mark_thread_later", { ...rest, deps: { ...deps, reads: { markRead: () => { throw new Error("not asked for"); }, markLater: (character, thread) => ({ character, thread, unread: 0, waiting: true }) } } }, { name: "side" });
      expect(events, "a quiet thread marked as waiting stops being quiet, so it is listed again").toEqual([{ type: "threads_changed", character: "ada", thread: "side" }]);
      events.length = 0;
      await runRegisteredOperation("list_threads", await context(), {});
      expect(events).toEqual([]);
    });
  });

  test("forking or archiving a thread has the character's history indexed again, and a fork says what it made", async () => {
    await withAda(async ({ runtime, run }) => {
      await runtime.registry.createThread("ada", "side");
      const index = historyIndexPath(runtime.config.dirs.cache, "ada");
      await runtime.historyIndex.runOnce();
      expect(existsSync(index)).toBe(true);
      await rm(index);
      expect(output(await run("fork_thread", { name: "copy", from: "side" }))).toMatchObject({ fork: { source: "side", thread: "copy" } });
      await runtime.historyIndex.runOnce();
      expect(existsSync(index), "after the fork").toBe(true);
      await rm(index);
      expect((await run("archive_thread", { name: "copy" })).type).toBe("command_output");
      await runtime.historyIndex.runOnce();
      expect(existsSync(index), "after the archive").toBe(true);
    });
  });

  test("the workspace's files are listed", async () => {
    await withAda(async ({ run }) => {
      expect(output(await run("workspace_files", {}))).toEqual({ files: ["SOUL.md"] });
    });
  });
});

describe("operations on the daemon's characters", () => {
  test("an archive operation goes to the daemon's character archives, which know which characters there are", async () => {
    await withAda(async ({ run }) => {
      expect(await run("delete_character", { character: "nobody", confirm: "nobody" }, null)).toMatchObject({ type: "error", code: "not_found", message: "Character not found: nobody" });
    });
  });
});
