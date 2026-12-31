import { describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTomlArrayTableValue, setTomlValue, TomlEditError } from "../src/config/toml_edit.ts";
import { clearConfigKey, commitConfigEdits, config, type ConfigContext, type ConfigRuntime } from "../src/commands/config.ts";
import { loadCharacterConfig, loadConfig, type LoadedConfig } from "../src/config/loader.ts";
import { configSchema } from "../src/config/schema.ts";
import { parseConfigPath } from "../src/config/surface.ts";
import { shoreLog } from "../src/log.ts";
import { required } from "../src/util/required.ts";
import { setTestEnv } from "./support/env.ts";
import { testTmp } from "./support/tmp.ts";

const runtime = (): ConfigRuntime => ({
  adoptGlobalConfig: () => {},
  notifyPromptSnapshotRefreshed: () => {},
});

function refusalOf(edit: () => unknown): Error {
  try {
    edit();
  } catch (error) {
    if (error instanceof Error) return error;
    throw error;
  }
  throw new Error("the edit was accepted");
}

async function world(
  toml: string,
  extra: [path: string, text: string][] = [],
): Promise<ConfigContext> {
  const root = await mkdtemp(testTmp("shore-schema-"));
  const configPath = join(root, "config", "config.toml");
  await mkdir(dirname(configPath), { recursive: true });
  await writeFile(configPath, toml);
  for (const [path, text] of extra) {
    const target = join(root, "config", path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, text);
  }
  const env = {
    XDG_CONFIG_HOME: root,
    XDG_DATA_HOME: join(root, "data-home"),
    XDG_CACHE_HOME: join(root, "cache-home"),
    XDG_RUNTIME_DIR: join(root, "run-home"),
  };
  const loaded = loadConfig(configPath, { env, onWarn: () => {} });
  await mkdir(loaded.dirs.data, { recursive: true });
  return {
    config: loaded,
    configPath,
    characterName: "mid",
    activeModel: undefined,
    runtime: runtime(),
    env,
  };
}

describe("setTomlValue", () => {
  const SRC = `# top comment

[defaults]
# which model
model = "one"
stream = true

[tools]
enabled_tools = [
  "read",
]
`;

  test("replaces a value and leaves every other byte alone", () => {
    const out = setTomlValue(SRC, ["defaults", "model"], '"two"');
    expect(out.action).toBe("replaced");
    expect(out.text).toBe(SRC.replace('model = "one"', 'model = "two"'));
  });

  test("replaces a value and keeps the comment behind it and the spacing around it", () => {
    const set = (line: string, literal: string) => setTomlValue(`[chat]\n${line}\nstream = true\n`, ["chat", "it"], literal).text.split("\n")[1];
    expect(set("it = 2 # the network is slow", "5")).toBe("it = 5 # the network is slow");
    expect(set("  it   =   2\t# slow\r", "5")).toBe("  it   =   5\t# slow\r");
    expect(set('it="a # b"# c', '"d"')).toBe('it="d"# c');
    expect(set('it = [\n  "a", # first\n  "b",\n] # both', '["c"]')).toBe('it = ["c"] # both');
    expect(set("it = 2", "5")).toBe("it = 5");
    expect(setTomlArrayTableValue("[[a.keys]]\nname = 'x'  # mine\n", ["a", "keys"], 0, "name", '"y"')).toBe('[[a.keys]]\nname = "y"  # mine\n');
  });

  test("collapses a multi line array onto one line", () => {
    const out = setTomlValue(SRC, ["tools", "enabled_tools"], '["read", "edit"]');
    expect(out.text).toContain('enabled_tools = ["read", "edit"]');
    expect(out.text).not.toContain('  "read",');
    expect(Bun.TOML.parse(out.text)).toMatchObject({
      tools: { enabled_tools: ["read", "edit"] },
    });
  });

  test("adds a missing key into an existing section", () => {
    const out = setTomlValue(SRC, ["defaults", "display_name"], '"Ellie"');
    expect(out.action).toBe("added-to-section");
    expect(out.text).toContain("# top comment");
    expect(Bun.TOML.parse(out.text)).toMatchObject({
      defaults: { model: "one", display_name: "Ellie" },
    });
  });

  test("appends a section that does not exist yet", () => {
    const out = setTomlValue(SRC, ["cache", "forensics"], "true");
    expect(out.action).toBe("added-section");
    expect(out.text.startsWith(SRC)).toBe(true);
    expect(Bun.TOML.parse(out.text)).toMatchObject({ cache: { forensics: true } });
  });

  test("writes into an empty file", () => {
    const out = setTomlValue("", ["defaults", "stream"], "false");
    expect(Bun.TOML.parse(out.text)).toEqual({ defaults: { stream: false } });
  });

  test("honours a dotted key already written at the top level", () => {
    const dotted = 'chat.model = "one"\n';
    const out = setTomlValue(dotted, ["chat", "model"], '"two"');
    expect(out.action).toBe("replaced");
    expect(out.text).toBe('chat.model = "two"\n');
  });

  test("refuses to reach inside an inline table", () => {
    const inline = '[defaults]\nbackground = { model = "one" }\n';
    expect(() => setTomlValue(inline, ["defaults", "background", "model"], '"two"')).toThrow(
      TomlEditError,
    );
  });

  test("a value containing a bracket does not confuse the scanner", () => {
    const tricky = '[mcp.house]\nurl = "notify [shore] #1"\n';
    const out = setTomlValue(tricky, ["mcp", "house", "url"], '"hi"');
    expect(out.action).toBe("replaced");
    expect(Bun.TOML.parse(out.text)).toMatchObject({
      mcp: { house: { url: "hi" } },
    });
  });
});

