import { afterEach, describe, expect, test } from "bun:test";

import type { Screen } from "../src/cli/drawing.ts";
import { modelFavorited, modelInfo, modelList, modelReset, modelSettings, modelSwitched, roleLabel, settingChanged } from "../src/cli/models.ts";
import type { ModelInfoResult, ModelListing, ModelSettingChanged, ModelSettingsDetail, ModelSettingsOverview, ModelSettingsResult, ModelSummary, ThreadView } from "../src/protocol/operations.ts";
import { required } from "../src/util/required.ts";
import { output, standIn, type Call, type StandIn } from "./support/cli_stand_in.ts";

const running: StandIn[] = [];
const PLAIN: Screen = { coloured: false, decorated: false, width: 80 };
const ESC = String.fromCharCode(27);

afterEach(async () => {
  await Promise.all(running.splice(0).map((daemon) => daemon.stop()));
});

function answering(data: (call: Call) => unknown): StandIn {
  const daemon = standIn((call) => output(call, data(call)), { hello: (asked) => ({ character: "ada", thread: asked.thread ?? "main" }) });
  running.push(daemon);
  return daemon;
}

function shown(text: string): string[] {
  return text.replace(/\n$/, "").split("\n").map((line) => line.split(/\s+/).filter((word) => word !== "").join(" ").replace(/─+$/, "").trimEnd());
}

function summary(name: string, provider: string, favorite: boolean): ModelSummary {
  return { name, qualified_name: `${provider}:${name}`, sdk: provider, model_id: name, source: "static", hidden: false, favorite };
}

function listing(more: Partial<ModelListing>): ModelListing {
  return { models: {}, active: null, roles: [], include_hidden: false, favorites_only: false, favorite_count: 0, hidden_count: 0, ...more };
}

function info(more: Partial<ModelInfoResult>): ModelInfoResult {
  return {
    name: "opus", qualified_name: "anthropic:opus", category: "chat", provider_key: "anthropic", sdk: "anthropic", model_id: "claude-opus-4", api_key_env: "ANTHROPIC_API_KEY", base_url: null,
    max_context_tokens: 200_000, max_output_tokens: 32_000, temperature: null, top_p: null, reasoning_budget_tokens: null, gemini_thinking_mode: null, max_tool_rounds: null,
    reasoning_effort: null, cache_ttl: null, cache_keepalive: null, cache_keepalive_pings: null, reasoning_replay: null, zai_clear_reasoning: null, supports_images: null, openrouter_routing: null, ...more,
  };
}

function switched(cleared: string[]): Record<string, unknown> {
  return {
    target: "role", active: "anthropic:claude-haiku-4-5-20251001", qualified_name: "anthropic:haiku", provider: "anthropic", model_id: "claude-haiku-4-5-20251001", changed: true, role: "background",
    config_key: "background.model", cleared, file: "/cfg/config.toml", restart_required: [],
  };
}

function setting(value: unknown, more: Partial<ModelSettingChanged> = {}): ModelSettingChanged {
  return { changed: true, scope: "character", model: "anthropic:opus", provider: "anthropic", model_id: "opus", key: "temperature", value, ...more };
}

function thread(id: string, more: Record<string, unknown> = {}): ThreadView {
  return { id, created_at: "2026-11-12T00:00:00Z", compaction: true, home: id === "main", current: id === "main", ...more };
}

function threads(lighthouse: Record<string, unknown>): Record<string, unknown> {
  return { character: "ada", home: "main", current: "main", threads: [thread("main", { chat_model: "anthropic:opus", reasoning_effort: "low" }), thread("lighthouse", lighthouse)] };
}

const DETAIL = {
  model: "anthropic:opus", provider: "anthropic", model_id: "opus", effective_sampler: { temperature: 0.7 }, saved_global: null, saved_character: { temperature: 0.7 },
  setting_schema: [{ key: "temperature", kind: "number", applicability: "always", suggestions: ["0.7", "1"], allow_custom: true }], scopes: {},
};

const ANSWERS: Record<string, unknown> = {
  list_models: listing({}),
  model_info: info({}),
  switch_model: switched([]),
  reset_model: { target: "character", active: "anthropic:opus", previous_provider: null, previous_model_id: null, reset_to: "config" },
  favorite_model: { qualified_name: "anthropic:opus", provider: "anthropic", model_id: "opus", favorite: true, changed: true, favorites: ["anthropic:opus"] },
  set_model_setting: setting("0.8"),
  model_settings: DETAIL,
  thread_model: threads({}),
  thread_effort: threads({}),
};

