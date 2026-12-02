import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { TurnAutonomyBridge } from "../src/autonomy/registration.ts";
import { effectiveChatModel } from "../src/commands/models.ts";
import { defaultAppConfig } from "../src/config/app.ts";
import { adoptHomeThreadModel } from "../src/config/home_model.ts";
import type { LoadedConfig } from "../src/config/loader.ts";
import { emptyCatalog } from "../src/config/models.ts";
import { loadForCharacter, saveCharacterPreferences } from "../src/config/preferences.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { Diagnostics } from "../src/diagnostics.ts";
import { threadChatModel } from "../src/engine/threads.ts";
import { dispatchCommand } from "../src/handler/commands.ts";
import { buildCommandPathDeps } from "../src/handler/deps.ts";
import type { ServerMessage } from "../src/protocol/ServerMessage.ts";
import { createRuntime, type ShoreRuntime } from "../src/runtime.ts";
import { DEFAULT_HANDSHAKE } from "../src/swp/handshake.ts";
import { SessionRouter } from "../src/swp/session.ts";
import { restoreTestEnv, setTestEnv, unsetTestEnv } from "./support/env.ts";
import { testTmp } from "./support/tmp.ts";

const KEY_ENV = "SHORE_MODEL_SELECTION_KEY";

afterAll(restoreTestEnv);

type Run = (name: string, args: Record<string, unknown>, thread: string | null) => Promise<ServerMessage>;

async function withAda(check: (runtime: ShoreRuntime, run: Run) => Promise<void>): Promise<void> {
  setTestEnv(KEY_ENV, "fixture-key");
  const root = await mkdtemp(testTmp("shore-model-selection-"));
  const app = defaultAppConfig();
  app.chat.model = "fixture";
  const models = emptyCatalog();
  for (const name of ["fixture", "pinned", "measured"]) {
    models.chat.set(`chat.${name}`, {
      name, qualifiedName: `chat.${name}`, category: "chat", providerKey: "anthropic",
      sdk: "anthropic", modelId: `claude-${name}`, apiKeyEnv: KEY_ENV,
      maxContextTokens: 200_000, maxOutputTokens: 4096,
      ...(name === "measured" ? { support: { effort: { supported: true, levels: ["low", "high"] } } } : {}),
    });
  }
  const config: LoadedConfig = {
    app, models, providers: ProviderRegistry.empty(), rawTable: undefined,
    dirs: { config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache"), runtime: join(root, "runtime") },
  };
  const workspace = join(config.dirs.config, "characters", "ada", "workspace");
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, "SOUL.md"), "Ada");
  const env = { [KEY_ENV]: "fixture-key" };
  const runtime = await createRuntime({ config, providers: {}, env });
  try {
    const commands = buildCommandPathDeps({
      runtime, autonomy: new TurnAutonomyBridge(runtime.autonomy), diagnostics: new Diagnostics(),
      router: new SessionRouter(), handshake: DEFAULT_HANDSHAKE, providers: runtime.providers, env,
    });
    await check(runtime, async (name, args, thread) => await dispatchCommand(commands, { name, args }, {
      session: { sessionId: 1, clientId: 1, clientType: "test", clientName: "test", capabilities: [], selectedCharacter: "ada", selectedThread: thread },
      rid: name,
      kind: "command",
    }));
  } finally {
    await runtime.autonomy.shutdown();
    await runtime.shutdown();
  }
}

function pins(runtime: ShoreRuntime): Record<string, string | undefined> {
  return Object.fromEntries(runtime.registry.listThreads("ada").map((thread) => [thread.id, thread.chat_model]));
}

test("choosing a model without naming a thread sets the character's model, even from a side thread, and a named thread keeps its own", async () => {
  await withAda(async (runtime, run) => {
    await runtime.registry.createThread("ada", "side");

    expect((await run("switch_model", { name: "pinned" }, "side")).type).toBe("command_output");
    expect(pins(runtime)).toEqual({ main: undefined, side: undefined });
    expect(effectiveChatModel(runtime.config, "ada")?.modelId).toBe("claude-pinned");

    expect((await run("thread_model", { name: "side", model: "fixture" }, "main")).type).toBe("command_output");
    expect(pins(runtime)).toEqual({ main: undefined, side: "chat.fixture" });
    expect((await run("thread_model", { name: "side", model: "no-such-model" }, "main")).type).toBe("error");
    expect(pins(runtime)).toEqual({ main: undefined, side: "chat.fixture" });

    expect((await run("reset_model", {}, "side")).type).toBe("command_output");
    expect(pins(runtime)).toEqual({ main: undefined, side: "chat.fixture" });
    expect(effectiveChatModel(runtime.config, "ada")?.modelId).toBe("claude-fixture");
  });
});