describe("config set on disk", () => {
  test("rolls the file back when the result would not load", async () => {
    const ctx = await world('[images]\nmax_bytes = 2000000\n');
    const before = await readFile(ctx.configPath, "utf8");
    expect(() => config(ctx, { key: "images.max_bytes", value: "0" })).toThrow(
      /was rejected/,
    );
    expect(await readFile(ctx.configPath, "utf8")).toBe(before);
  });

  test("writes to the conf.d file that already owns the key", async () => {
    const ctx = await world("[wakes]\nenabled = true\n", [
      ["conf.d/10-local.toml", "# local\n[wakes]\nenabled = false\n"],
    ]);
    const confd = join(ctx.config.dirs.config, "conf.d", "10-local.toml");

    const result = config(ctx, { key: "wakes.enabled", value: "true" }) as { file: string };

    expect(result.file, "conf.d wins the merge, so that is the file worth editing").toBe(confd);
    expect(await readFile(confd, "utf8")).toBe("# local\n[wakes]\nenabled = true\n");
    expect(await readFile(ctx.configPath, "utf8")).toBe("[wakes]\nenabled = true\n");
  });

  test("writes to the character's own config when that sets the key as well", async () => {
    const ctx = await world("[chat]\nmax_retries = 2\n", [["characters/ada/config.toml", "# ada's\n[chat]\nmax_retries = 3\n"]]);
    const own = join(ctx.config.dirs.config, "characters", "ada", "config.toml");
    const ada = { ...ctx, characterName: "ada", config: required(loadCharacterConfig(ctx.config, "ada", () => {})) };
    expect(config(ada, { key: "chat.max_retries", value: "5" })).toMatchObject({ file: own });
    expect(await readFile(own, "utf8")).toBe("# ada's\n[chat]\nmax_retries = 5\n");
    expect(await readFile(ctx.configPath, "utf8")).toBe("[chat]\nmax_retries = 2\n");
  });

  test("a change to a setting of the daemon itself says that it needs a restart, and one the daemon uses at once doesn't", async () => {
    const ctx = await world("");
    expect(config(ctx, { key: "daemon.web.max_connections", value: "32" })).toMatchObject({ value: 32, restart_required: ["[daemon]"] });
    expect(await readFile(ctx.configPath, "utf8")).toContain("max_connections = 32");
    expect(config(await world(""), { key: "tools.max_result_chars", value: "20000" })).toMatchObject({ value: 20_000, restart_required: [] });
  });

  test("an accepted change is adopted by the running daemon, environment file included", async () => {
    const ctx = await world("[compaction]\nkeep_recent_turns = 2\n");
    const adopted: LoadedConfig[] = [];
    ctx.runtime = { ...runtime(), adoptGlobalConfig: (fresh) => { adopted.push(fresh); } };
    setTestEnv("SHORE_ADOPTED_BY_SET", "before");
    await writeFile(join(dirname(ctx.configPath), ".env"), "SHORE_ADOPTED_BY_SET=from-dotenv\n");
    config(ctx, { key: "compaction.keep_recent_turns", value: "3" });
    expect(adopted).toHaveLength(1);
    expect(ctx.config).toBe(adopted[0] as LoadedConfig);
    expect(config(ctx, { key: "compaction.keep_recent_turns" })).toMatchObject({ config: 3 });
    expect(process.env["SHORE_ADOPTED_BY_SET"]).toBe("from-dotenv");
  });

  test("a refused change names the key and value but never a secret's value, and leaves the file as it was", async () => {
    const ctx = await world('[mcp.search]\ncommand = "tavily"\n\n[mcp.search.env]\nREGION = "eu"\n', [["conf.d/10-local.toml", "[tools]\nmax_result_chars = 10\n"]]);
    await writeFile(join(ctx.config.dirs.config, "conf.d", "10-local.toml"), "[tools\n");
    const before = await readFile(ctx.configPath, "utf8");
    const secret = refusalOf(() => config(ctx, { key: "mcp.search.env.REGION", value: "my-private-region" }));
    expect(secret.message.startsWith("mcp.search.env.REGION = <redacted> was rejected: ")).toBe(true);
    expect(secret.message).not.toContain("my-private-region");
    const plain = refusalOf(() => config(ctx, { key: "wakes.check_time_limit", value: "6h" }));
    expect(plain.message.startsWith('wakes.check_time_limit = "6h" was rejected: ')).toBe(true);
    expect(await readFile(ctx.configPath, "utf8")).toBe(before);
  });

  test("a refused change to a config file that didn't exist removes the file again", async () => {
    const ctx = await world("", [["conf.d/10-local.toml", "[tools]\nmax_result_chars = 10\n"]]);
    await writeFile(join(ctx.config.dirs.config, "conf.d", "10-local.toml"), "[tools\n");
    await rm(ctx.configPath);
    expect(refusalOf(() => config(ctx, { key: "wakes.check_time_limit", value: "6h" })).message).toContain("was rejected");
    expect(await Bun.file(ctx.configPath).exists()).toBe(false);
  });

  test("a config file that can't be read is reported rather than overwritten", async () => {
    const ctx = await world("[wakes]\nenabled = true\n");
    await rm(ctx.configPath);
    await mkdir(ctx.configPath);
    expect(refusalOf(() => config(ctx, { key: "wakes.enabled", value: "false" })).message).toStartWith(`failed to read ${ctx.configPath}: `);
  });

  test("setting the default model points out a character whose own model still wins", async () => {
    const ctx = await world('[providers.anthropic]\napi_key_env = "ANTHROPIC_API_KEY"\n\n[chat]\nmodel = "anthropic:claude-one"\n');
    ctx.activeModel = "anthropic:claude-two";
    expect(config(ctx, { key: "chat.model", value: "anthropic:claude-one" })).toMatchObject({ masked_by_preference: "anthropic:claude-two" });
    expect(config(ctx, { key: "chat.model", value: "anthropic:claude-two" })).toMatchObject({ masked_by_preference: null });
    ctx.activeModel = undefined;
    expect(config(ctx, { key: "chat.model", value: "anthropic:claude-one" })).toMatchObject({ masked_by_preference: null });
    ctx.activeModel = "anthropic:claude-two";
    expect(config(ctx, { key: "wakes.check_time_limit", value: "6h" })).toMatchObject({ masked_by_preference: null });
  });

  test("clearing a key removes it from the file that holds it and says when there was nothing to clear", async () => {
    const ctx = await world("[wakes]\ncheck_time_limit = \"6h\"\n");
    expect(clearConfigKey(ctx, "wakes.check_time_limit")).toMatchObject({ set: "wakes.check_time_limit", action: "removed" });
    expect(await readFile(ctx.configPath, "utf8")).toBe("[wakes]\n");
    expect(clearConfigKey(ctx, " wakes . check_time_limit ")).toMatchObject({ set: "wakes.check_time_limit", action: "absent" });
  });

  test("reading a key walks into tables and reports a key that isn't there", async () => {
    const ctx = await world("[wakes]\ncheck_time_limit = \"6h\"\n");
    expect(config(ctx, { key: "wakes.check_time_limit" })).toMatchObject({ key: "wakes.check_time_limit", config: "6h" });
    for (const key of ["compaction.nope", "wakes.check_time_limit.deeper", "wakes.check_time_limit.deeper.still"]) {
      expect(refusalOf(() => config(ctx, { key })).message).toBe(`Config section not found: ${key}`);
    }
  });

  test("several files change together or not at all", async () => {
    const ctx = await world("[wakes]\nenabled = true\n", [["conf.d/10-local.toml", "[tools]\nmax_result_chars = 10\n"]]);
    const confd = join(ctx.config.dirs.config, "conf.d", "10-local.toml");
    const mainBefore = await readFile(ctx.configPath, "utf8");
    const confdBefore = await readFile(confd, "utf8");
    const rejected = refusalOf(() => commitConfigEdits(ctx, [
      { file: ctx.configPath, edit: (text) => text.replace("true", "false") },
      { file: confd, edit: (text) => text.replace("10", "\"ten\"") },
    ], "the pair"));
    expect(rejected.message).toStartWith("the pair was rejected: ");
    expect(await readFile(ctx.configPath, "utf8")).toBe(mainBefore);
    expect(await readFile(confd, "utf8")).toBe(confdBefore);

    const unreadable = join(ctx.config.dirs.config, "a-directory");
    await mkdir(unreadable);
    expect(refusalOf(() => commitConfigEdits(ctx, [{ file: unreadable, edit: () => "x = 1\n" }], "the read")).message).toStartWith(`failed to read ${unreadable}: `);

    const toml = refusalOf(() => commitConfigEdits(ctx, [{ file: ctx.configPath, edit: () => { throw new TomlEditError("can't edit that"); } }], "the edit"));
    expect(toml).toMatchObject({ code: "invalid_request", message: "can't edit that" });

    const kept = commitConfigEdits(ctx, [
      { file: ctx.configPath, edit: (text) => text },
      { file: confd, edit: (text) => text.replace("10", "12") },
    ], "the change");
    expect(kept.fresh.app.tools.max_result_chars).toBe(12);
    expect(ctx.config).toBe(kept.fresh);
  });

  test.skipIf(process.getuid?.() === 0)("a write that fails part way puts back the files already written", async () => {
    const ctx = await world("[wakes]\nenabled = true\n", [["conf.d/10-local.toml", "[tools]\nmax_result_chars = 10\n"]]);
    const confd = join(ctx.config.dirs.config, "conf.d", "10-local.toml");
    const newFile = join(ctx.config.dirs.config, "conf.d", "20-new.toml");
    const locked = join(ctx.config.dirs.config, "locked");
    await mkdir(locked);
    await chmod(locked, 0o555);
    const unwritable = join(locked, "30-new.toml");
    const failed = refusalOf(() => commitConfigEdits(ctx, [
      { file: confd, edit: (text) => text.replace("10", "11") },
      { file: newFile, edit: () => "[tools]\nmax_result_chars = 11\n" },
      { file: unwritable, edit: () => "x = 1\n" },
    ], "the write"));
    expect(failed.message).toStartWith(`failed to write ${unwritable}: `);
    expect(await Bun.file(newFile).exists()).toBe(false);
    expect(await readFile(confd, "utf8")).toBe("[tools]\nmax_result_chars = 10\n");
  });

  test("a value of the wrong kind, or for a key that doesn't exist or doesn't parse, is refused before the file is touched", async () => {
    const ctx = await world("[compaction]\nkeep_recent_turns = 2\n");
    const before = await readFile(ctx.configPath, "utf8");
    expect(refusalOf(() => config(ctx, { key: "compaction.keep_recent_turns", value: "many" }))).toMatchObject({ code: "invalid_request", message: 'compaction.keep_recent_turns: expected a whole number, got "many"' });
    expect(refusalOf(() => config(ctx, { key: "compaction.nope", value: "1" }))).toMatchObject({ code: "not_found", message: "Config section not found: compaction.nope" });
    expect(refusalOf(() => config(ctx, { key: 'compaction."open', value: "1" }))).toMatchObject({ code: "not_found", message: 'Config section not found: compaction."open' });
    expect(refusalOf(() => clearConfigKey(ctx, 'compaction."open'))).toMatchObject({ code: "not_found", message: 'Config section not found: compaction."open' });
    expect(await readFile(ctx.configPath, "utf8")).toBe(before);
  });

  test("a model name that names no model is refused before the file is touched, while lists and blanks go unchecked", async () => {
    const ctx = await world('[providers.anthropic]\napi_key_env = "ANTHROPIC_API_KEY"\n\n[chat."anthropic:claude-one"]\nmax_output_tokens = 100\n');
    const before = await readFile(ctx.configPath, "utf8");
    expect(refusalOf(() => config(ctx, { key: "chat.model", value: "nosuch:model" }))).toMatchObject({ code: "not_found", message: 'model "nosuch:model" not found in static catalog or discovered models' });
    expect(refusalOf(() => config(ctx, { key: "chat.model", value: " nosuch:model " }))).toMatchObject({ code: "not_found", message: 'model "nosuch:model" not found in static catalog or discovered models' });
    expect(await readFile(ctx.configPath, "utf8")).toBe(before);
    expect(config(ctx, { key: "chat.model", value: "claude-one" }), "a configured model may go by its bare name").toMatchObject({ value: "claude-one" });
    expect(config(ctx, { key: "tools.enabled", value: "read, nosuch" })).toMatchObject({ value: ["read", "nosuch"] });
    const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      expect(config(ctx, { key: "chat.model", value: " " }), "a blank isn't a name to look up, so only the loader judges it").toMatchObject({ value: " " });
      const lines = warned.mock.calls.map(([line]) => String(line));
      expect([lines.length, lines[0]?.includes('configured default model " " was not found in the static catalog')]).toEqual([1, true]);
    } finally {
      warned.mockRestore();
    }
  });

  test("an edit the TOML editor can't make is refused as an invalid request", async () => {
    const ctx = await world('[mcp.search]\ncommand = "tavily"\nenv = { REGION = "eu" }\n');
    const before = await readFile(ctx.configPath, "utf8");
    const refused = refusalOf(() => config(ctx, { key: "mcp.search.env.REGION", value: "us" }));
    expect(refused).toMatchObject({ code: "invalid_request", message: "`mcp.search.env.REGION` lives inside the value of `mcp.search.env` on line 3; edit that line by hand" });
    expect(await readFile(ctx.configPath, "utf8")).toBe(before);
  });

  test.skipIf(process.getuid?.() === 0)("a config file that can't be written is reported and left as it was", async () => {
    const ctx = await world("[wakes]\nenabled = true\n");
    const folder = dirname(ctx.configPath);
    await chmod(folder, 0o555);
    let refused: Error;
    try {
      refused = refusalOf(() => config(ctx, { key: "wakes.enabled", value: "false" }));
    } finally {
      await chmod(folder, 0o755);
    }
    expect(refused).toMatchObject({ code: "internal_error" });
    expect(refused.message).toStartWith(`failed to write ${ctx.configPath}: `);
    expect(await readFile(ctx.configPath, "utf8")).toBe("[wakes]\nenabled = true\n");
  });

  test("a rejected change that wrote one new file twice still removes it", async () => {
    const ctx = await world("[wakes]\nenabled = true\n");
    const fresh = join(ctx.config.dirs.config, "conf.d", "20-new.toml");
    const rejected = refusalOf(() => commitConfigEdits(ctx, [
      { file: fresh, edit: () => '[tools]\nmax_result_chars = "ten"\n' },
      { file: fresh, edit: () => '[tools]\nmax_result_chars = "eleven"\n' },
    ], "the pair"));
    expect(rejected).toMatchObject({ code: "invalid_request" });
    expect(rejected.message).toStartWith("the pair was rejected: ");
    expect(await Bun.file(fresh).exists()).toBe(false);
  });

  test("a rejected change that can't be taken back says the file still holds it", async () => {
    const ctx = await world("[wakes]\nenabled = true\n");
    const fresh = join(ctx.config.dirs.config, "conf.d", "20-new.toml");
    const removal = spyOn(fs, "rmSync").mockImplementation(() => {
      throw new Error("the disk went away");
    });
    let refused: Error;
    try {
      refused = refusalOf(() => commitConfigEdits(ctx, [{ file: fresh, edit: () => '[tools]\nmax_result_chars = "ten"\n' }], "the edit"));
    } finally {
      removal.mockRestore();
    }
    expect(refused).toMatchObject({ code: "internal_error", message: `Failed to restore ${fresh} after rejecting invalid edit: the disk went away` });
  });

  test("a key no file defines yet lands in the main config", async () => {
    const ctx = await world("[wakes]\nenabled = true\n", [
      ["conf.d/10-local.toml", "[tools]\nmax_result_chars = 10\n"],
    ]);
    const result = config(ctx, { key: "wakes.check_time_limit", value: "6h" }) as { file: string };
    expect(result.file).toBe(ctx.configPath);
    expect(await readFile(ctx.configPath, "utf8")).toContain('check_time_limit = "6h"');
  });
});