describe("each model command line sends the daemon exactly this command", () => {
  const cases: [readonly string[], string, unknown][] = [
    [["model"], "list_models", {}],
    [["model", "--all"], "list_models", { include_hidden: true }],
    [["model", "-f"], "list_models", { favorites_only: true }],
    [["model", "--info"], "model_info", {}],
    [["model", "--reset"], "reset_model", {}],
    [["model", "use", "opus"], "switch_model", { name: "opus" }],
    [["model", "use", "opus", "--chat"], "switch_model", { name: "opus" }],
    [["model", "use", "haiku", "--background"], "switch_model", { name: "haiku", background_task: "all" }],
    [["model", "use", "haiku", "--background=wake"], "switch_model", { name: "haiku", background_task: "wake" }],
    [["model", "use", "haiku", "--wake"], "switch_model", { name: "haiku", background_task: "wake" }],
    [["model", "use", "haiku", "--subagent"], "switch_model", { name: "haiku", subagent: "all" }],
    [["model", "use", "--subagent=researcher", "haiku"], "switch_model", { name: "haiku", subagent: "researcher" }],
    [["model", "info"], "model_info", { name: "" }],
    [["model", "info", "opus", "--wake"], "model_info", { name: "opus", background_task: "wake" }],
    [["model", "setting"], "model_settings", { overview: true }],
    [["model", "setting", "--wake"], "model_settings", { background_task: "wake" }],
    [["model", "setting", "--chat"], "model_settings", {}],
    [["model", "setting", "--subagent"], "model_settings", { subagent: "all" }],
    [["model", "setting", "temperature"], "model_settings", { key: "temperature" }],
    [["model", "setting", "--reset"], "model_settings", { overview: true }],
    [["model", "setting", "--model", "opus"], "model_settings", { name: "opus" }],
    [["model", "setting", "temperature", " 0.8 "], "set_model_setting", { key: "temperature", value: "0.8", scope: "character" }],
    [["model", "setting", "temperature", "--reset", "--global"], "set_model_setting", { key: "temperature", value: null, scope: "global" }],
    [["model", "setting", "temperature", "0.8", "--reset"], "set_model_setting", { key: "temperature", value: null, scope: "character" }],
    [["model", "setting", "top_p", "1", "--model", "opus"], "set_model_setting", { name: "opus", key: "top_p", value: "1", scope: "character" }],
    [["model", "setting", "temperature", "low", "--wake"], "set_model_setting", { key: "temperature", value: "low", scope: "character", background_task: "wake" }],
    [["model", "fav", "opus"], "favorite_model", { name: "opus", favorite: true }],
    [["model", "unfav", "opus"], "favorite_model", { name: "opus", favorite: false }],
    [["model", "reset"], "reset_model", {}],
    [["model", "reset", "--subagent"], "reset_model", { subagent: "all" }],
    [["model", "reset", "--background"], "reset_model", { background_task: "all" }],
    [["--thread", "lighthouse", "model", "use", "openrouter:glm"], "thread_model", { name: "lighthouse", model: "openrouter:glm" }],
    [["--thread", "lighthouse", "model", "use", "x", "--wake"], "switch_model", { name: "x", background_task: "wake" }],
    [["--thread", "lighthouse", "model", "use", "x", "--subagent=r"], "switch_model", { name: "x", subagent: "r" }],
    [["--thread", "lighthouse", "model", "reset"], "thread_model", { name: "lighthouse" }],
    [["--thread", "lighthouse", "model", "reset", "--subagent"], "reset_model", { subagent: "all" }],
    [["--thread", "lighthouse", "model", "--reset"], "thread_model", { name: "lighthouse" }],
    [["--thread", "lighthouse", "model", "setting", "reasoning_effort", "high"], "thread_effort", { name: "lighthouse", effort: "high" }],
    [["--thread", "lighthouse", "model", "setting", " reasoning_effort ", "--reset"], "thread_effort", { name: "lighthouse" }],
    [["--thread", "lighthouse", "model", "setting", "reasoning_effort"], "model_settings", { key: "reasoning_effort" }],
    [["--thread", "lighthouse", "model", "setting", "reasoning_effort", "low", "--global"], "set_model_setting", { key: "reasoning_effort", value: "low", scope: "global" }],
    [["--thread", "lighthouse", "model", "setting", "reasoning_effort", "low", "--model", "opus"], "set_model_setting", { name: "opus", key: "reasoning_effort", value: "low", scope: "character" }],
    [["--thread", "lighthouse", "model", "setting", "reasoning_effort", "low", "--wake"], "set_model_setting", { key: "reasoning_effort", value: "low", scope: "character", background_task: "wake" }],
    [["--thread", "lighthouse", "model", "setting", "reasoning_effort", "low", "--subagent"], "set_model_setting", { key: "reasoning_effort", value: "low", scope: "character", subagent: "all" }],
    [["--thread", "lighthouse", "model", "setting", "temperature", "1"], "set_model_setting", { key: "temperature", value: "1", scope: "character" }],
    [["--thread", "", "model", "use", "x"], "switch_model", { name: "x" }],
  ];
  for (const [argv, name, body] of cases) {
    test(argv.join(" "), async () => {
      const daemon = answering((call) => ANSWERS[call.name]);
      const ran = await daemon.run(argv);
      expect([ran.code, ran.stderr]).toEqual([0, ""]);
      expect(daemon.calls.map((call): unknown[] => [call.name, call.body])).toEqual([[name, body]]);
    });
  }

  test("a thread named in SHORE_THREAD gets the model too", async () => {
    const daemon = answering((call) => ANSWERS[call.name]);
    const ran = await daemon.run(["model", "use", "x"], {}, { SHORE_THREAD: "lighthouse" });
    expect([ran.code, ran.stderr]).toEqual([0, ""]);
    expect(daemon.calls.map((call): unknown[] => [call.name, call.body])).toEqual([["thread_model", { name: "lighthouse", model: "x" }]]);
  });
});

