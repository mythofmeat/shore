import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { ConfigError, loadCharacterConfig, loadConfig, parentOf, parseConfigTable, type ConfigWarn } from "../src/config/loader.ts";
import { testTmp } from "./support/tmp.ts";

const DIRS = { config: "/nowhere/config", data: "/nowhere/data", cache: "/nowhere/cache", runtime: "/nowhere/runtime" };

function configError(run: () => unknown): ConfigError {
  try {
    run();
  } catch (error) {
    if (error instanceof ConfigError) return error;
    throw error;
  }
  throw new Error("the config loaded");
}

function warningsOf(table: Record<string, unknown>): [string, (readonly [string, string])[]][] {
  const warned: [string, (readonly [string, string])[]][] = [];
  const onWarn: ConfigWarn = (message, fields) => { warned.push([message, [...fields]]); };
  parseConfigTable(table, DIRS, onWarn);
  return warned;
}

const refusalOf = (table: Record<string, unknown>): string => {
  try {
    parseConfigTable(table, DIRS, () => {});
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "accepted";
};

async function configDir(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(testTmp("shore-config-loader-"));
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), text);
  }
  return root;
}

const load = (root: string) => loadConfig(join(root, "config.toml"), { env: { SHORE_CONFIG_DIR: root }, onWarn: () => {} });

describe("a config that won't load", () => {
  test("says which file it couldn't read or parse and why, and is shown as a ConfigError", async () => {
    const unreadable = await configDir({});
    await mkdir(join(unreadable, "config.toml"));
    const conf = await configDir({ "config.toml": "", "conf.d": "" });
    const broken = await configDir({ "config.toml": "[chat\n" });
    const include = await configDir({ "config.toml": 'include = ["extra.toml"]\n', "extra.toml": "[chat\n" });
    const confD = await configDir({ "config.toml": "", "conf.d/a.toml": "[chat\n" });
    const parse = "TOML Parse error: Expected ']' to close a table header but found (0x0A)";

    const read = configError(() => load(unreadable));
    expect([read.kind, read.path, read.display.startsWith(`failed to read ${join(unreadable, "config.toml")}: EISDIR`)]).toEqual(["read_file", join(unreadable, "config.toml"), true]);
    const dir = configError(() => load(conf));
    expect([dir.kind, dir.path, dir.display.startsWith(`failed to read ${join(conf, "conf.d")}: ENOTDIR`)]).toEqual(["read_file", join(conf, "conf.d"), true]);
    expect([broken, include, confD].map((root) => configError(() => load(root))).map((error) => [error.kind, error.display])).toEqual([
      ["parse_app", `failed to parse config.toml: ${parse}`],
      ["parse_include", `failed to parse include file ${join(include, "extra.toml")}: ${parse}`],
      ["conf_d", `failed to parse conf.d file ${join(confD, "conf.d", "a.toml")}: ${parse}`],
    ]);
    expect(String(configError(() => load(broken)))).toBe(`ConfigError: ${parse}`);
  });

  test("a model table, a provider table or a setting that can't work says which it is", async () => {
    const shown = (run: () => unknown) => configError(run).display;
    const root = await configDir({ "config.toml": '[providers.x]\napi_key_env = "X_KEY"\n', "characters/ada/config.toml": '[[providers.x.keys]]\nname = "work"\n' });
    expect([
      shown(() => parseConfigTable({ chat: { "anthropic:": {} } }, DIRS, () => {})),
      shown(() => loadCharacterConfig(load(root), "ada", () => {})),
      shown(() => parseConfigTable({ usage: { timezone: "mars" } }, DIRS, () => {})),
    ]).toEqual([
      "failed to parse model catalog: failed to parse model entry [chat.anthropic.]: expected a provider:model_id settings table",
      "failed to parse provider registry: [providers.x] declares both `api_key_env` and explicit `[[keys]]`; use one form per provider",
      'validation error: usage.timezone must be "local" or "utc", got "mars"',
    ]);
  });
});

describe("the files a config is read from", () => {
  test("conf.d adds the files whose names end in .toml, in name order, and passes over a file named only .toml or toml", async () => {
    const root = await configDir({
      "config.toml": "",
      "conf.d/b.toml": '[chat]\ndisplay_name = "B"\n',
      "conf.d/a.toml": '[chat]\ndisplay_name = "A"\nuser_timestamps = "never"\n',
      "conf.d/.hidden.toml": "[compaction]\nmin_turns = 5\n",
      "conf.d/.toml": "[chat\n",
      "conf.d/toml": "[chat\n",
      "conf.d/notes.txt": "[chat\n",
    });
    const loaded = load(root);
    expect([loaded.app.chat.display_name, loaded.app.chat.user_timestamps, loaded.app.compaction.min_turns, loaded.files]).toEqual([
      "B", "never", 5, ["config.toml", "conf.d/.hidden.toml", "conf.d/a.toml", "conf.d/b.toml"].map((path) => join(root, path)),
    ]);
  });

  test("a config named by its path makes its own folder the config folder, and without one config.toml is read from the config folder", async () => {
    const root = await configDir({ "config.toml": '[chat]\ndisplay_name = "Mara"\n' });
    const named = loadConfig(join(root, "config.toml"), { env: { SHORE_CONFIG_DIR: join(root, "elsewhere") }, onWarn: () => {} });
    const found = loadConfig(undefined, { env: { SHORE_CONFIG_DIR: root }, onWarn: () => {} });
    expect([named.dirs.config, found.dirs.config, found.app.chat.display_name, found.files]).toEqual([root, root, "Mara", [join(root, "config.toml")]]);
  });

  test("a character's own config that won't load names its file", async () => {
    const root = await configDir({ "config.toml": "", "characters/ada/config.toml": '[tools]\nmax_result_chars = "lots"\n' });
    expect(configError(() => loadCharacterConfig(load(root), "ada", () => {})).message).toBe(
      `${join(root, "characters", "ada", "config.toml")}: tools.max_result_chars: invalid type: string "lots", expected integer`,
    );
  });

  test("the folder a config file is in is the path up to its last slash, past any slashes at the end", () => {
    const cases: [string, string][] = [
      ["/etc/shore/config.toml", "/etc/shore"],
      ["/etc/shore//", "/etc"],
      ["/config.toml", "/"],
      ["config.toml", ""],
      ["shore/config.toml", "shore"],
      ["/", "."],
      ["//", "."],
    ];
    expect(cases.map(([path]) => parentOf(path))).toEqual(cases.map(([, parent]) => parent));
  });
});