test("a setting is described by what its section says of it, a user by the section it runs things for, and one nothing describes by its name and section", () => {
  const entries = configSchema({ instancesAt: (path) => path === "mcp" ? ["weather"] : [] });
  const described = (key: string): string | undefined => entries.find((entry) => entry.key === key)?.description;
  expect(described("plan_limits.five_hour.limit_fraction")).toBe("Claude or agy plan usage fraction at which limit_action triggers (1.0 = 100%).");
  expect(described("tools.user")).toStartWith("Unix user for running character tools (`name`, `uid`, or `uid:gid`). ");
  expect(described("mcp.weather.user")).toBe("Unix user for running this stdio MCP server (`name`, `uid`, or `uid:gid`). Requires CAP_SETUID and CAP_SETGID. Defaults to the daemon user.");
  expect(described("images.read.tell_model")).toBe("Include a note with original/resized dimensions, format, and token cost when a workspace image is resized.");
  expect(described("chat.model")).toBe("Fallback chat model (`provider:model_id`), overridden by character, project, or thread selections.");
  expect(described("notifications.via")).toBe("Notification delivery backend besides browser pushes (`off` for none).");
  expect(described("usage.timezone")).toBe("Timezone used to bucket daily, weekly, and monthly usage (`local` or `utc`). Defaults to `local`.");
  expect(described('budgets."<index>".period')).toBe("period for budgets.");
  expect([described("notifications.push_every"), described("notifications.min_generation_duration"), described("wakes.wake_cooldown")]).toEqual([undefined, undefined, undefined]);
});

