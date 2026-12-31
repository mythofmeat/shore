import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { TurnAutonomyBridge } from "../src/autonomy/registration.ts";
import { effectiveChatModel } from "../src/commands/models.ts";
import { defaultAppConfig } from "../src/config/app.ts";
import type { LoadedConfig } from "../src/config/loader.ts";
import { emptyCatalog } from "../src/config/models.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { Diagnostics } from "../src/diagnostics.ts";
import { readProjects } from "../src/engine/projects.ts";
import { dispatchCommand } from "../src/handler/commands.ts";
import { buildCommandPathDeps } from "../src/handler/deps.ts";
import type { ServerMessage } from "../src/protocol/server.ts";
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
    models.chat.set(`anthropic:claude-${name}`, {
      name, qualifiedName: `anthropic:claude-${name}`, category: "chat", providerKey: "anthropic",
      sdk: "anthropic", modelId: `claude-${name}`, apiKeyEnv: KEY_ENV,
      maxContextTokens: 200_000, maxOutputTokens: 4096,
      ...(name === "measured" ? { support: { effort: { supported: true, levels: ["low", "high"] } } } : {}),
    });
  }
  const config: LoadedConfig = {
    app, models, providers: ProviderRegistry.fromSection({ openrouter: { discover: true, ignore_models: ["*:free"] } }), rawTable: undefined,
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
    expect(pins(runtime)).toEqual({ main: undefined, side: "anthropic:claude-fixture" });
    expect((await run("thread_model", { name: "side", model: "no-such-model" }, "main")).type).toBe("error");
    expect(pins(runtime)).toEqual({ main: undefined, side: "anthropic:claude-fixture" });

    expect(await run("reset_model", {}, "side")).toMatchObject({ type: "command_output", data: { active: "anthropic:claude-fixture", previous_model_id: "claude-pinned" } });
    expect(pins(runtime)).toEqual({ main: undefined, side: "anthropic:claude-fixture" });
    expect(effectiveChatModel(runtime.config, "ada")?.modelId).toBe("claude-fixture");
  });
});

test("a hidden model, or one there is none of, is refused for a thread or a project as it is for the character, and a client that shows hidden ones can have it", async () => {
  await withAda(async (runtime, run) => {
    await runtime.registry.createThread("ada", "side");
    await run("create_project", { name: "House" }, "main");
    const choosing = (model: string, more: Record<string, unknown> = {}): [string, Record<string, unknown>][] => [
      ["switch_model", { name: model, ...more }],
      ["thread_model", { name: "side", model, ...more }],
      ["create_thread", { name: "roof", model, ...more }],
      ["edit_project", { id: "house", model, ...more }],
      ["create_project", { name: "Shed", model, ...more }],
    ];
    const refusals = async (model: string): Promise<string[]> => {
      const said: string[] = [];
      for (const [name, args] of choosing(model)) {
        const answered = await run(name, args, "main");
        said.push(answered.type === "error" ? `${answered.code}: ${answered.message}` : answered.type);
      }
      return [...new Set(said)];
    };
    const chosen = () => [effectiveChatModel(runtime.config, "ada")?.qualifiedName, pins(runtime), readProjects(runtime.config.dirs.data, "ada").projects.map((project) => [project.name, project.chat_model])];
    const before = chosen();

    expect(await refusals("openrouter:acme/tiny:free")).toEqual([
      'not_found: model "openrouter:acme/tiny:free" is hidden by providers.openrouter.ignore_models; pass include_hidden=true or update the ignore rules to allow it',
    ]);
    expect(await refusals("fixtrue")).toEqual(['not_found: model "fixtrue" not found in static catalog or discovered models']);
    expect(chosen()).toEqual(before);

    const HIDDEN = "openrouter:acme/tiny:free";
    for (const [name, args] of choosing(HIDDEN, { include_hidden: true })) expect((await run(name, args, "main")).type).toBe("command_output");
    expect(chosen()).toEqual([HIDDEN, { main: undefined, side: HIDDEN, roof: HIDDEN }, [["House", HIDDEN], ["Shed", HIDDEN]]]);
  });
});