describe("the model command line", () => {
  test("a target's value is joined by an equals sign, and the targets rule each other out", async () => {
    const daemon = answering((call) => ANSWERS[call.name]);
    const first = async (argv: readonly string[]): Promise<string> => (await daemon.run(argv)).stderr.split("\n")[0] ?? "";
    expect(await first(["model", "use", "x", "--background=never"])).toBe("error: invalid value 'never' for '--background[=<BACKGROUND>]'");
    expect(await first(["model", "use", "x", "--wake", "--subagent"])).toBe("error: the argument '--subagent[=<SUBAGENT>]' cannot be used with '--wake'");
    expect(await first(["model", "use", "x", "--chat", "--subagent=r"])).toBe("error: the argument '--subagent[=<SUBAGENT>]' cannot be used with '--chat'");
    expect(await first(["model", "setting", "--model", "x", "--wake"])).toBe("error: the argument '--model <MODEL>' cannot be used with '--wake'");
    expect(await first(["model", "-f", "--all"])).toBe("error: the argument '--favorites' cannot be used with '--all'");
    expect(daemon.calls).toEqual([]);
  });

  test("help shows a target's value as one it may leave off, and hides the old spelling", async () => {
    const daemon = answering(() => ({}));
    const help = (await daemon.run(["model", "use", "--help"])).stdout;
    expect(help).toContain("--subagent[=<SUBAGENT>]  Subagents: all of them, or one with --subagent=<name>");
    expect(help).toContain("  shore model use openrouter:glm-5 --wake");
    expect(help).not.toContain("background");
    const bare = (await daemon.run(["model", "--help"])).stdout;
    expect(bare).toContain("-f, --favorites  List only favorites");
    expect(bare).not.toContain("--info");
    expect(bare).not.toContain("--reset");
  });

  test("a name given straight after model, or a listing verb, says what to type instead", async () => {
    const daemon = answering(() => ({}));
    expect((await daemon.run(["model", "ls"])).stderr).toBe("error: `shore model` has no `ls`; on its own, it lists them\n\n  shore model\n");
    expect((await daemon.run(["model", "opus"])).stderr).toBe("error: select a name with `shore model use`\n\n  shore model use opus\n");
    expect(daemon.calls).toEqual([]);
  });
});

