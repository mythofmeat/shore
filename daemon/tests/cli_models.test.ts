import { afterEach, describe, expect, test } from "bun:test";

import type { Screen } from "../src/cli/drawing.ts";
import { modelFavorited, modelInfo, modelList, modelReset, modelSettings, modelSwitched, settingChanged } from "../src/cli/models.ts";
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

function switched(): Record<string, unknown> {
  return { target: "character", active: "anthropic:claude-haiku-4-5-20251001", qualified_name: "anthropic:haiku", provider: "anthropic", model_id: "claude-haiku-4-5-20251001", changed: true };
}

function setting(value: unknown, more: Partial<ModelSettingChanged> = {}): ModelSettingChanged {
  return { changed: true, scope: "character", model: "anthropic:opus", provider: "anthropic", model_id: "opus", key: "temperature", value, ...more };
}

function thread(id: string, more: Record<string, unknown> = {}): ThreadView {
  return { id, created_at: "2026-11-12T00:00:00Z", current: id === "main", ...more };
}

function threads(lighthouse: Record<string, unknown>): Record<string, unknown> {
  return { character: "ada", current: "main", threads: [thread("main", { chat_model: "anthropic:opus", reasoning_effort: "low" }), thread("lighthouse", lighthouse)] };
}

const DETAIL = {
  model: "anthropic:opus", provider: "anthropic", model_id: "opus", effective_sampler: { temperature: 0.7 }, saved_global: null, saved_character: { temperature: 0.7 },
  setting_schema: [{ key: "temperature", kind: "number", applicability: "always", suggestions: ["0.7", "1"], allow_custom: true }], scopes: {},
};

const ANSWERS: Record<string, unknown> = {
  list_models: listing({}),
  model_info: info({}),
  switch_model: switched(),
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
    [["model", "use", "opus"], "switch_model", { name: "opus" }],
    [["model", "use", "opus", "--effort", "max"], "switch_model", { name: "opus", effort: "max" }],
    [["model", "info"], "model_info", { name: "" }],
    [["model", "info", "opus"], "model_info", { name: "opus" }],
    [["model", "setting"], "model_settings", { overview: true }],
    [["model", "setting", "temperature"], "model_settings", { key: "temperature" }],
    [["model", "setting", "--reset"], "model_settings", { overview: true }],
    [["model", "setting", "--model", "opus"], "model_settings", { name: "opus" }],
    [["model", "setting", "temperature", " 0.8 "], "set_model_setting", { key: "temperature", value: "0.8", scope: "character" }],
    [["model", "setting", "temperature", "--reset", "--global"], "set_model_setting", { key: "temperature", value: null, scope: "global" }],
    [["model", "setting", "temperature", "0.8", "--reset"], "set_model_setting", { key: "temperature", value: null, scope: "character" }],
    [["model", "setting", "top_p", "1", "--model", "opus"], "set_model_setting", { name: "opus", key: "top_p", value: "1", scope: "character" }],
    [["model", "fav", "opus"], "favorite_model", { name: "opus", favorite: true }],
    [["model", "fav", "opus", "--off"], "favorite_model", { name: "opus", favorite: false }],
    [["model", "reset"], "reset_model", {}],
    [["--thread", "lighthouse", "model", "use", "openrouter:glm"], "thread_model", { name: "lighthouse", model: "openrouter:glm" }],
    [["--thread", "lighthouse", "model", "use", "openrouter:glm", "--effort", "low"], "thread_model", { name: "lighthouse", model: "openrouter:glm", effort: "low" }],
    [["--thread", "lighthouse", "model", "reset"], "thread_model", { name: "lighthouse" }],
    [["--thread", "lighthouse", "model", "setting", "reasoning_effort", "high"], "thread_effort", { name: "lighthouse", effort: "high" }],
    [["--thread", "lighthouse", "model", "setting", " reasoning_effort ", "--reset"], "thread_effort", { name: "lighthouse" }],
    [["--thread", "lighthouse", "model", "setting", "reasoning_effort"], "model_settings", { key: "reasoning_effort" }],
    [["--thread", "lighthouse", "model", "setting", "reasoning_effort", "low", "--global"], "set_model_setting", { key: "reasoning_effort", value: "low", scope: "global" }],
    [["--thread", "lighthouse", "model", "setting", "reasoning_effort", "low", "--model", "opus"], "set_model_setting", { name: "opus", key: "reasoning_effort", value: "low", scope: "character" }],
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
  test("the old targets are gone, and listing all rules out favorites only", async () => {
    const daemon = answering((call) => ANSWERS[call.name]);
    const first = async (argv: readonly string[]): Promise<string> => (await daemon.run(argv)).stderr.split("\n")[0] ?? "";
    expect(await first(["model", "use", "x", "--background"])).toBe("error: unexpected argument '--background' found");
    expect(await first(["model", "use", "x", "--subagent"])).toBe("error: unexpected argument '--subagent' found");
    expect(await first(["model", "use", "x", "--subagent=r"])).toBe("error: unexpected argument '--subagent' found");
    expect(await first(["model", "use", "x", "--wake"])).toBe("error: unexpected argument '--wake' found");
    expect(await first(["model", "use", "x", "--chat"])).toBe("error: unexpected argument '--chat' found");
    expect(await first(["model", "setting", "--wake"])).toBe("error: unexpected argument '--wake' found");
    expect(await first(["model", "-f", "--all"])).toBe("error: the argument '--favorites' cannot be used with '--all'");
    expect(daemon.calls).toEqual([]);
  });

  test("help gives an example for the character and for one thread, and names no other target", async () => {
    const daemon = answering(() => ({}));
    const help = (await daemon.run(["model", "use", "--help"])).stdout;
    expect(help).toContain("  shore model use opus");
    expect(help).toContain("  shore -t side model use sonnet");
    for (const gone of ["ubagent", "background", "--wake", "--chat"]) expect(help).not.toContain(gone);
    const bare = (await daemon.run(["model", "--help"])).stdout;
    expect(bare).toContain("-f, --favorites  Show favorites only");
    expect(bare).not.toContain("--info");
    expect(bare).not.toContain("--reset");
  });

  test("a name given straight after model, or a listing verb, says what to type instead", async () => {
    const daemon = answering(() => ({}));
    expect((await daemon.run(["model", "ls"])).stderr).toBe("error: `shore model` has no `ls` subcommand; run `shore model` to list\n\n  shore model\n");
    expect((await daemon.run(["model", "opus"])).stderr).toBe("error: use `shore model use` to select one\n\n  shore model use opus\n");
    expect(daemon.calls).toEqual([]);
  });
});