test("from a thread with its own model, that model is the thread's chat model", async () => {
  await withAda(async (runtime, run) => {
    await runtime.registry.createThread("ada", "side");
    await runtime.registry.setThreadModel("ada", "side", "anthropic:claude-pinned");
    const listed = await run("list_models", {}, "side");
    const roles = listed.type === "command_output" ? (listed.data as { roles: { role: string; model: string | null; source: string | null }[] }).roles : [];
    expect(roles.filter((role) => role.role === "chat").map((role) => [role.role, role.model, role.source])).toEqual([["chat", "anthropic:claude-pinned", "thread side"]]);
  });
});

test("a thread's reasoning effort is its own: the thread runs with it over the character's, a level its model doesn't offer is refused, and clearing it gives the character's back", async () => {
  await withAda(async (runtime, run) => {
    await runtime.registry.createThread("ada", "side");
    await runtime.registry.setThreadModel("ada", "side", "anthropic:claude-measured");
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
      ["anthropic:claude-measured", "high", "thread"], ["anthropic:claude-measured", "low", "character_model"], ["anthropic:claude-fixture", "off", "thread"],
    ]);

    expect(outcome(await run("thread_effort", { name: "side", effort: "max" }, "main"))).toEqual(["invalid_request", '`reasoning_effort` value "max" is out of domain; allowed: low, high, off']);
    expect(outcome(await run("thread_effort", { name: "main", effort: "max" }, "side"))).toEqual(["command_output"]);
    expect(outcome(await run("thread_effort", { name: "nowhere", effort: "high" }, "main"))).toEqual(["not_found", 'no thread "nowhere" for ada']);
    expect(efforts()).toEqual({ main: "max", side: "high" });

    await runtime.registry.setThreadModel("ada", "main", "anthropic:claude-measured");
    expect(await effort("main")).toEqual(["anthropic:claude-measured", "low", "character_model"]);
    expect(outcome(await run("thread_effort", { name: "side", effort: null }, "main"))).toEqual(["command_output"]);
    expect(outcome(await run("thread_effort", { name: "main", effort: "  " }, "main"))).toEqual(["command_output"]);
    expect(efforts()).toEqual({ main: undefined, side: undefined });
    expect([await effort("side"), await effort("main")]).toEqual([["anthropic:claude-measured", "low", "character_model"], ["anthropic:claude-measured", "low", "character_model"]]);
  });
});

test("a thread's model and effort can be set together, the effort checked against that model, or the project's when none is named, and neither is changed when it is refused", async () => {
  await withAda(async (runtime, run) => {
    const own = () => { const { chat_model: model, reasoning_effort: effort } = runtime.registry.listThreads("ada").find((thread) => thread.id === "beds") ?? {}; return [model, effort]; };
    const set = async (args: Record<string, unknown>) => {
      const answered = await run("thread_model", { name: "beds", ...args }, "main");
      return answered.type === "error" ? answered.message : own();
    };
    const refused = '`reasoning_effort` value "max" is out of domain; allowed: low, high, off';
    await run("create_project", { name: "Garden", model: "measured" }, "main");
    await run("create_thread", { name: "beds", project: "garden" }, "main");
    expect(await set({ model: "fixture", effort: " max " })).toEqual(["anthropic:claude-fixture", "max"]);
    expect([await set({ model: "measured", effort: "max" }), own()]).toEqual([refused, ["anthropic:claude-fixture", "max"]]);
    expect(await set({ model: "measured" }), "one not named stays").toEqual(["anthropic:claude-measured", "max"]);
    expect(await set({ model: "measured", effort: "low" })).toEqual(["anthropic:claude-measured", "low"]);
    expect([await set({ model: null, effort: "max" }), own()], "the project's model is the one it would run").toEqual([refused, ["anthropic:claude-measured", "low"]]);
    expect(await set({}), "with neither named the model is taken back and the effort stays").toEqual([undefined, "low"]);
    expect(await set({ model: null, effort: "high" })).toEqual([undefined, "high"]);
    expect(await set({ model: "", effort: " " })).toEqual([undefined, undefined]);
    await set({ model: "fixture", effort: "max" });
    expect(await set({ model: null, effort: null })).toEqual([undefined, undefined]);
  });
});