describe("the model list", () => {
  test("shows the roles in use, then favorites, then the rest, and how many are hidden", () => {
    const data = listing({
      roles: [{ role: "chat", model: "anthropic:opus", source: "config" }, { role: "background", model: null, source: "inherits chat" }, { role: "sub-agents", model: "", source: null }],
      active: "anthropic:opus",
      models: { anthropic: [summary("opus", "anthropic", true), summary("haiku", "anthropic", false)], openrouter: [summary("llama", "openrouter", false)] },
      hidden_count: 2,
    });
    expect(shown(modelList(PLAIN, data))).toEqual([
      "── in use",
      "chat anthropic:opus config",
      "wakes (not set) inherits chat",
      "subagents (not set)",
      "",
      "── favorites",
      "* opus anthropic",
      "",
      "── models",
      "haiku anthropic",
      "llama openrouter",
      "",
      "2 hidden · --all to include",
    ]);
  });

  test("a role without a model is muted, and one with a model is not", () => {
    const coloured = modelList({ ...PLAIN, coloured: true }, listing({ roles: [{ role: "chat", model: "anthropic:opus", source: null }, { role: "background", model: null, source: null }] }));
    expect(coloured).toContain(`${ESC}[38;5;8m(not set)${ESC}[0m`);
    expect(coloured).toContain(`  anthropic:opus\n`);
  });

  test("marks the model in use wherever it is listed, and nothing when none is", () => {
    const models = { anthropic: [summary("opus", "anthropic", false), summary("haiku", "anthropic", false)] };
    expect(shown(modelList(PLAIN, listing({ models, active: "anthropic:haiku" })))).toEqual(["── models", "opus anthropic", "* haiku anthropic"]);
    expect(shown(modelList(PLAIN, listing({ models, active: "" })))).toEqual(["── models", "opus anthropic", "haiku anthropic"]);
    expect(modelList({ ...PLAIN, coloured: true }, listing({ models, active: "anthropic:haiku" }))).toContain(`${ESC}[38;5;14mhaiku${ESC}[0m`);
  });

  test("listing only favorites leaves out the rest, and says when there are none", () => {
    const models = { anthropic: [summary("opus", "anthropic", true)], openrouter: [summary("llama", "openrouter", false)] };
    expect(shown(modelList(PLAIN, listing({ models, active: "openrouter:llama", favorites_only: true, hidden_count: 2 })))).toEqual(["── favorites", "opus anthropic"]);
    expect(shown(modelList(PLAIN, listing({ models: { openrouter: [summary("llama", "openrouter", false)] }, favorites_only: true })))).toEqual(["── favorites", "(none yet; `shore model fav <name>` adds one)"]);
  });

  test("with nothing outside favorites it says why, and hides nothing it was asked to show", () => {
    expect(shown(modelList(PLAIN, listing({})))).toEqual(["── models", "(none yet; `shore provider add` adds a provider)"]);
    expect(shown(modelList(PLAIN, listing({ models: { openrouter: [summary("llama", "openrouter", false)] }, hidden_count: 1 })))).toEqual(["── models", "llama openrouter", "", "1 hidden · --all to include"]);
    expect(shown(modelList(PLAIN, listing({ models: { anthropic: [summary("opus", "anthropic", true)] }, include_hidden: true, hidden_count: 4 })))).toEqual(["── favorites", "opus anthropic", "", "── models", "(nothing outside favorites)"]);
  });

  test("prints the daemon's answer as JSON when asked", async () => {
    const data = listing({});
    const daemon = answering(() => data);
    expect(JSON.parse((await daemon.run(["model", "--json"])).stdout)).toEqual(data);
    expect((await daemon.run(["model"])).stdout).toBe(modelList(PLAIN, data));
  });
});

