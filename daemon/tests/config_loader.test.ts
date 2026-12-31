import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { ConfigError, loadCharacterConfig, loadConfig, parentOf, parseConfigTable, type ConfigWarn, type LoadedConfig } from "../src/config/loader.ts";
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
      "conf.d/.hidden.toml": "[compaction]\nkeep_recent_turns = 5\n",
      "conf.d/.toml": "[chat\n",
      "conf.d/toml": "[chat\n",
      "conf.d/notes.txt": "[chat\n",
    });
    const loaded = load(root);
    expect([loaded.app.chat.display_name, loaded.app.chat.user_timestamps, loaded.app.compaction.keep_recent_turns, loaded.files]).toEqual([
      "B", "never", 5, ["config.toml", "conf.d/.hidden.toml", "conf.d/a.toml", "conf.d/b.toml"].map((path) => join(root, path)),
    ]);
  });

  test("of two files that set the same thing the later wins: an included file over config.toml, conf.d over an included file, and a character's own config over them all", async () => {
    const model = (name: string) => `[chat]\nmodel = "anthropic:${name}"\n`;
    const files = {
      "config.toml": `include = ["extra.toml"]\n${model("main")}`,
      "extra.toml": model("included"),
      "conf.d/10-models.toml": model("conf.d"),
      "conf.d/20-models.toml": model("later in conf.d"),
      "characters/ada/config.toml": model("ada's own"),
    };
    const used: (string | undefined)[] = [];
    for (const count of [1, 2, 3, 4, 5]) {
      const root = await configDir({ "characters/ada/workspace/SOUL.md": "Ada", ...Object.fromEntries(Object.entries(files).slice(0, count)) });
      used.push((loadCharacterConfig(load(root), "ada", () => {}) ?? load(root)).app.chat.model);
    }
    expect(used).toEqual(["main", "included", "conf.d", "later in conf.d", "ada's own"].map((name) => `anthropic:${name}`));
  });

  test("a config named by its path makes its own folder the config folder, and without one config.toml is read from the config folder", async () => {
    const root = await configDir({ "config.toml": '[chat]\ndisplay_name = "Mara"\n' });
    const named = loadConfig(join(root, "config.toml"), { env: { SHORE_CONFIG_DIR: join(root, "elsewhere") }, onWarn: () => {} });
    const found = loadConfig(undefined, { env: { SHORE_CONFIG_DIR: root }, onWarn: () => {} });
    expect([named.dirs.config, found.dirs.config, found.app.chat.display_name, found.files]).toEqual([root, root, "Mara", [join(root, "config.toml")]]);
  });

  test("a prompt file or a text's file is found from the folder of the config that names it, and one named by its full path is left alone", async () => {
    const parts = 'prompt = [{ file = "prompts/a.md", model = "opus" }, { file = "../b.md" }, { file = "/srv/c.md" }, { workspace = "SOUL.md" }, { shore = "reminders" }]\n';
    const texts = '[texts]\nprompt_changes = "changes.md"\ntool_read = "/srv/read.md"\nregenerate = false\n';
    const root = await configDir({
      "main/config.toml": parts + texts,
      "drop/config.toml": 'prompt = [{ file = "main.md" }]\n[texts]\nprompt_changes = "main.md"\n',
      "drop/conf.d/a.toml": parts + texts,
      "included/config.toml": 'include = ["more/extra.toml", "beside.toml"]\n',
      "included/more/extra.toml": parts,
      "included/beside.toml": '[texts]\nprompt_changes = "changes.md"\n',
      "own/config.toml": 'prompt = [{ file = "main.md" }]\n[texts]\nprompt_changes = "main.md"\nregenerate = "again.md"\n',
      "own/characters/ada/config.toml": 'prompt = [{ file = "ada.md" }]\n[texts]\nprompt_changes = "changes.md"\n',
      "own/characters/bo/config.toml": '[chat]\ndisplay_name = "Mara"\n',
    });
    const paths = (loaded: LoadedConfig | undefined): unknown[] => [loaded?.app.prompt, loaded?.app.texts];
    const rest = [{ file: "/srv/c.md" }, { workspace: "SOUL.md" }, { shore: "reminders" }];
    const own = load(join(root, "own"));

    expect(paths(load(join(root, "main")))).toEqual([
      [{ file: "prompts/a.md", model: "opus" }, { file: "../b.md" }, ...rest], { prompt_changes: "changes.md", tool_read: "/srv/read.md", regenerate: false },
    ]);
    expect(paths(load(join(root, "drop")))).toEqual([
      [{ file: join(root, "drop/conf.d/prompts/a.md"), model: "opus" }, { file: join(root, "drop/b.md") }, ...rest],
      { prompt_changes: join(root, "drop/conf.d/changes.md"), tool_read: "/srv/read.md", regenerate: false },
    ]);
    expect(paths(load(join(root, "included")))).toEqual([
      [{ file: join(root, "included/more/prompts/a.md"), model: "opus" }, { file: join(root, "included/b.md") }, ...rest], { prompt_changes: join(root, "included/changes.md") },
    ]);
    expect(paths(loadCharacterConfig(own, "ada", () => {}))).toEqual([
      [{ file: join(root, "own/characters/ada/ada.md") }], { prompt_changes: join(root, "own/characters/ada/changes.md"), regenerate: "again.md" },
    ]);
    expect(paths(loadCharacterConfig(own, "bo", () => {}))).toEqual([[{ file: "main.md" }], { prompt_changes: "main.md", regenerate: "again.md" }]);
    expect(paths(own)).toEqual([[{ file: "main.md" }], { prompt_changes: "main.md", regenerate: "again.md" }]);
  });

  test("a character's own config that won't load names its file", async () => {
    const root = await configDir({ "config.toml": "", "characters/ada/config.toml": '[tools]\nmax_result_chars = "lots"\n' });
    expect(configError(() => loadCharacterConfig(load(root), "ada", () => {})).message).toBe(
      `${join(root, "characters", "ada", "config.toml")}: tools.max_result_chars: invalid type: string "lots", expected integer`,
    );
  });

  test("a character's own config that sets what only the main config can is loaded, with a warning that names each such setting and says it does nothing there", async () => {
    const root = await configDir({
      "config.toml": '[providers.claude_agent]\ndiscover = true\n[providers.x]\nsdk = "openai"\napi_key_env = "X_KEY"\n',
      "characters/ada/config.toml": '[daemon]\ncache_forensics = true\n[daemon.web]\nbind_addr = "127.0.0.1:1"\n[providers.claude_agent]\n[[providers.claude_agent.keys]]\nname = "work"\n[mcp.notes]\ncommand = "notes"\n[notifications]\nvia = "notify_send"\n',
      "characters/bo/config.toml": '[mcp.notes]\ncommand = "notes"\n[notifications]\nvia = "notify_send"\n[providers.x]\napi_key_env = "BO_KEY"\n',
      "characters/cy/config.toml": '[daemon.web]\nenabled = false\n',
    });
    const warned: string[] = [];
    const loaded = (name: string) => loadCharacterConfig(load(root), name, (message) => { warned.push(message); });
    const file = (name: string) => join(root, "characters", name, "config.toml");
    const [ada, bo, cy] = [loaded("ada"), loaded("bo"), loaded("cy")];
    expect([ada?.mainOnly, bo?.mainOnly, cy?.mainOnly]).toEqual([
      { file: file("ada"), keys: ["daemon.cache_forensics", "daemon.web.bind_addr", "providers.claude_agent.keys"] },
      undefined,
      { file: file("cy"), keys: ["daemon.web.enabled"] },
    ]);
    expect(warned).toEqual([
      `${file("ada")} sets daemon.cache_forensics, daemon.web.bind_addr, providers.claude_agent.keys, which only the main config.toml can set, so there they do nothing`,
      `${file("cy")} sets daemon.web.enabled, which only the main config.toml can set, so there it does nothing`,
    ]);
    expect([ada?.app.mcp.has("notes"), ada?.app.notifications.via, bo?.app.mcp.has("notes")]).toEqual([true, "notify_send", true]);
    expect([ada?.app.daemon, cy?.app.daemon]).toEqual([load(root).app.daemon, load(root).app.daemon]);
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
    expect(warningsOf({ providers, chat: { model: "ghost:m" } })).toEqual([
      [
        'configured default model references provider "ghost" which is not configured under [providers.ghost]',
        [["field", "chat.model"], ["name", "ghost:m"], ["provider", "ghost"]],
      ],
    ]);
    expect(warningsOf({ providers, chat: { model: "moonshotai:kimi" } })).toEqual([
      [
        "configured default model references a disabled provider; a disabled provider is unreferenceable, but per-character preferences can override at runtime",
        [["field", "chat.model"], ["name", "moonshotai:kimi"], ["provider", "moonshotai"]],
      ],
    ]);
    expect([warningsOf({ providers, chat: { model: "anthropic:" } }), warningsOf({ providers, chat: { model: ":claude-x" } })]).toEqual([
      [[notFound("anthropic:"), [["field", "chat.model"], ["name", "anthropic:"]]]],
      [[notFound(":claude-x"), [["field", "chat.model"], ["name", ":claude-x"]]]],
    ]);
    expect([warningsOf({ providers, chat: { model: "anthropic:claude-x" } }), warningsOf({ providers, chat: { model: "static", "moonshotai:static": {} } })]).toEqual([[], []]);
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