test("every setting the configuration page lists says what it does, and a server's, a provider's, a model's or a tool's says it whatever the one it belongs to is called", () => {
  const named: Record<string, string[]> = { chat: ["local:llama"], mcp: ["weather"], "mcp.weather.env": ["TOKEN"], providers: ["local"], tools: ["read"] };
  const entries = configSchema({ instancesAt: (path) => named[path] ?? ["one"] });
  const described = (key: string): string | undefined => entries.find((entry) => entry.key === key)?.description;
  const listed = entries.filter((entry) => entry.settable && !entry.key.includes("<"));
  const byName = (entry: { key: string }): string => { const path = parseConfigPath(entry.key); return `${(path.at(-1) ?? "").replaceAll("_", " ")} for ${path[0] ?? ""}.`; };
  expect(listed.length).toBeGreaterThan(350);
  expect(listed.filter((entry) => entry.description === byName(entry)).map((entry) => entry.key)).toEqual([]);
  expect(described("daemon.web.bind_addr")).toStartWith("Host and port for the HTTP/WebSocket server");
  expect([described("compaction.keep_recent_turns"), described('chat."local:llama".max_context_tokens'), described("providers.local.max_context_tokens")]).toEqual([
    "Default number of recent turns retained in context when compacting a thread; older turns move into an archived segment. Defaults to 2.",
    "Context window size in tokens.",
    "Context window size in tokens. Applies as the default for models under this provider.",
  ]);
  expect([described('chat."local:llama".sdk'), described("providers.local.sdk")]).toEqual([
    "Provider SDK: `anthropic`, `openai`, `openrouter`, `gemini`, `zai`, `deepseek`, `moonshot`, `claude_agent`, `nanogpt`, or `agy`.",
    "Provider SDK: `anthropic`, `openai`, `openrouter`, `gemini`, `zai`, `deepseek`, `moonshot`, `claude_agent`, `nanogpt`, or `agy`.",
  ]);
  expect([described("tools.timeout"), described("tools.read.timeout")]).toEqual([
    "Maximum runtime per tool call before termination (0 = unlimited). Defaults to 5m.",
    "Overrides `tools.timeout` for this tool.",
  ]);
  expect([described("mcp.weather.command"), described("mcp.weather.env.TOKEN")]).toEqual([
    "Executable to launch for a stdio MCP server.",
    "Environment variable passed to this stdio MCP server.",
  ]);
});