describe("model info", () => {
  test("lists where a model comes from and how much it holds", async () => {
    const daemon = answering(() => info({}));
    const ran = await daemon.run(["model", "info", "opus"]);
    expect(shown(ran.stdout)).toEqual(["── anthropic:opus", "provider anthropic", "model id claude-opus-4", "sdk anthropic", "base url (unset)", "api key env ANTHROPIC_API_KEY", "context 200.0K", "max output 32.0K"]);
    expect(daemon.calls.map((call) => call.body)).toEqual([{ name: "opus" }]);
  });

  test("shows unset values as unset and only the token limits it knows", () => {
    expect(shown(modelInfo(PLAIN, info({ api_key_env: "", max_output_tokens: 0 })))).toEqual(["── anthropic:opus", "provider anthropic", "model id claude-opus-4", "sdk anthropic", "base url (unset)", "api key env (unset)", "context 200.0K"]);
    expect(shown(modelInfo(PLAIN, info({ max_context_tokens: null, max_output_tokens: 8192 }))).slice(-2)).toEqual(["api key env ANTHROPIC_API_KEY", "max output 8.2K"]);
    expect(shown(modelInfo(PLAIN, info({ max_context_tokens: 1.5, max_output_tokens: -3 }))).slice(-1)).toEqual(["api key env ANTHROPIC_API_KEY"]);
    expect(shown(modelInfo(PLAIN, info({ max_context_tokens: 1, max_output_tokens: 1 }))).slice(-2)).toEqual(["context 1", "max output 1"]);
  });

  test("the hidden --info flag describes the model in use, as JSON when asked", async () => {
    const daemon = answering(() => info({}));
    expect(shown((await daemon.run(["model", "--info"])).stdout)[0]).toBe("── anthropic:opus");
    expect(JSON.parse((await daemon.run(["model", "--info", "--json"])).stdout)).toEqual(info({}));
  });
});