test("a project's reasoning effort is what its threads run with unless they have their own, is checked against the project's model, and is reset by a new model that doesn't offer it", async () => {
  await withAda(async (_runtime, run) => {
    const saved = async (name: string, args: Record<string, unknown>) => {
      const answered = await run(name, args, "main");
      if (answered.type === "error") return [answered.code, answered.message];
      const project = answered.type === "command_output" ? (answered.data as { projects: { chat_model?: string; reasoning_effort?: string }[] }).projects[0] : undefined;
      return [project?.chat_model, project?.reasoning_effort];
    };
    const effort = async (thread: string) => {
      const answered = await run("model_settings", {}, thread);
      const detail = answered.type === "command_output" ? answered.data as { model: string; effective_sampler: Record<string, unknown> } : undefined;
      return [detail?.model, detail?.effective_sampler["reasoning_effort"]];
    };
    const refused = ["invalid_request", '`reasoning_effort` value "max" is out of domain; allowed: low, high, off'];

    expect(await saved("create_project", { name: "Garden", model: "measured", effort: "max" })).toEqual(refused);
    expect(await saved("create_project", { name: "Garden", model: "measured", effort: " high " })).toEqual(["anthropic:claude-measured", "high"]);
    await run("create_thread", { name: "beds", project: "garden" }, "main");
    expect([await effort("beds"), await effort("main")]).toEqual([["anthropic:claude-measured", "high"], ["anthropic:claude-fixture", null]]);
    await run("thread_effort", { name: "beds", effort: "low" }, "main");
    expect(await effort("beds")).toEqual(["anthropic:claude-measured", "low"]);
    await run("thread_effort", { name: "beds", effort: null }, "main");
    expect(await effort("beds")).toEqual(["anthropic:claude-measured", "high"]);

    expect(await saved("edit_project", { id: "garden", effort: "max" }), "checked against the model the project has").toEqual(refused);
    expect(await saved("edit_project", { id: "garden", model: "fixture" }), "a model that offers the effort keeps it").toEqual(["anthropic:claude-fixture", "high"]);
    expect(await saved("edit_project", { id: "garden", model: null, effort: "max" }), "with no model of its own, checked against the character's").toEqual([undefined, "max"]);
    await run("switch_model", { name: "measured" }, "main");
    expect(await saved("edit_project", { id: "garden", name: "Beds" }), "an edit of something else leaves an effort the character's new model doesn't offer").toEqual([undefined, "max"]);
    await run("reset_model", {}, "main");
    expect(await saved("edit_project", { id: "garden", model: "measured" }), "a model that doesn't offer the effort resets it").toEqual(["anthropic:claude-measured", undefined]);
    expect(await effort("beds")).toEqual(["anthropic:claude-measured", null]);
    expect(await saved("edit_project", { id: "garden", model: "fixture", effort: "max" })).toEqual(["anthropic:claude-fixture", "max"]);
    expect(await saved("edit_project", { id: "garden", model: "measured", effort: "max" }), "an effort asked for with the model is refused, not reset").toEqual(refused);
    expect(await saved("edit_project", { id: "garden", model: "measured", effort: "" })).toEqual(["anthropic:claude-measured", undefined]);
    expect((await saved("edit_project", { id: "nowhere", effort: "high" }))[0]).toBe("not_found");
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