test("the prompt list and each kind of part are described as parts of the prompt", () => {
  const entries = configSchema({ instancesAt: () => [] });
  const described = (key: string): string | undefined => entries.find((entry) => entry.key === key)?.description;
  expect(described("prompt")).toStartWith("Ordered list of system prompt sections");
  expect(described('prompt."<index>".file')).toStartWith("Template file (`{{char}}`, `{{user}}`), relative to the config file that names it,");
  expect(described('prompt."<index>".workspace')).toStartWith("Workspace-relative file readable and editable by the character");
  expect(described('prompt."<index>".shore')).toStartWith("Built-in Shore section: `current_thread`");
  expect(described('prompt."<index>".model')).toStartWith("Regex matched against `provider:model_id`");
});

test("the schema lists each key once, in key order, with a table above each group of keys, and says which keys can be set, which may be left out and what unit a number is in", () => {
  const entries = configSchema({ instancesAt: () => [] });
  const keys = entries.map((entry) => entry.key);
  expect(keys).toEqual(keys.toSorted());
  expect([new Set(keys).size, keys.filter((key) => key === "").length]).toEqual([keys.length, 0]);
  const row = (key: string): unknown[] | undefined => {
    const found = entries.find((entry) => entry.key === key);
    return found === undefined ? undefined : [found.kind, found.settable, found.optional, "units" in found ? found.units : "none"];
  };
  expect(["providers", 'providers."<name>"', 'providers."<name>".keys', 'providers."<name>".keys."<index>"', "budgets", 'budgets."<index>"', "chat"].map(row)).toEqual([
    ["table", false, false, "none"], ["table", false, false, "none"], ["list", false, false, "none"], ["table", false, false, "none"],
    ["list", false, false, "none"], ["table", false, false, "none"], ["table", false, false, "none"],
  ]);
  expect(['providers."<name>".enabled', 'providers."<name>".keys."<index>".name', 'budgets."<index>".cost_usd', "chat.model", "tools.max_result_chars", "images.max_tokens"].map(row)).toEqual([
    ["boolean", true, false, "none"], ["string", false, false, "none"], ["float", false, false, "USD"], ["string", true, true, "none"],
    ["integer", true, false, "characters"], ["integer", true, false, "tokens"],
  ]);
  const optional = ["api_key_env", "spend_limit_usd", "spend_period", "dir", "name", "enabled"].map((field) => row(`providers."<name>".keys."<index>".${field}`)?.[2]);
  expect(optional).toEqual([true, true, true, true, false, false]);
});