describe("model settings", () => {
  test("the overview shows each role with where its model comes from and what tunes it", () => {
    const data: ModelSettingsResult = {
      overview: true, character: "ada", inherited_count: 2,
      roles: [
        {
          role: "chat", flag: "--chat", model: "anthropic:claude-opus-4-20250514", source: "character", inherited: false, error: null,
          settings: [{ key: "temperature", value: 0.7, scope: "character" }, { key: "stop", value: ["END", "STOP"], scope: "global" }, { key: "seed", value: null, scope: "global" }, { key: "nested", value: { a: 1 }, scope: "global" }, { key: "flag", value: true, scope: "global" }],
        },
        { role: "background", flag: "--wake", model: "anthropic:haiku", source: "", inherited: false, settings: [], error: "no such model" },
      ],
    };
    expect(shown(modelSettings(PLAIN, data))).toEqual([
      "── model settings · ada",
      "* chat anthropic:claude-opus-4",
      "from character",
      "change with shore model setting --chat",
      "temperature 0.7 character",
      "stop END, STOP global",
      "seed (unset) global",
      "nested (table) global",
      "flag true global",
      "",
      "· wakes anthropic:haiku",
      "change with shore model setting --wake",
      "unresolved no such model",
      "",
      "2 more roles have no settings of their own",
    ]);
    expect(modelSettings(PLAIN, data)).toContain("\n      temperature  0.7        character\n");
    expect(modelSettings(PLAIN, data)).toContain("\n    change with  shore model setting --wake\n");
    expect(shown(modelSettings(PLAIN, { ...data, inherited_count: 1 })).at(-1)).toBe("1 more role has no settings of its own");
  });

  test("in the overview a role tuned by nothing is muted, its target is muted and a problem is red", () => {
    const role = { role: "chat", flag: "--chat", model: "opus", source: null, inherited: false, error: null };
    const coloured = modelSettings({ ...PLAIN, coloured: true }, {
      overview: true, character: null, inherited_count: 0,
      roles: [{ ...role, settings: [{ key: "seed", scope: "global" } as never] }, { ...role, role: "background", flag: "--wake", settings: [], error: "gone" }],
    });
    expect(coloured).toContain(`${ESC}[38;5;14m*${ESC}[0m chat  opus\n`);
    expect(coloured).toContain(`${ESC}[38;5;8m·${ESC}[0m ${ESC}[38;5;8mwakes${ESC}[0m  ${ESC}[38;5;8mopus${ESC}[0m\n`);
    expect(coloured).toContain(`${ESC}[38;5;8mshore model setting --chat${ESC}[0m`);
    expect(coloured).toContain(`${ESC}[38;5;9mgone${ESC}[0m`);
    expect(shown(modelSettings(PLAIN, { overview: true, character: null, inherited_count: 0, roles: [{ ...role, settings: [{ key: "seed", scope: "global" } as never] }] }))).toContain("seed (unset) global");
  });

  test("an overview with nothing inherited or nothing resolved says only that", () => {
    const one: ModelSettingsOverview = { overview: true, character: null, inherited_count: 0, roles: [{ role: "chat", flag: "--chat", model: null, source: "config", inherited: false, settings: [], error: null }] };
    expect(shown(modelSettings(PLAIN, one))).toEqual(["── model settings", "· chat", "from config", "change with shore model setting --chat"]);
    expect(shown(modelSettings(PLAIN, { overview: true, character: "ada", inherited_count: 0, roles: [] }))).toEqual(["── model settings · ada", "(nothing resolves to a model yet)"]);
    expect(shown(modelSettings(PLAIN, { ...one, roles: [{ ...required(one.roles[0]), source: null }] }))).not.toContain("from");
  });

  const settings = (key?: string): ModelSettingsDetail => ({
    model: "anthropic:opus", provider: "anthropic", model_id: "opus", scopes: {},
    setting_schema: [
      { key: "temperature", kind: "number", applicability: "always", suggestions: [], allow_custom: true },
      { key: "top_p", kind: "number", applicability: "honored", suggestions: [], allow_custom: true },
      { key: "top_k", kind: "number", applicability: "ignored", suggestions: [], allow_custom: true },
      { key: "seed", kind: "number", applicability: "honored", suggestions: [], allow_custom: true },
      { key: "min_p", kind: "number", applicability: "rejected", suggestions: [], allow_custom: true },
      { key: "stop", kind: "string", applicability: "honored", suggestions: [], allow_custom: true },
      { key: "max_tokens", kind: "number", applicability: "always", suggestions: [], allow_custom: true },
    ],
    effective_sampler: { temperature: 0.7, top_p: null, top_k: 40, seed: null, min_p: null, stop: ["END"], max_tokens: 4096 },
    saved_global: { top_p: 0.9, top_k: 40, temperature: null, seed: null },
    saved_character: { temperature: 0.7, stop: null },
    ...(key === undefined ? {} : { key }),
  });

  test("list what is set and where from, and count what the sdk ignores", () => {
    expect(shown(modelSettings(PLAIN, settings()))).toEqual([
      "── model settings · anthropic:opus",
      "SETTING VALUE FROM",
      "temperature 0.7 character",
      "top_p (unset) global",
      "stop END default",
      "max_tokens 4096 default",
      "",
      "a character's setting wins over a global one, and a global one over the default",
      "1 saved setting isn't shown: this model's sdk ignores it",
    ]);
  });

  test("asking for one shows only that one, or why it is not shown", () => {
    expect(shown(modelSettings(PLAIN, settings("temperature")))).toEqual(["── model settings · anthropic:opus", "SETTING VALUE FROM", "temperature 0.7 character", "", "a character's setting wins over a global one, and a global one over the default"]);
    expect(shown(modelSettings(PLAIN, settings("seed")))).toEqual(["── model settings · anthropic:opus", "(not set; this one is the built-in default)"]);
    expect(shown(modelSettings(PLAIN, settings("top_k")))).toEqual(["── model settings · anthropic:opus", "(set, but this model's sdk ignores it)"]);
    expect(shown(modelSettings(PLAIN, settings("min_p")))).toEqual(["── model settings · anthropic:opus", "(set, but this model's sdk ignores it)"]);
    const untouched: ModelSettingsResult = { model: "local:llama", provider: "local", model_id: "llama", scopes: {}, setting_schema: [{ key: "seed", kind: "number", applicability: "honored", suggestions: [], allow_custom: true }], effective_sampler: { seed: null }, saved_global: null, saved_character: null };
    expect(shown(modelSettings(PLAIN, untouched))).toEqual(["── model settings · local:llama", "(nothing set; every value is the built-in default)"]);
  });

  test("an unset setting the sdk ignores is not counted", () => {
    const quiet: ModelSettingsResult = { ...settings(), effective_sampler: { temperature: 0.7, min_p: null }, saved_global: null, saved_character: null };
    expect(shown(modelSettings(PLAIN, quiet))).toEqual(["── model settings · anthropic:opus", "SETTING VALUE FROM", "temperature 0.7 default", "", "a character's setting wins over a global one, and a global one over the default"]);
  });

  test("print as JSON when asked", async () => {
    const daemon = answering(() => DETAIL);
    expect(JSON.parse((await daemon.run(["model", "setting", "--json"])).stdout)).toEqual(DETAIL);
    expect(shown((await daemon.run(["model", "setting"])).stdout)).toEqual(["── model settings · anthropic:opus", "SETTING VALUE FROM", "temperature 0.7 character", "", "a character's setting wins over a global one, and a global one over the default"]);
  });
});