describe("the model list", () => {
  test("shows the roles in use, then favorites, then the rest, and how many are hidden", () => {
    const data = listing({
      roles: [{ role: "chat", model: "anthropic:opus", source: "config" }, { role: "recap", model: "", source: null }],
      active: "anthropic:opus",
      models: { anthropic: [summary("opus", "anthropic", true), summary("haiku", "anthropic", false)], openrouter: [summary("llama", "openrouter", false)] },
      hidden_count: 2,
    });
    expect(shown(modelList(PLAIN, data))).toEqual([
      "── active",
      "chat anthropic:opus config",
      "recap (not set)",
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
    const coloured = modelList({ ...PLAIN, coloured: true }, listing({ roles: [{ role: "chat", model: "anthropic:opus", source: null }, { role: "recap", model: null, source: null }] }));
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
    expect(shown(modelList(PLAIN, listing({ models: { openrouter: [summary("llama", "openrouter", false)] }, favorites_only: true })))).toEqual(["── favorites", "(no favorites; run `shore model fav <name>` to add one)"]);
  });

  test("with nothing outside favorites it says why, and hides nothing it was asked to show", () => {
    expect(shown(modelList(PLAIN, listing({})))).toEqual(["── models", "(no models available; run `shore provider add` to add a provider)"]);
    expect(shown(modelList(PLAIN, listing({ models: { openrouter: [summary("llama", "openrouter", false)] }, hidden_count: 1 })))).toEqual(["── models", "llama openrouter", "", "1 hidden · --all to include"]);
    expect(shown(modelList(PLAIN, listing({ models: { anthropic: [summary("opus", "anthropic", true)] }, include_hidden: true, hidden_count: 4 })))).toEqual(["── favorites", "opus anthropic", "", "── models", "(no non-favorite models)"]);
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

  test("info alone describes the model in use, as JSON when asked", async () => {
    const daemon = answering(() => info({}));
    expect(shown((await daemon.run(["model", "info"])).stdout)[0]).toBe("── anthropic:opus");
    expect(JSON.parse((await daemon.run(["model", "info", "--json"])).stdout)).toEqual(info({}));
  });
});

describe("model settings", () => {
  test("the overview shows the chat model, where it comes from and what tunes it", () => {
    const data: ModelSettingsResult = {
      overview: true, character: "ada",
      roles: [{
        role: "chat", model: "anthropic:claude-opus-4-20250514", source: "character", error: null,
        settings: [{ key: "temperature", value: 0.7, scope: "character" }, { key: "stop", value: ["END", "STOP"], scope: "global" }, { key: "seed", value: null, scope: "global" }, { key: "nested", value: { a: 1 }, scope: "global" }, { key: "flag", value: true, scope: "global" }],
      }],
    };
    expect(shown(modelSettings(PLAIN, data))).toEqual([
      "── model settings · ada",
      "* chat anthropic:claude-opus-4",
      "source character",
      "update shore model setting KEY VALUE",
      "temperature 0.7 character",
      "stop END, STOP global",
      "seed (unset) global",
      "nested (table) global",
      "flag true global",
    ]);
    expect(modelSettings(PLAIN, data)).toContain("\n      temperature  0.7        character\n");
  });

  test("in the overview a model tuned by nothing is muted, how to change it is muted and a problem is red", () => {
    const role = { role: "chat", model: "opus", source: null, error: null };
    const tuned = modelSettings({ ...PLAIN, coloured: true }, { overview: true, character: null, roles: [{ ...role, settings: [{ key: "seed", scope: "global" } as never] }] });
    expect(tuned).toContain(`${ESC}[38;5;14m*${ESC}[0m chat  opus\n`);
    expect(tuned).toContain(`${ESC}[38;5;8mshore model setting KEY VALUE${ESC}[0m`);
    const broken = modelSettings({ ...PLAIN, coloured: true }, { overview: true, character: null, roles: [{ ...role, settings: [], error: "gone" }] });
    expect(broken).toContain(`${ESC}[38;5;8m·${ESC}[0m ${ESC}[38;5;8mchat${ESC}[0m  ${ESC}[38;5;8mopus${ESC}[0m\n`);
    expect(broken).toContain(`${ESC}[38;5;9mgone${ESC}[0m`);
    expect(shown(modelSettings(PLAIN, { overview: true, character: null, roles: [{ ...role, settings: [{ key: "seed", scope: "global" } as never] }] }))).toContain("seed (unset) global");
  });

  test("an overview with nothing set or nothing resolved says only that", () => {
    const one: ModelSettingsOverview = { overview: true, character: null, roles: [{ role: "chat", model: null, source: "config", settings: [], error: null }] };
    expect(shown(modelSettings(PLAIN, one))).toEqual(["── model settings", "· chat", "source config", "update shore model setting KEY VALUE"]);
    expect(shown(modelSettings(PLAIN, { overview: true, character: "ada", roles: [] }))).toEqual(["── model settings · ada", "(no models configured yet)"]);
    expect(shown(modelSettings(PLAIN, { ...one, roles: [{ ...required(one.roles[0]), source: null }] }))).not.toContain("source");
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
      "SETTING VALUE SOURCE",
      "temperature 0.7 character",
      "top_p (unset) global",
      "stop END default",
      "max_tokens 4096 default",
      "",
      "precedence: character > global > default",
      "1 saved setting is hidden (ignored by this model's SDK)",
    ]);
  });

  test("asking for one shows only that one, or why it is not shown", () => {
    expect(shown(modelSettings(PLAIN, settings("temperature")))).toEqual(["── model settings · anthropic:opus", "SETTING VALUE SOURCE", "temperature 0.7 character", "", "precedence: character > global > default"]);
    expect(shown(modelSettings(PLAIN, settings("seed")))).toEqual(["── model settings · anthropic:opus", "(unset (using built-in default))"]);
    expect(shown(modelSettings(PLAIN, settings("top_k")))).toEqual(["── model settings · anthropic:opus", "(set, but ignored by this model's SDK)"]);
    expect(shown(modelSettings(PLAIN, settings("min_p")))).toEqual(["── model settings · anthropic:opus", "(set, but ignored by this model's SDK)"]);
    const untouched: ModelSettingsResult = { model: "local:llama", provider: "local", model_id: "llama", scopes: {}, setting_schema: [{ key: "seed", kind: "number", applicability: "honored", suggestions: [], allow_custom: true }], effective_sampler: { seed: null }, saved_global: null, saved_character: null };
    expect(shown(modelSettings(PLAIN, untouched))).toEqual(["── model settings · local:llama", "(no overrides set; using built-in defaults)"]);
  });

  test("an unset setting the sdk ignores is not counted", () => {
    const quiet: ModelSettingsResult = { ...settings(), effective_sampler: { temperature: 0.7, min_p: null }, saved_global: null, saved_character: null };
    expect(shown(modelSettings(PLAIN, quiet))).toEqual(["── model settings · anthropic:opus", "SETTING VALUE SOURCE", "temperature 0.7 default", "", "precedence: character > global > default"]);
  });


  test("print as JSON when asked", async () => {
    const daemon = answering(() => DETAIL);
    expect(JSON.parse((await daemon.run(["model", "setting", "--json"])).stdout)).toEqual(DETAIL);
    expect(shown((await daemon.run(["model", "setting"])).stdout)).toEqual(["── model settings · anthropic:opus", "SETTING VALUE SOURCE", "temperature 0.7 character", "", "precedence: character > global > default"]);
  });
});

describe("changing the model", () => {
  test("switching the model says what it now is", async () => {
    const daemon = answering(() => switched());
    expect(shown((await daemon.run(["model", "use", "haiku"])).stdout)).toEqual(["Chat model set to anthropic:claude-haiku-4-5"]);
    expect(shown((await daemon.run(["model", "use", "haiku", "--effort", "high"])).stdout)).toEqual(["Chat model set to anthropic:claude-haiku-4-5 · high"]);
  });

  test("switching the character's model says what it is, and when the thread keeps its own", () => {
    const selected = { active: "anthropic:opus", qualified_name: "anthropic:opus", provider: "anthropic", model_id: "opus", changed: true };
    expect(modelSwitched({ target: "character", ...selected })).toBe("Chat model set to anthropic:opus\n");
    expect(modelSwitched({ target: "character", ...selected, shadowed_by_thread: "story" })).toBe("Chat model set to anthropic:opus\n  note: thread override (story) takes precedence in this thread\n");
    expect(modelSwitched({ target: "character", ...selected, shadowed_by_thread: null })).toBe("Chat model set to anthropic:opus\n  note: thread override takes precedence in this thread\n");
    expect(modelSwitched({ target: "thread", ...selected })).toBe("Thread model set to anthropic:opus\n");
    expect(modelSwitched({ target: "current", active: null })).toBe("No chat model configured\n");
    expect(modelSwitched({ target: "current", active: "anthropic:opus" })).toBe("Current chat model: anthropic:opus\n");
  });

  test("favoriting and unfavoriting says what changed", async () => {
    const daemon = answering((call) => ANSWERS[call.name]);
    expect((await daemon.run(["model", "fav", "opus"])).stdout).toBe("Favorited anthropic:opus\n");
    expect(daemon.calls.map((call) => call.body)).toEqual([{ name: "opus", favorite: true }]);
    const favorite = (favored: boolean, changed: boolean): string => modelFavorited({ qualified_name: "anthropic:claude-opus-4-20250514", provider: "anthropic", model_id: "x", favorite: favored, changed, favorites: [] });
    expect([favorite(true, false), favorite(false, true), favorite(false, false)]).toEqual(["anthropic:claude-opus-4 is already a favorite\n", "Unfavorited anthropic:claude-opus-4\n", "anthropic:claude-opus-4 is not a favorite\n"]);
  });

  test("switching, describing and favoriting print the daemon's answer as JSON when asked", async () => {
    const daemon = answering((call) => ANSWERS[call.name]);
    for (const [argv, operation] of [[["model", "use", "opus", "--json"], "switch_model"], [["model", "info", "opus", "--json"], "model_info"], [["model", "fav", "opus", "--json"], "favorite_model"]] as const) {
      expect(JSON.parse((await daemon.run(argv)).stdout)).toEqual(ANSWERS[operation]);
    }
  });

  test("resetting says what the model is now, or each role's own default", async () => {
    const daemon = answering((call) => ANSWERS[call.name]);
    expect((await daemon.run(["model", "reset"])).stdout).toBe("Reset chat model to anthropic:opus\n");
    expect(JSON.parse((await daemon.run(["model", "reset", "--json"])).stdout)).toEqual(ANSWERS["reset_model"]);
    expect(modelReset({ target: "thread", active: null, reset_to: "character" })).toBe("Reset thread model to character default\n");
    expect(modelReset({ target: "thread", active: "anthropic:claude-haiku-4-5-20251001", reset_to: "character" })).toBe("Reset thread model to character default (anthropic:claude-haiku-4-5)\n");
  });

  test("setting a model setting says its scope, value and model, and passes on a warning", async () => {
    const daemon = answering(() => setting(0.8));
    expect(shown((await daemon.run(["model", "setting", "temperature", "0.8"])).stdout)).toEqual(["temperature = 0.8 for anthropic:opus (character)"]);
    expect(JSON.parse((await daemon.run(["model", "setting", "temperature", "0.8", "--json"])).stdout)).toEqual(setting(0.8));
    const warned = await answering(() => setting(0.8, { warning: "the cache expires first" })).run(["model", "setting", "temperature", "0.8"]);
    expect([warned.stdout, warned.stderr]).toEqual(["temperature = 0.8 for anthropic:opus (character)\n", "warning: the cache expires first\n"]);
    expect(settingChanged(setting("low", { scope: "global", model: "anthropic:claude-opus-4-20250514" }))).toBe("temperature = low for anthropic:claude-opus-4 (global)\n");
    expect(settingChanged(setting(undefined))).toBe("Cleared temperature for anthropic:opus (character)\n");
    expect(settingChanged(setting({ sort: "price" }))).toBe("temperature = {\"sort\":\"price\"} for anthropic:opus (character)\n");
  });
});

describe("a model or reasoning effort for one thread", () => {
  test("a model used in a named thread is pinned to that thread", async () => {
    const pinned = answering(() => threads({ chat_model: "openrouter:glm" }));
    expect((await pinned.run(["--thread", "lighthouse", "model", "use", "openrouter:glm"])).stdout).toBe("Set thread lighthouse model to openrouter:glm\n");
    expect((await pinned.run(["--thread", "lighthouse", "model", "use", "openrouter:glm", "--effort", "low"])).stdout).toBe("Set thread lighthouse model to openrouter:glm · low\n");
    const unpinned = answering(() => threads({ chat_model: null }));
    expect((await unpinned.run(["--thread", "lighthouse", "model", "reset"])).stdout).toBe("Reset thread lighthouse to character default model\n");
    expect(JSON.parse((await unpinned.run(["--thread", "lighthouse", "model", "reset", "--json"])).stdout)).toEqual(threads({ chat_model: null }));
    const missing = answering(() => ({ character: "ada", current: "main", threads: [] }));
    expect((await missing.run(["-t", "story", "model", "use", "haiku"])).stdout).toBe("Reset thread story to character default model\n");
  });

  test("a reasoning effort set in a named thread is kept for that thread", async () => {
    const kept = answering(() => threads({ reasoning_effort: "high" }));
    expect((await kept.run(["--thread", "lighthouse", "model", "setting", "reasoning_effort", "high"])).stdout).toBe("Set thread lighthouse reasoning effort to high\n");
    const cleared = answering(() => threads({ reasoning_effort: null }));
    expect((await cleared.run(["--thread", "lighthouse", "model", "setting", "reasoning_effort", "--reset"])).stdout).toBe("Reset thread lighthouse to default reasoning effort\n");
    expect(JSON.parse((await cleared.run(["--thread", "lighthouse", "model", "setting", "reasoning_effort", "low", "--json"])).stdout)).toEqual(threads({ reasoning_effort: null }));
  });
});