describe("the models a config names", () => {
  const providers = { anthropic: { api_key_env: "K" }, moonshotai: { api_key_env: "K", enabled: false }, x: { api_key_env: "K" } };
  const notFound = (name: string) =>
    `configured default model "${name}" was not found in the static catalog and is not in provider:model_id form; ` +
    "the daemon will attempt runtime resolution and per-character preferences can override this without editing config";

  test("a default model is warned about unless the catalog has it or it names a provider that is on, and the warning says what is wrong", () => {
    expect(warningsOf({ providers, chat: { model: "anthropic:claude-x" }, triggers: { model: "moonshotai:kimi" }, subagents: { model: "ghost:m" } })).toEqual([
      [
        "configured default model references a disabled provider; a disabled provider is unreferenceable, but per-character preferences can override at runtime",
        [["field", "triggers.model"], ["name", "moonshotai:kimi"], ["provider", "moonshotai"]],
      ],
      [
        'configured default model references provider "ghost" which is not configured under [providers.ghost]',
        [["field", "subagents.model"], ["name", "ghost:m"], ["provider", "ghost"]],
      ],
    ]);
    expect(warningsOf({ providers, chat: { model: "anthropic:", "moonshotai:static": {} }, triggers: { model: ":claude-x" }, subagents: { model: "static" } })).toEqual([
      [notFound("anthropic:"), [["field", "chat.model"], ["name", "anthropic:"]]],
      [notFound(":claude-x"), [["field", "triggers.model"], ["name", ":claude-x"]]],
    ]);
  });

  test("a sub-agent that is on must name a model the catalog has or a provider:model_id of a provider that is on", () => {
    const scout = (model: string) => ({ chat: { "openai:gpt-x": {} }, providers, subagents: { enabled: ["scout"], scout: { description: "d", prompt: "p", model } } });
    const refused = (model: string) =>
      `subagents.scout resolves to model "${model}", which is not in the static catalog and is not a \`provider:model_id\` ref to an enabled provider; ask_scout would fail on first use`;
    expect(["openai:gpt-x", "gpt-x", "anthropic:claude-x", "x:m", "anthropic:", ":claude-x", "claude-x", "moonshotai:kimi", "ghost:m"].map((model) => refusalOf(scout(model)))).toEqual([
      "accepted", "accepted", "accepted", "accepted", refused("anthropic:"), refused(":claude-x"), refused("claude-x"), refused("moonshotai:kimi"), refused("ghost:m"),
    ]);
  });
});

describe("a budget", () => {
  const refusal = (budget: Record<string, unknown>) => refusalOf({ budgets: [{ cost_usd: 1, ...budget }] });

  test("resets at an hour from 0 to 23 and on a day of the month from 1 to 31", () => {
    expect([
      refusal({ reset_hour: 23 }), refusal({ reset_hour: 0 }), refusal({ period: "month", reset_day_of_month: 1 }), refusal({ period: "month", reset_day_of_month: 31 }),
      refusal({ period: "month", reset_day_of_month: 0 }),
    ]).toEqual(["accepted", "accepted", "accepted", "accepted", "budgets.0.reset_day_of_month must be 1-31, got 0"]);
  });

  test("with no name is called budget and its place in the list, counting from 1", () => {
    expect([
      refusalOf({ budgets: [{ cost_usd: 1 }, { cost_usd: 1, name: "budget 1" }] }),
      refusalOf({ budgets: [{ cost_usd: 1 }, { cost_usd: 1 }, { cost_usd: 1, name: "budget 2" }] }),
      refusalOf({ budgets: [{ cost_usd: 1 }, { cost_usd: 1, name: "budget 2" }] }),
    ]).toEqual(['usage budget name "budget 1" is duplicated', 'usage budget name "budget 2" is duplicated', "accepted"]);
  });

  test("paced by a shorter period is accepted, and one paced by its own period or a longer one is refused", () => {
    expect([
      refusal({ period: "week", pace_period: "day", pace_action: "block", pace_warn_fractions: [0.5], pace_warn_action: "warn" }),
      refusal({ period: "day", pace_period: "week" }),
    ]).toEqual(["accepted", 'budgets.0.pace_period = "week" must be shorter than period = "day"']);
  });
});