describe("changing the model", () => {
  test("setting the wakes model says which role changed and which overrides it cleared", async () => {
    const daemon = answering(() => switched(["wake", "dream", "recap"]));
    expect(shown((await daemon.run(["model", "use", "haiku", "--background"])).stdout)).toEqual(["Wakes now run on anthropic:claude-haiku-4-5", "cleared wake, dream and recap"]);
    expect(modelSwitched(switched(["wake"]) as never)).toBe("Wakes now run on anthropic:claude-haiku-4-5\n  cleared wake\n");
    expect(modelSwitched(switched(["wake", "dream"]) as never)).toBe("Wakes now run on anthropic:claude-haiku-4-5\n  cleared wake and dream\n");
    expect(modelSwitched(switched([]) as never)).toBe("Wakes now run on anthropic:claude-haiku-4-5\n");
  });

  test("switching the character's model says what it is, and when the thread keeps its own", () => {
    const selected = { active: "anthropic:opus", qualified_name: "anthropic:opus", provider: "anthropic", model_id: "opus", changed: true };
    expect(modelSwitched({ target: "character", ...selected })).toBe("Switched the chat model to anthropic:opus\n");
    expect(modelSwitched({ target: "character", ...selected, shadowed_by_thread: "story" })).toBe("Switched the chat model to anthropic:opus\n  this thread (story) has its own model, so it keeps using that\n");
    expect(modelSwitched({ target: "character", ...selected, shadowed_by_thread: null })).toBe("Switched the chat model to anthropic:opus\n  this thread has its own model, so it keeps using that\n");
    expect(modelSwitched({ target: "thread", ...selected })).toBe("This thread now uses anthropic:opus\n");
    expect(modelSwitched({ target: "current", active: null })).toBe("No chat model is set\n");
    expect(modelSwitched({ target: "current", active: "anthropic:opus" })).toBe("The chat model is anthropic:opus\n");
  });

  test("a role's label names wakes and subagents as the CLI does", () => {
    expect(["background", "sub-agents", "sub-agent: researcher", "chat", "sub-agent:x"].map(roleLabel)).toEqual(["wakes", "subagents", "subagent researcher", "chat", "sub-agent:x"]);
  });

  test("favoriting and unfavoriting says what changed", async () => {
    const daemon = answering((call) => ANSWERS[call.name]);
    expect((await daemon.run(["model", "fav", "opus"])).stdout).toBe("Favorited anthropic:opus\n");
    const favorite = (favored: boolean, changed: boolean): string => modelFavorited({ qualified_name: "anthropic:claude-opus-4-20250514", provider: "anthropic", model_id: "x", favorite: favored, changed, favorites: [] });
    expect([favorite(true, false), favorite(false, true), favorite(false, false)]).toEqual(["anthropic:claude-opus-4 is already a favorite\n", "Unfavorited anthropic:claude-opus-4\n", "anthropic:claude-opus-4 wasn't a favorite\n"]);
  });

  test("switching, describing and favoriting print the daemon's answer as JSON when asked", async () => {
    const daemon = answering((call) => ANSWERS[call.name]);
    for (const [argv, operation] of [[["model", "use", "opus", "--json"], "switch_model"], [["model", "info", "opus", "--json"], "model_info"], [["model", "fav", "opus", "--json"], "favorite_model"]] as const) {
      expect(JSON.parse((await daemon.run(argv)).stdout)).toEqual(ANSWERS[operation]);
    }
  });

  test("resetting says what the model is now, or each role's own default", async () => {
    const daemon = answering((call) => ANSWERS[call.name]);
    expect((await daemon.run(["model", "--reset"])).stdout).toBe("The chat model is back to anthropic:opus\n");
    expect(JSON.parse((await daemon.run(["model", "--reset", "--json"])).stdout)).toEqual(ANSWERS["reset_model"]);
    expect((await daemon.run(["model", "reset"])).stdout).toBe("The chat model is back to anthropic:opus\n");
    expect(modelReset({ target: "thread", active: null, reset_to: "character" })).toBe("This thread is back to the character's model\n");
    const role = { target: "role" as const, active: "anthropic:opus", role: "sub-agents", cleared: [], file: null, reset_to: "config" };
    expect(modelReset({ ...role, source: "chat.model", roles: [{ role: "sub-agent: a", model: "anthropic:opus", source: "chat.model" }] })).toBe("Subagents are back to anthropic:opus (chat.model)\n");
    expect(modelReset({ ...role, source: null, roles: [] })).toBe("Subagents are back to anthropic:opus (config default)\n");
    expect(modelReset({ ...role, source: "chat.model", roles: [{ role: "a", model: "anthropic:claude-haiku-4-5-20251001", source: "subagents.a.model" }, { role: "b", model: null, source: null }] })).toBe(
      "Subagents are back to their defaults:\n  a: anthropic:claude-haiku-4-5 (subagents.a.model)\n  b: (none) (config default)\n",
    );
    expect(modelReset({ ...role, source: "chat.model", roles: [{ role: "a", model: "anthropic:opus", source: "other" }] })).toContain("back to their defaults");
  });

  test("setting a model setting says its scope, value and model, and passes on a warning", async () => {
    const daemon = answering(() => setting(0.8));
    expect(shown((await daemon.run(["model", "setting", "temperature", "0.8"])).stdout)).toEqual(["temperature = 0.8 for anthropic:opus, in this character"]);
    expect(JSON.parse((await daemon.run(["model", "setting", "temperature", "0.8", "--json"])).stdout)).toEqual(setting(0.8));
    const warned = await answering(() => setting(0.8, { warning: "wakes use another model" })).run(["model", "setting", "temperature", "0.8"]);
    expect([warned.stdout, warned.stderr]).toEqual(["temperature = 0.8 for anthropic:opus, in this character\n", "warning: wakes use another model\n"]);
    expect(settingChanged(setting(null, { background_task: "all", warning: "wakes use another model" }))).toBe("Cleared temperature for wakes on anthropic:opus, in this character\n");
    expect(settingChanged(setting("low", { background_task: "wake", model: "anthropic:claude-opus-4-20250514" }))).toBe("temperature = low for wakes on anthropic:claude-opus-4, in this character\n");
    expect(settingChanged(setting(undefined))).toBe("Cleared temperature for anthropic:opus, in this character\n");
    expect(settingChanged(setting({ sort: "price" }))).toBe("temperature = {\"sort\":\"price\"} for anthropic:opus, in this character\n");
  });
});