test("a home thread pinned while the character's saved model no longer resolves hands that model to the character, once", async () => {
  await withAda(async (runtime) => {
    const data = runtime.config.dirs.data;
    await runtime.registry.setThreadModel("ada", "main", "chat.pinned");
    const [, prefs] = loadForCharacter(data, "ada");
    prefs.selected = { provider: "claude-agent", modelId: "claude-gone" };
    saveCharacterPreferences(data, "ada", prefs);
    const unpin = async (thread: string): Promise<unknown> => await runtime.registry.setThreadModel("ada", thread, undefined);

    expect(await adoptHomeThreadModel(runtime.config, "ada", unpin)).toBe(true);
    expect(loadForCharacter(data, "ada")[1].selected).toEqual({ provider: "anthropic", modelId: "claude-pinned" });
    expect(await threadChatModel(data, "ada", "main")).toBeUndefined();
    expect(effectiveChatModel(runtime.config, "ada")?.modelId).toBe("claude-pinned");

    await runtime.registry.setThreadModel("ada", "main", "chat.fixture");
    expect(await adoptHomeThreadModel(runtime.config, "ada", unpin)).toBe(false);
    expect(await threadChatModel(data, "ada", "main")).toBe("chat.fixture");
  });
});

test("from a thread with its own model, that model is the thread's chat model and a wake follows the home thread's own model", async () => {
  await withAda(async (runtime, run) => {
    await runtime.registry.createThread("ada", "side");
    await runtime.registry.setThreadModel("ada", "side", "chat.pinned");
    await runtime.registry.setThreadModel("ada", "main", "chat.pinned");
    const listed = await run("list_models", {}, "side");
    const roles = listed.type === "command_output" ? (listed.data as { roles: { role: string; model: string | null; source: string | null }[] }).roles : [];
    expect(roles.filter((role) => role.role === "chat" || role.role === "wake").map((role) => [role.role, role.model, role.source])).toEqual([
      ["chat", "chat.pinned", "thread side"],
      ["wake", "chat.pinned", "inherits chat"],
    ]);
  });
});

test("a thread's reasoning effort is its own: the thread runs with it over the character's, a level its model doesn't offer is refused, and clearing it gives the character's back", async () => {
  await withAda(async (runtime, run) => {
    await runtime.registry.createThread("ada", "side");
    await runtime.registry.setThreadModel("ada", "side", "chat.measured");
    const efforts = () => Object.fromEntries(runtime.registry.listThreads("ada").map((thread) => [thread.id, thread.reasoning_effort]));
    const outcome = (message: ServerMessage) => message.type === "error" ? [message.code, message.message] : [message.type];
    const effort = async (thread: string, args: Record<string, unknown> = {}) => {
      const answered = await run("model_settings", args, thread);
      const detail = answered.type === "command_output" ? answered.data as { model: string; effective_sampler: Record<string, unknown>; scopes: Record<string, unknown> } : undefined;
      return [detail?.model, detail?.effective_sampler["reasoning_effort"], detail?.scopes["reasoning_effort"]];
    };

    expect(outcome(await run("set_model_setting", { key: "reasoning_effort", value: "low", name: "measured" }, "main"))).toEqual(["command_output"]);
    expect(outcome(await run("thread_effort", { name: "side", effort: " high " }, "main"))).toEqual(["command_output"]);
    expect(outcome(await run("thread_effort", { name: "main", effort: "none" }, "main"))).toEqual(["command_output"]);
    expect(efforts()).toEqual({ main: "off", side: "high" });
    expect([await effort("side"), await effort("side", { name: "measured" }), await effort("main")]).toEqual([
      ["chat.measured", "high", "thread"], ["chat.measured", "low", "character_model"], ["chat.fixture", "off", "thread"],
    ]);

    expect(outcome(await run("thread_effort", { name: "side", effort: "max" }, "main"))).toEqual(["invalid_request", '`reasoning_effort` value "max" is out of domain; allowed: low, high, off']);
    expect(outcome(await run("thread_effort", { name: "main", effort: "max" }, "side"))).toEqual(["command_output"]);
    expect(outcome(await run("thread_effort", { name: "nowhere", effort: "high" }, "main"))).toEqual(["not_found", 'no thread "nowhere" for ada']);
    expect(efforts()).toEqual({ main: "max", side: "high" });

    await runtime.registry.setThreadModel("ada", "main", "chat.measured");
    expect(await effort("main")).toEqual(["chat.measured", "low", "character_model"]);
    expect(outcome(await run("thread_effort", { name: "side", effort: null }, "main"))).toEqual(["command_output"]);
    expect(outcome(await run("thread_effort", { name: "main", effort: "  " }, "main"))).toEqual(["command_output"]);
    expect(efforts()).toEqual({ main: undefined, side: undefined });
    expect([await effort("side"), await effort("main")]).toEqual([["chat.measured", "low", "character_model"], ["chat.measured", "low", "character_model"]]);
  });
});

test("checking the configuration for a character reads keys from the daemon's own environment", async () => {
  await withAda(async (_runtime, run) => {
    unsetTestEnv(KEY_ENV);
    const checked = await run("config_check", {}, "main");
    const warnings = checked.type === "command_output" ? (checked.data as { warnings: string[] }).warnings : [checked.type];
    expect(warnings.filter((warning) => warning.includes(KEY_ENV))).toEqual([]);
  });
});