describe("a model or reasoning effort for one thread", () => {
  test("a model used in a named thread is pinned to that thread", async () => {
    const pinned = answering(() => threads({ chat_model: "openrouter:glm" }));
    expect((await pinned.run(["--thread", "lighthouse", "model", "use", "openrouter:glm"])).stdout).toBe("Thread lighthouse now has its own model: openrouter:glm\n");
    const unpinned = answering(() => threads({ chat_model: null }));
    expect((await unpinned.run(["--thread", "lighthouse", "model", "reset"])).stdout).toBe("Thread lighthouse now uses the character's model\n");
    expect(JSON.parse((await unpinned.run(["--thread", "lighthouse", "model", "--reset", "--json"])).stdout)).toEqual(threads({ chat_model: null }));
    const missing = answering(() => ({ character: "ada", home: "main", current: "main", threads: [] }));
    expect((await missing.run(["-t", "story", "model", "use", "haiku"])).stdout).toBe("Thread story now uses the character's model\n");
  });

  test("a reasoning effort set in a named thread is kept for that thread", async () => {
    const kept = answering(() => threads({ reasoning_effort: "high" }));
    expect((await kept.run(["--thread", "lighthouse", "model", "setting", "reasoning_effort", "high"])).stdout).toBe("Thread lighthouse now has its own reasoning effort: high\n");
    const cleared = answering(() => threads({ reasoning_effort: null }));
    expect((await cleared.run(["--thread", "lighthouse", "model", "setting", "reasoning_effort", "--reset"])).stdout).toBe("Thread lighthouse now uses the character's reasoning effort\n");
    expect(JSON.parse((await cleared.run(["--thread", "lighthouse", "model", "setting", "reasoning_effort", "low", "--json"])).stdout)).toEqual(threads({ reasoning_effort: null }));
  });
});
