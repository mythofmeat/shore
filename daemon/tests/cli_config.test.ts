import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";

import { ROOT } from "../src/cli/commands.ts";
import { candidates, daemonLookup } from "../src/cli/completion.ts";
import { configCheck, configReloaded, configSchema, configToml, configView, textDetail, textList, toolAccess } from "../src/cli/config.ts";
import type { Screen } from "../src/cli/drawing.ts";
import { tomlDocument, tomlFrom, tomlKey, tomlNumber, tomlString, tomlValue, type TomlTable } from "../src/cli/toml_text.ts";
import type { ConfigCheckResult, ConfigResult, ConfigSchemaEntry, ConfigSetResult, TextEntry, ToolAccessResult } from "../src/protocol/operations.ts";
import { captured, cliHome, shore, signInFile } from "./support/cli.ts";
import { output, standIn, type Call, type StandIn } from "./support/cli_stand_in.ts";

const running: StandIn[] = [];
const PLAIN: Screen = { coloured: false, decorated: false, width: 80 };
const COLOURED: Screen = { coloured: true, decorated: true, width: 80 };
const ESC = String.fromCharCode(27);
const RULE = "─";
const DIFFERS = "showing what differs from defaults · -a for everything";
const HIDDEN = "secrets hidden · --json to read them";

afterEach(async () => {
  await Promise.all(running.splice(0).map((daemon) => daemon.stop()));
});

function answering(data: (call: Call) => unknown): StandIn {
  const daemon = standIn((call) => output(call, data(call)));
  running.push(daemon);
  return daemon;
}

function shown(text: string): string[] {
  return text.replace(/\n$/, "").split("\n").map((line) => line.split(/\s+/).filter((word) => word !== "").join(" ").replace(/─+$/, "").trimEnd());
}

function rule(title: string): string {
  const head = `${RULE}${RULE} ${title} `;
  return head + RULE.repeat(80 - Array.from(head).length);
}

function sent(daemon: StandIn): unknown[][] {
  return daemon.calls.map((call): unknown[] => [call.name, call.body]);
}

function view(config: unknown, defaults: unknown = {}, key?: string): ConfigResult {
  return { config, defaults, ...(key === undefined ? {} : { key }) };
}

function setResult(more: Partial<ConfigSetResult> = {}): ConfigSetResult {
  return { set: "compaction.idle_after", value: "6h", previous: "12h", file: "/home/eve/.config/shore/config.toml", action: "replaced", restart_required: [], masked_by_preference: null, ...more };
}

function entry(key: string, more: Partial<ConfigSchemaEntry> = {}): ConfigSchemaEntry {
  return { key, kind: "string", type: "string", settable: true, optional: true, restart_required: false, secret: false, values: [], ...more };
}

function checked(chat: number, providers: number, warnings: string[]): ConfigCheckResult {
  return { valid: true, warnings, info: [], config_dir: "/cfg", data_dir: "/data", cache_dir: "/cache", chat_models: chat, providers };
}

function textEntry(name: string, place: string, owner: TextEntry["owner"], more: Partial<TextEntry> = {}): TextEntry {
  return { name, place, group: "", owner, required: false, wording: null, shipped: "", file: null, error: null, values: [], changed: false, previous: null, ...more };
}

const TEXTS = {
  texts: [
    textEntry("time", "Before a user's message.", "yours", { wording: "[now: {{now}}]\nand then", shipped: "[{{now}}]", file: "/srv/config/texts/time.md", values: [{ name: "now", about: "the time" }] }),
    textEntry("status", "The user's statuses.", "off", { shipped: "[Their status: {{statuses}}]" }),
    textEntry("opened_by_you", "A user turn put first.", "shore", { required: true, wording: "[this conversation starts with your message]", shipped: "[this conversation starts with your message]" }),
    textEntry("label", "The request for a label.", "yours", { required: true, shipped: "Label this.", file: "/srv/config/gone.md", error: "text \"label\" could not be read at /srv/config/gone.md: no such file" }),
    textEntry("cli_identity", "The CLI's first line.", "cli", { wording: "You are a Claude agent.", shipped: "You are a Claude agent." }),
  ],
};

const CHANGED_TEXTS = {
  texts: [
    textEntry("time", "Before a user's message.", "shore", { wording: "[{{now}}]", shipped: "[{{now}}]" }),
    textEntry("wake", "The end of a wake's opening.", "shore", { wording: "Wake, please.", shipped: "Wake, please.", changed: true, previous: "Wake up." }),
    textEntry("wake_turn", "Before a message sent from a wake.", "shore", { required: true, wording: "[wake]", shipped: "[wake]", changed: true }),
  ],
};

const TOOLS: ToolAccessResult = {
  tools: [{ tool: "read", main: true, subagents: ["librarian", "scout"] }, { tool: "write_file", main: false, subagents: [] }],
  subagents: [
    { name: "librarian", enabled: true, tools: ["read"], model: null },
    { name: "scout", enabled: false, tools: ["read", "web"], model: null },
    { name: "broken", enabled: true, tools: [], model: null },
  ],
  mcp: [],
  warnings: ["subagent 'broken' names tool 'nope', which doesn't exist", "mcp server 'tavily' failed to start", "no tool list was found"],
};

describe("each config command line sends the daemon exactly this command", () => {
  const cases: readonly (readonly [readonly string[], string, Record<string, unknown>])[] = [
    [["config"], "config", {}],
    [["config", "-a"], "config", {}],
    [["config", "--check"], "config_check", {}],
    [["config", "get", "chat.model"], "config", { key: "chat.model" }],
    [["config", "set", "chat.model", "claude-haiku-4-5-20251001"], "config", { key: "chat.model", value: "claude-haiku-4-5-20251001" }],
    [["config", "keys"], "config_schema", {}],
    [["config", "tools"], "tools", {}],
    [["config", "texts"], "texts", {}],
    [["config", "texts", "--seen"], "texts_seen", {}],
  ];
  const answers: Readonly<Record<string, unknown>> = {
    config: view({ name: "ada" }),
    config_check: checked(1, 0, []),
    config_schema: { schema: [], sources: { chat_models: [], tools: [], subagents: [], characters: [], providers: [] } },
    tools: TOOLS,
    texts: TEXTS,
    texts_seen: TEXTS,
  };
  for (const [argv, name, body] of cases) {
    test(argv.join(" "), async () => {
      const daemon = answering((call) => answers[call.name]);
      const ran = await daemon.run(argv);
      expect([ran.code, ran.stderr]).toEqual([0, ""]);
      expect(sent(daemon)).toEqual([[name, body]]);
    });
  }
});

describe("refused config command lines", () => {
  test("the config command's own flags can't go with one of its commands, and its flags that clash are refused", async () => {
    const daemon = answering(() => view({}));
    for (const [argv, problem] of [
      [["config", "--json", "get", "x"], "the subcommand 'get' cannot be used with '--json'"],
      [["config", "--path", "keys"], "the subcommand 'keys' cannot be used with '--path'"],
      [["config", "-a", "get", "x"], "the subcommand 'get' cannot be used with '--all'"],
      [["config", "--toml", "--json"], "the argument '--toml' cannot be used with '--json'"],
      [["config", "--toml", "--check"], "the argument '--toml' cannot be used with '--check'"],
      [["config", "get", "x", "--toml", "--json"], "the argument '--toml' cannot be used with '--json'"],
      [["config", "set", "a"], "the following required arguments were not provided:\n  <VALUE>"],
      [["config", "keys", "a", "b"], "unexpected argument 'b' found"],
    ] as const) {
      const ran = await daemon.run(argv);
      expect([argv, ran.code, ran.stderr.split("\n\nUsage:")[0]]).toEqual([argv, 2, `error: ${problem}`]);
    }
    expect((await daemon.run(["config", "--json", "get", "x"])).stderr).toContain("\n\nUsage: shore config [OPTIONS]\n       shore config <COMMAND>\n");
    expect(daemon.calls).toEqual([]);
  });
});

describe("the config folder", () => {
  test("is the one the daemon reads its config from", async () => {
    const daemon = answering(() => ({ config_dir: "/srv/shore/config" }));
    expect(await daemon.run(["config", "--path"])).toEqual({ code: 0, stdout: "/srv/shore/config\n", stderr: "" });
    expect(sent(daemon)).toEqual([["status", {}]]);
    expect((await daemon.run(["config", "--path", "--check", "--json"])).stdout).toBe("/srv/shore/config\n");
    expect(await daemon.run(["config", "path"])).toEqual({ code: 0, stdout: "/srv/shore/config\n", stderr: "" });
  });

  test("a daemon that answers but refuses is an error, not a reason to show the local folder", async () => {
    const refusing = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ code: "forbidden", message: "Not from here" }, { status: 403 }) });
    try {
      const origin = `http://127.0.0.1:${String(refusing.port)}`;
      const env = { ...cliHome(), SHORE_ADDR: origin };
      signInFile(env, origin, "tok");
      expect(await shore(["config", "path"], env)).toEqual({ code: 1, stdout: "", stderr: "error: not from here\n" });
    } finally {
      await refusing.stop(true);
    }
  });

  test("is the local one when no daemon answers or the daemon doesn't say", async () => {
    const daemon = answering(() => ({}));
    const local = join(daemon.env["SHORE_CONFIG_DIR"] ?? "", "");
    expect(await daemon.run(["config", "--path"], {}, { SHORE_ADDR: "http://127.0.0.1:1" })).toEqual({ code: 0, stdout: `${local}\n`, stderr: "This CLI isn't signed in to the daemon; this is this machine's config folder\n" });
    expect(daemon.calls).toEqual([]);
    expect(await daemon.run(["config", "--path"])).toEqual({ code: 0, stdout: `${local}\n`, stderr: "" });
    const odd = answering(() => ({ config_dir: 7 }));
    expect((await odd.run(["config", "--path"])).stdout).toBe(`${odd.env["SHORE_CONFIG_DIR"] ?? ""}\n`);
  });

  test("a daemon that refuses to say is an error", async () => {
    const daemon = standIn(() => [{ type: "error", code: "internal", message: "no status" }]);
    running.push(daemon);
    const ran = await daemon.run(["config", "--path"]);
    expect([ran.code, ran.stdout, ran.stderr]).toEqual([1, "", "error: no status\n"]);
  });
});

describe("the config view", () => {
  const payload = (): ConfigResult => view({
    mcp: {
      whoop: { url: "http://mcp-whoop:3000/mcp", headers: { Authorization: "Bearer c78911b4d4502e957cbee6546" } },
      search: { command: "tavily-mcp", env: { TAVILY_API_KEY: "tvly-5e1f0a99c3", REGION: "eu-west" } },
    },
    subagents: { memory: { description: "Search the archive", prompt: "You are {{char}}.\nline two\nline three\nline four" } },
    defaults: { display_name: "eve" },
  });

  test("a bearer token never reaches the screen", () => {
    const drawn = configView(PLAIN, payload(), true);
    expect(drawn).not.toContain("c78911b4");
    expect(drawn).not.toContain("tvly-5e1f0a99c3");
    expect(drawn).toContain("(set, hidden)");
    expect(drawn).toContain("http://mcp-whoop:3000/mcp");
    expect(drawn).toContain("eu-west");
    expect(shown(drawn)).toEqual([
      "── config", "mcp:", "whoop:", "url http://mcp-whoop:3000/mcp", "headers:", "Authorization (set, hidden)", "search:", "command tavily-mcp", "env:", "TAVILY_API_KEY (set, hidden)", "REGION eu-west",
      "subagents:", "memory:", "description Search the archive", "prompt (4 lines)", "defaults:", "display_name eve", "", HIDDEN,
    ]);
  });

  test("a secret is muted and anything else is not", () => {
    const drawn = configView(COLOURED, view({ api_key: "sk-1", name: "eve" }), true);
    expect(drawn).toContain(`${ESC}[38;5;8m(set, hidden)${ESC}[0m`);
    expect(drawn).toContain(`  eve\n`);
  });

  test("reading one credential directly is still redacted, and an empty one says unset", () => {
    expect(shown(configView(PLAIN, view("Bearer c78911b4d4502e957cbee6546", undefined, "mcp.whoop.headers.Authorization"), false))).toEqual(["── config · mcp.whoop.headers.Authorization", "Authorization (set, hidden)", "", HIDDEN]);
    expect(shown(configView(PLAIN, view("", undefined, "notifications.ntfy.token"), false))).toEqual(["── config · notifications.ntfy.token", "token (unset)", "", HIDDEN]);
    expect(shown(configView(PLAIN, view(null, undefined, "providers.x.api_key"), false))[1]).toBe("api_key (unset)");
    expect(configView(COLOURED, view("sk", undefined, "a.token"), false)).toContain(`${ESC}[38;5;8m(set, hidden)${ESC}[0m`);
  });

  test("reading one plain setting shows it, and a value with no key says nothing is configured", () => {
    expect(shown(configView(PLAIN, view("opus", undefined, "chat.model"), false))).toEqual(["── config · chat.model", "model opus"]);
    expect(shown(configView(PLAIN, view(["a", "b"], undefined, "tools.enabled"), true))).toEqual(["── config · tools.enabled", "enabled a, b"]);
    expect(shown(configView(PLAIN, view("x".repeat(200), undefined, "chat.prompt"), false))[1]).toBe(`prompt ${"x".repeat(200)}`);
    expect(configView(COLOURED, view("opus", undefined, "chat.model"), false)).toContain(`  opus\n`);
    expect(shown(configView(PLAIN, view(null), false))).toEqual(["── config", "(nothing configured)"]);
  });

  test("the hidden-secrets note appears only when something was hidden", () => {
    expect(configView(PLAIN, view({ defaults: { display_name: "eve" } }), true)).not.toContain("secrets hidden");
    expect(configView(PLAIN, view({ providers: { anthropic: { api_key: "sk-1" } } }), true)).toContain(HIDDEN);
    expect(configView(PLAIN, view({ providers: { anthropic: { openai_token: "sk-1" } } }), true)).toContain(HIDDEN);
    expect(configView(PLAIN, view({ servers: [{ api_key: "sk-1" }] }), true)).not.toContain("secrets hidden");
    expect(configView(PLAIN, view({ servers: [{ api_key: "sk-1" }] }), true)).toContain("api_key  (set, hidden)");
    expect(configView(PLAIN, view({ keyring: "x", monkey: "y", passwords: "z", tokens: 1 }), true)).not.toContain("hidden");
    expect(configView(PLAIN, view({ Key: "x" }), true)).toContain("Key  (set, hidden)");
    expect(shown(configView(PLAIN, view({ mcp: { x: { headers: { "X-Trace": "abc" } } } }), true))).toEqual(["── config", "mcp:", "x:", "headers:", "X-Trace (set, hidden)", "", HIDDEN]);
  });

  test("everything is shown, with long text summed up and tables nested", () => {
    const data = view({
      name: "", prompt: "one\ntwo\nthree", pair: "a\nb", edge: "e".repeat(160), over: "o".repeat(161), tags: ["a", "b"], nothing: [], servers: [{ url: "http://mcp:3000" }, "loose"],
      count: 3, flag: false, gone: null, mixed: [1, null, true], table_list: [[1, 2]],
    });
    expect(shown(configView(PLAIN, data, true))).toEqual([
      "── config", "name (empty)", "prompt (3 lines)", "pair a", "b", `edge ${"e".repeat(160)}`, "over (161 chars)", "tags a, b", "nothing (none)",
      "count 3", "flag false", "gone (none)", "mixed 1, (none), true", "table_list 1, 2", "servers:", "[0]:", "url http://mcp:3000",
    ]);
    expect(configView(PLAIN, view({ é: "✓".repeat(161) }), true)).toContain("(161 chars)");
    expect(configView(PLAIN, view({ trailing: "one\ntwo\n" }), true)).toContain("trailing  one\ntwo\n");
    expect(configView(PLAIN, view({ top: 1, chat: { model: "opus", web: { port: 1 } }, servers: [{ url: "x" }] }), true)).toBe(
      `${rule("config")}\n  top  1\n  chat:\n    model  opus\n    web:\n      port  1\n  servers:\n    [0]:\n      url  x\n`,
    );
  });

  test("without -a only what differs from the defaults is shown", () => {
    const data = view(
      { name: "ada", retries: 3, chat: { model: "opus", max_tokens: 4096 }, web: { port: 8080 }, list: [{ a: 1 }], same: [{ a: 1 }], unset: null },
      { retries: 3, chat: { max_tokens: 4096, model: "haiku" }, web: { port: 8080 }, same: [{ a: 1 }], unset: null },
    );
    expect(shown(configView(PLAIN, data, false))).toEqual(["── config", "name ada", "chat:", "model opus", "list:", "[0]:", "a 1", DIFFERS]);
    expect(shown(configView(PLAIN, view({ model: "opus" }, { model: "haiku" }, "chat"), false))).toEqual(["── config · chat", "model opus"]);
    expect(shown(configView(PLAIN, data, true))).toEqual([
      "── config", "name ada", "retries 3", "unset (none)", "chat:", "model opus", "max_tokens 4096", "web:", "port 8080", "list:", "[0]:", "a 1", "same:", "[0]:", "a 1",
    ]);
    expect(shown(configView(PLAIN, view({ chat: { model: "opus" } }, "not a table"), false))).toEqual(["── config", "chat:", "model opus", DIFFERS]);
    expect(shown(configView(PLAIN, view({ chat: { model: "opus" } }, { chat: { model: "opus" } }), false))).toEqual(["── config", DIFFERS]);
  });
});

describe("setting one value", () => {
  test("setting it to what it was says unchanged, and a change shows both", () => {
    expect(shown(configView(PLAIN, setResult({ previous: "6h" }), false))).toEqual(["── config set · compaction.idle_after", "unchanged 6h", "written to /home/eve/.config/shore/config.toml"]);
    expect(shown(configView(PLAIN, setResult(), false))).toEqual(["── config set · compaction.idle_after", "was 12h", "now 6h", "written to /home/eve/.config/shore/config.toml"]);
    expect(shown(configView(PLAIN, setResult({ value: ["a", "b"], previous: ["a", "b"] }), false))[1]).toBe("unchanged a, b");
    expect(shown(configView(PLAIN, setResult({ value: [], previous: { every: "1h" } }), false)).slice(1, 3)).toEqual(["was (table)", "now (none)"]);
    const coloured = configView(COLOURED, setResult(), false);
    expect(coloured).toContain(`${ESC}[38;5;8m12h${ESC}[0m`);
    expect(coloured).toContain(`${ESC}[38;5;10m6h${ESC}[0m`);
    expect(configView(COLOURED, setResult({ previous: "6h" }), false)).toContain(`${ESC}[38;5;8m6h${ESC}[0m`);
  });

  test("a change that needs a restart says so, and others do not", () => {
    expect(configView(PLAIN, setResult(), false)).not.toContain("restart");
    expect(shown(configView(PLAIN, setResult({ restart_required: ["web.port"] }), false)).slice(-2)).toEqual(["", "! web.port takes effect only after a daemon restart"]);
    expect(configView(PLAIN, setResult({ restart_required: ["web.port", "web.host"] }), false)).toContain("web.port, web.host take effect only after a daemon restart");
  });

  test("a character's own choice that still masks the new default is pointed out", () => {
    expect(shown(configView(PLAIN, setResult({ set: "chat.model", masked_by_preference: "anthropic:opus" }), false)).slice(-2)).toEqual(["", "this character still uses anthropic:opus · `shore model reset` to fall back to the default"]);
  });

  test("a secret is never echoed back, and the old one is hidden too", () => {
    const fresh = configView(PLAIN, setResult({ set: "notifications.ntfy.token", value: "tk_9f3c1d55aa", previous: "" }), false);
    expect(fresh).not.toContain("tk_9f3c1d55aa");
    expect(shown(fresh).slice(1, 3)).toEqual(["was (unset)", "now (set, hidden)"]);
    const replaced = configView(PLAIN, setResult({ set: "notifications.ntfy.token", value: "tk_new_value", previous: "tk_old_value" }), false);
    expect(replaced).not.toContain("tk_old_value");
    expect(replaced.split("(set, hidden)").length).toBe(3);
    expect(shown(configView(PLAIN, setResult({ set: "token", value: "a", previous: "a" }), false))[1]).toBe("unchanged (set, hidden)");
    expect(shown(configView(PLAIN, setResult({ set: "ntfy.token", value: "tk_two_parts", previous: "" }), false))[2]).toBe("now (set, hidden)");
  });
});

describe("TOML", () => {
  const CONFIGURED = view({ name: "ada", chat: { model: "opus", max_tokens: 4096, stop: null }, tags: ["a", 1, 2.5, true], retries: 3 }, { chat: { max_tokens: 4096 }, retries: 3 });

  test("prints only what differs from the defaults, values before tables", async () => {
    const daemon = answering(() => CONFIGURED);
    const ran = await daemon.run(["config", "--toml"]);
    expect(ran.stdout).toBe(['name = "ada"', "tags = [", '    "a",', "    1,", "    2.5,", "    true,", "]", "", "[chat]", 'model = "opus"', ""].join("\n"));
    expect(sent(daemon)).toEqual([["config", {}]]);
  });

  test("with --all prints the defaults too, and get prints one section", async () => {
    const daemon = answering((call) => (call.body["key"] === undefined ? CONFIGURED : view({ model: "opus", max_tokens: 4096 }, { max_tokens: 4096 }, "chat")));
    expect((await daemon.run(["config", "--toml", "--all"])).stdout).toBe(['name = "ada"', "retries = 3", "tags = [", '    "a",', "    1,", "    2.5,", "    true,", "]", "", "[chat]", "max_tokens = 4096", 'model = "opus"', ""].join("\n"));
    expect((await daemon.run(["config", "get", "chat", "--toml"])).stdout).toBe('[chat]\nmodel = "opus"\n');
    expect((await daemon.run(["config", "get", "chat", "--toml", "-a"])).stdout).toBe('[chat]\nmax_tokens = 4096\nmodel = "opus"\n');
  });

  test("one setting left at its default is left out, and a changed one is kept", () => {
    expect(configToml(view("haiku", "opus", "chat.model"), false)).toBe('"chat.model" = "haiku"\n');
    expect(configToml(view("opus", "opus", "chat.model"), false)).toBe('["chat.model"]\n');
    expect(configToml(view("opus", undefined, "chat.model"), false)).toBe('"chat.model" = "opus"\n');
    expect(configToml(view({ d: { e: null } }, {}), false)).toBe("[d]\n");
    expect(configToml(view({ d: { e: 1 } }, { d: { e: 1 } }), false)).toBe("");
    expect(configToml(view({ list: [1, 2] }, { list: [1, 2] }), false)).toBe("");
    expect(configToml(view(null, {}), false)).toBe("");
  });

  test("anything but a table can't be printed as a document", () => {
    expect(() => configToml(view(null, {}), true)).toThrow("config payload is not a TOML table");
    expect(() => configToml(view("x", {}), true)).toThrow("config payload is not a TOML table");
  });

  test("a set result printed as TOML is its own fields", () => {
    expect(configToml(setResult({ restart_required: ["a"] }), true)).toBe([
      'action = "replaced"', 'file = "/home/eve/.config/shore/config.toml"', 'previous = "12h"', 'restart_required = ["a"]', 'set = "compaction.idle_after"', 'value = "6h"', "",
    ].join("\n"));
  });
});

describe("the TOML writer matches the toml crate", () => {
  test("strings take the plainest quoting that holds them", () => {
    const cases: readonly (readonly [string, string])[] = [
      ["plain", '"plain"'],
      ["", '""'],
      ["a b.c/d:e-f_0", '"a b.c/d:e-f_0"'],
      ['has "quotes"', "'has \"quotes\"'"],
      ["back\\slash", "'back\\slash'"],
      ["it's", '"it\'s"'],
      ["both ' and \"", '"""both \' and """"'],
      ["line1\nline2", '"""\nline1\nline2"""'],
      ['line1\nline2 with "q"', '"""\nline1\nline2 with "q""""'],
      ["tab\there", '"tab\\there"'],
      [`ctrl${String.fromCharCode(1)}x`, '"ctrl\\u0001x"'],
      ["uni é ✓", '"uni é ✓"'],
      ["trailing\n", '"""\ntrailing\n"""'],
      ["has ''' triple", '"has \'\'\' triple"'],
      ["cr\r\nlf", '"""\ncr\\r\nlf"""'],
      [`del${String.fromCharCode(0x7f)}`, '"del\\u007F"'],
      ['x"""y\nz', "'''\nx\"\"\"y\nz'''"],
      ["a''b\nc", '"""\na\'\'b\nc"""'],
      ['a\'\'\'b"""c\nd', '"""\na\'\'\'b""\\"c\nd"""'],
      ["\\ and '", "'''\\ and ''''"],
      ["\\ and ' and \"", "'''\\ and ' and \"'''"],
      ["\b\f", '"\\b\\f"'],
      ["\\'''", '"\\\\\'\'\'"'],
      ['""""\\', "'\"\"\"\"\\'"],
      ['\'\'\'"""\\\n', '"""\n\'\'\'""\\"\\\\\n"""'],
      [`'''${'"'.repeat(6)}\n`, `"""\n'''""\\"""\\"\n"""`],
      ["''\\\n", "'''\n''\\\n'''"],
      ['""x\n', '"""\n""x\n"""'],
      [`${String.fromCharCode(1)}\\`, '"\\u0001\\\\"'],
      [`x${String.fromCharCode(0x1f)}y`, '"x\\u001Fy"'],
      [`x"${String.fromCharCode(1)}`, '"x\\"\\u0001"'],
      ["'''\"\\", '"\'\'\'\\"\\\\"'],
    ];
    for (const [text, written] of cases) expect([text, tomlString(text)]).toEqual([text, written]);
  });

  test("keys are bare when they can be, and quoted only as much as they need", () => {
    const cases: readonly (readonly [string, string])[] = [
      ["bare-ok_1", "bare-ok_1"], ["123", "123"], ["", '""'], ["dotted.key", '"dotted.key"'], ["key with space", '"key with space"'], ['quote"key', "'quote\"key'"],
      ["back\\key", "'back\\key'"], ["é", '"é"'], ["it's \"x\"", '"it\'s \\"x\\""'], ["new\nline", '"new\\nline"'], ['new\n"line', '"new\\n\\"line"'], ["tab\tkey\"", "'tab\tkey\"'"],
    ];
    for (const [key, written] of cases) expect([key, tomlKey(key)]).toEqual([key, written]);
  });

  test("whole numbers that fit stay whole, and anything else is a float written out in full", () => {
    const cases: readonly (readonly [number, string])[] = [
      [42, "42"], [-7, "-7"], [0, "0"], [-0, "0"], [0.5, "0.5"], [3.14, "3.14"], [1e20, "100000000000000000000.0"], [1.5e-7, "0.00000015"], [-1.5e-7, "-0.00000015"],
      [1e21, "1000000000000000000000.0"], [-1e21, "-1000000000000000000000.0"], [1.2345678901234568e29, "123456789012345680000000000000.0"], [2.5e25, "25000000000000000000000000.0"],
      [9007199254740992, "9007199254740992"], [2 ** 62, "4611686018427388000"], [2 ** 63, "9223372036854776000.0"], [-(2 ** 63), "-9223372036854776000.0"], [-(2 ** 62), "-4611686018427388000"],
      [5e-324, `0.${"0".repeat(323)}5`],
    ];
    for (const [value, written] of cases) expect([value, tomlNumber(value)]).toEqual([value, written]);
  });

  test("arrays of two or more go one item to a line, and tables in arrays are written inline", () => {
    expect(tomlValue([])).toBe("[]");
    expect(tomlValue([1])).toBe("[1]");
    expect(tomlValue([1, 2])).toBe("[\n    1,\n    2,\n]");
    expect(tomlValue([[1, 2], [3]])).toBe("[\n    [\n    1,\n    2,\n],\n    [3],\n]");
    expect(tomlValue([{ z: 1, a: { b: 1 } }, 2])).toBe("[\n    { a = { b = 1 }, z = 1 },\n    2,\n]");
    expect(tomlValue([{}, 1])).toBe("[\n    {},\n    1,\n]");
    expect(tomlValue([[{ a: 1 }]])).toBe("[[{ a = 1 }]]");
    expect(tomlValue(true)).toBe("true");
  });

  const documents: readonly (readonly [unknown, string])[] = [
    [{ "chat.model": "haiku" }, '"chat.model" = "haiku"\n'],
    [{ "chat.model": {} }, '["chat.model"]\n'],
    [{ x: 1, t: { y: 2, u: { z: 3 } }, after: "s", only: { deep: { leaf: 1 } } }, 'after = "s"\nx = 1\n\n[only.deep]\nleaf = 1\n\n[t]\ny = 2\n\n[t.u]\nz = 3\n'],
    [{ servers: [{ url: "http://a", env: { K: "v" } }, { url: "http://b" }], list: [{ a: 1 }, 2] }, 'list = [\n    { a = 1 },\n    2,\n]\n\n[[servers]]\nurl = "http://a"\n\n[servers.env]\nK = "v"\n\n[[servers]]\nurl = "http://b"\n'],
    [{ "key with space": 1, "dotted.key": 2, "bare-ok_1": 3, é: 4, "": 5, "quote\"key": 6, "123": 7 }, '"" = 5\n123 = 7\nbare-ok_1 = 3\n"dotted.key" = 2\n"key with space" = 1\n\'quote"key\' = 6\n"é" = 4\n'],
    [{ t: { sub: {} } }, "[t.sub]\n"],
    [{ a: { b: { c: {} }, d: 1 } }, "[a]\nd = 1\n\n[a.b.c]\n"],
    [{ arr_of_empty_tables: [{}, {}] }, "[[arr_of_empty_tables]]\n\n[[arr_of_empty_tables]]\n"],
    [{ outer: { inner: [{ x: 1 }], after: 2 } }, "[outer]\nafter = 2\n\n[[outer.inner]]\nx = 1\n"],
    [{ b: [{ x: 1 }], a: { y: 1 }, c: { z: 1 }, s: 1 }, "s = 1\n\n[a]\ny = 1\n\n[[b]]\nx = 1\n\n[c]\nz = 1\n"],
    [{ t: { arr: [{ x: [{ y: 1 }] }] } }, "[[t.arr]]\n\n[[t.arr.x]]\ny = 1\n"],
    [{ Z: 1, a: 2, _: 3, "-": 4, "0": 5 }, "- = 4\n0 = 5\nZ = 1\n_ = 3\na = 2\n"],
    [{ x: [{ a: 1 }, { b: { c: 1 } }] }, "[[x]]\na = 1\n\n[[x]]\n\n[x.b]\nc = 1\n"],
    [{ a: [1, null, 2], b: [null, 3], c: null, d: { e: null }, empty: [] }, "a = [\n    1,\n    2,\n]\nb = [3]\nempty = []\n\n[d]\n"],
    [{}, ""],
  ];
  for (const [input, written] of documents) {
    test(`a document: ${JSON.stringify(input)}`, () => {
      expect(tomlDocument(tomlFrom(input) as TomlTable)).toBe(written);
    });
  }

  test("only JSON's own values become TOML", () => {
    expect(tomlFrom(undefined)).toBeUndefined();
    expect(tomlFrom(null)).toBeUndefined();
    expect(tomlFrom(() => 1)).toBeUndefined();
    expect(tomlFrom({ a: undefined, b: [undefined, 1] })).toEqual({ b: [1] });
  });
});

describe("config keys", () => {
  const schema = { schema: [entry("chat.model"), entry("web.port", { type: "integer", restart_required: true }), entry("internal.state", { settable: false }), entry("chat.temperature", { type: "value" })], sources: { chat_models: [], tools: [], subagents: [], characters: [], providers: [] } };
  const NOTE = "`shore config get <key>` reads one, and `shore config set <key> <value>` changes it";

  test("lists the keys that can be set and which need a restart", () => {
    expect(shown(configSchema(PLAIN, schema, undefined))).toEqual(["── config keys", "chat.model string", "web.port integer needs restart", "chat.temperature value", "", NOTE]);
    expect(shown(configSchema(PLAIN, schema, "chat"))).toEqual(["── config keys · chat", "chat.model string", "chat.temperature value", "", NOTE]);
    expect(shown(configSchema(PLAIN, schema, "nowhere"))).toEqual(["── config keys · nowhere", "(no key matches)"]);
    expect(shown(configSchema(PLAIN, { ...schema, schema: [] }, undefined))).toEqual(["── config keys", "(no key matches)"]);
    const coloured = configSchema(COLOURED, schema, undefined);
    expect(coloured).toContain(`${ESC}[38;5;11minteger${ESC}[0m`);
    expect(coloured).toContain(`${ESC}[38;5;8mstring${ESC}[0m`);
  });

  test("the daemon's schema is filtered by the word given, or printed raw", async () => {
    const daemon = answering(() => ({ ...schema, schema: [entry("chat.model"), entry("web.host")] }));
    expect(shown((await daemon.run(["config", "keys", "chat"])).stdout).slice(0, 2)).toEqual(["── config keys · chat", "chat.model string"]);
    expect(JSON.parse((await daemon.run(["config", "keys", "--json"])).stdout)).toEqual({ ...schema, schema: [entry("chat.model"), entry("web.host")] });
  });
});

describe("config check", () => {
  test("says where the models come from and lists any problems", () => {
    expect(shown(configCheck(PLAIN, checked(2, 3, [])))).toEqual(["── config check", "config dir /cfg", "data dir /data", "models 2 configured", "", "no problems found"]);
    expect(shown(configCheck(PLAIN, checked(0, 3, ["no chat model", "web.port is taken"]))).slice(3)).toEqual(["models discovered from 3 providers", "", "! no chat model", "! web.port is taken"]);
    expect(shown(configCheck(PLAIN, checked(0, 0, [])))[3]).toBe("models none");
    expect(shown(configCheck(PLAIN, checked(1, 1, [])))[3]).toBe("models 1 configured");
    expect(shown(configCheck(PLAIN, checked(0, 1, [])))[3]).toBe("models discovered from 1 provider");
  });

  test("the daemon's check is drawn, or printed raw", async () => {
    const daemon = answering(() => checked(0, 2, []));
    expect(shown((await daemon.run(["config", "--check"])).stdout)).toEqual(["── config check", "config dir /cfg", "data dir /data", "models discovered from 2 providers", "", "no problems found"]);
    expect(JSON.parse((await daemon.run(["config", "--check", "--json"])).stdout)).toEqual(checked(0, 2, []));
  });
});

describe("the config command", () => {
  test("shows what differs from the defaults, everything with -a, or the daemon's answer as JSON", async () => {
    const data = view({ name: "ada", retries: 3 }, { retries: 3 });
    const daemon = answering(() => data);
    expect(shown((await daemon.run(["config"])).stdout)).toEqual(["── config", "name ada", DIFFERS]);
    expect(shown((await daemon.run(["config", "--all"])).stdout)).toEqual(["── config", "name ada", "retries 3"]);
    expect(JSON.parse((await daemon.run(["config", "--json"])).stdout)).toEqual(data);
    expect(JSON.parse((await daemon.run(["config", "get", "name", "--json"])).stdout)).toEqual(data);
  });

  test("set draws what changed, or prints it as JSON", async () => {
    const daemon = answering(() => setResult());
    expect(shown((await daemon.run(["config", "set", "compaction.idle_after", "6h"])).stdout)[0]).toBe("── config set · compaction.idle_after");
    expect(JSON.parse((await daemon.run(["config", "set", "compaction.idle_after", "6h", "--json"])).stdout)).toEqual(setResult());
  });
});

describe("config tools", () => {
  test("marks each tool and subagent on or off, and a warning sits under the subagent it names", () => {
    expect(toolAccess(PLAIN, TOOLS)).toBe([
      rule("tools"),
      "  ✓ read        librarian, scout",
      "  · write_file",
      "",
      rule("subagents"),
      "  ✓ librarian  read",
      "  · scout      read, web",
      "  ! broken",
      "  ! subagent 'broken' names tool 'nope', which doesn't exist",
      "",
      "  ! mcp server 'tavily' failed to start",
      "  ! no tool list was found",
      "",
    ].join("\n"));
  });

  test("with no tools or subagents it says so and still shows the warnings", () => {
    expect(toolAccess(PLAIN, { tools: [], subagents: [], mcp: [], warnings: ["mcp server 'tavily' failed to start"] })).toBe(`${rule("tools")}\n  (no tools registered)\n\n  ! mcp server 'tavily' failed to start\n`);
    expect(toolAccess(PLAIN, { tools: [], subagents: [], mcp: [], warnings: [] })).toBe(`${rule("tools")}\n  (no tools registered)\n`);
    expect(toolAccess(PLAIN, { tools: [], subagents: [], mcp: [], warnings: ["subagent 'gone' is broken"] })).toContain("\n\n  ! subagent 'gone' is broken\n");
  });

  test("a warning belongs to the subagent it quotes, and one with an unclosed quote belongs to none", () => {
    const subagents = [{ name: "scout", enabled: true, tools: [], model: null }, { name: "librarian", enabled: true, tools: [], model: null }];
    expect(toolAccess(PLAIN, { tools: [{ tool: "read", main: true, subagents: [] }], subagents, mcp: [], warnings: ["subagent 'scout' is off", "no quote 'librarian"] })).toBe([
      rule("tools"), "  ✓ read", "", rule("subagents"), "  ! scout", "  ✓ librarian", "  ! subagent 'scout' is off", "", "  ! no quote 'librarian", "",
    ].join("\n"));
  });

  test("what is off is muted and what is on is not", () => {
    const coloured = toolAccess(COLOURED, TOOLS);
    expect(coloured).toContain(`${ESC}[38;5;10m✓${ESC}[0m read  `);
    expect(coloured).toContain(`${ESC}[38;5;8m·${ESC}[0m ${ESC}[38;5;8mwrite_file${ESC}[0m`);
    expect(coloured).toContain(`${ESC}[38;5;8m·${ESC}[0m ${ESC}[38;5;8mscout${ESC}[0m`);
    expect(coloured).toContain(`${ESC}[38;5;11m!${ESC}[0m broken`);
    expect(coloured).toContain(`${ESC}[38;5;10m✓${ESC}[0m librarian  read`);
  });

  test("the daemon's tools are drawn, or printed raw", async () => {
    const daemon = answering(() => ({ tools: [{ tool: "read", main: true, subagents: ["librarian"] }], subagents: [{ name: "librarian", enabled: true, tools: ["read"], model: null }], mcp: [], warnings: [] }));
    const drawn = (await daemon.run(["config", "tools"])).stdout;
    expect(drawn).toContain("── subagents ─");
    expect(drawn).toContain("librarian");
    expect((JSON.parse((await daemon.run(["config", "tools", "--json"])).stdout) as ToolAccessResult).tools).toEqual([{ tool: "read", main: true, subagents: ["librarian"] }]);
  });
});

describe("config texts", () => {
  test("lists every text with whose wording is in use and where it goes", async () => {
    const daemon = answering(() => TEXTS);
    const ran = await daemon.run(["config", "texts"]);
    expect(ran.stdout).toBe("  time           yours      Before a user's message.\n  status         off        The user's statuses.\n  opened_by_you  Shore's    A user turn put first.\n  label          yours      The request for a label.\n  cli_identity   the CLI's  The CLI's first line.\n");
    expect(sent(daemon)).toEqual([["texts", {}]]);
  });

  test("with a name shows the wording in use, the values it is given, and Shore's beside yours", async () => {
    const daemon = answering(() => TEXTS);
    expect((await daemon.run(["config", "texts", "time"])).stdout).toBe(`${rule("time · yours")}\n  where    Before a user's message.\n  file     /srv/config/texts/time.md\n  {{now}}  the time\n\n  wording in use:\n    [now: {{now}}]\n    and then\n\n  Shore's wording:\n    [{{now}}]\n`);
    expect((await daemon.run(["config", "texts", "opened_by_you"])).stdout).toBe(`${rule("opened_by_you · Shore's")}\n  where   A user turn put first.\n  needed  yes, it can't be switched off\n\n  wording in use:\n    [this conversation starts with your message]\n`);
    expect((await daemon.run(["config", "texts", "label"])).stdout).toBe(`${rule("label · yours")}\n  where   The request for a label.\n  file    /srv/config/gone.md\n  error   text "label" could not be read at /srv/config/gone.md: no such file\n  needed  yes, it can't be switched off\n\n  wording in use:\n    (none)\n\n  Shore's wording:\n    Label this.\n`);
    expect((await daemon.run(["config", "texts", "status"])).stdout).toBe(`${rule("status · off")}\n  where  The user's statuses.\n\n  wording in use:\n    (none)\n\n  Shore's wording:\n    [Their status: {{statuses}}]\n`);
  });

  test("refuses a name it has no text for, and gives the list as JSON", async () => {
    const daemon = answering(() => TEXTS);
    expect(await daemon.run(["config", "texts", "nope"])).toEqual({ code: 1, stdout: "", stderr: "error: there is no text named \"nope\"; `shore config texts` lists them\n" });
    expect(JSON.parse((await daemon.run(["config", "texts", "--json"])).stdout)).toEqual(TEXTS);
    expect(JSON.parse((await daemon.run(["config", "texts", "nope", "--json"])).stdout)).toEqual(TEXTS);
  });

  test("marks a text an update reworded or added, shows the wording before, and marks them seen with --seen", async () => {
    const daemon = answering(() => CHANGED_TEXTS);
    expect((await daemon.run(["config", "texts"])).stdout).toBe(`${rule("changed in an update")}\n  wake       Shore's, changed  The end of a wake's opening.\n  wake_turn  Shore's, new      Before a message sent from a wake.\n  \`shore config texts --seen\` marks them seen\n\n${rule("texts")}\n  time  Shore's  Before a user's message.\n`);
    expect((await daemon.run(["config", "texts", "wake"])).stdout).toBe(`${rule("wake · Shore's, changed")}\n  where  The end of a wake's opening.\n\n  wording in use:\n    Wake, please.\n\n  Shore's wording before an update changed it:\n    Wake up.\n`);
    const seen = answering(() => TEXTS);
    const ran = await seen.run(["config", "texts", "--seen"]);
    expect(sent(seen)).toEqual([["texts_seen", {}]]);
    expect(ran.stdout).toStartWith("  time           yours");
  });

  test("a changed text is coloured as a warning and the rest are not", () => {
    const coloured = textList(COLOURED, CHANGED_TEXTS);
    expect(coloured).toContain(`${ESC}[38;5;11mShore's, changed${ESC}[0m`);
    expect(coloured).toContain(`  Shore's  `);
    expect(textList(COLOURED, TEXTS)).toContain(`  yours      `);
  });

  test("a text whose every entry changed leaves the unchanged list empty", () => {
    expect(shown(textList(PLAIN, { texts: [textEntry("wake", "Wakes.", "yours", { changed: true, previous: "x" })] }))).toEqual(["── changed in an update", "wake yours, changed Wakes.", "`shore config texts --seen` marks them seen", "", "── texts"]);
    expect(shown(textDetail(PLAIN, textEntry("w", "Where.", "shore", { wording: "a", shipped: "a", previous: "b", changed: false })))).toEqual(["── w · Shore's", "where Where.", "", "wording in use:", "a", "", "Shore's wording before an update changed it:", "b"]);
  });
});

describe("config reload", () => {
  const reloaded = (refreshed: boolean | undefined, changed: string[] = ["SOUL.md"], restart?: string[]): Record<string, unknown> => ({
    applied: true, config_path: "/config/config.toml", character: "ada", changed_prompt_files: changed,
    ...(refreshed === undefined ? {} : { prompts_refreshed: refreshed }), ...(restart === undefined ? {} : { restart_required: restart }),
  });

  test("without a terminal leaves edited prompt files until --yes", async () => {
    const daemon = answering(() => reloaded(false));
    const ran = await daemon.run(["config", "reload"]);
    expect(ran).toEqual({
      code: 0,
      stdout: "Configuration reloaded from /config/config.toml\nEdited prompt files not in use yet: SOUL.md (`shore config reload --yes` uses them; so does the next compaction)\n",
      stderr: "Edited prompt files aren't in use yet: SOUL.md; add --yes to use them\n",
    });
    expect(sent(daemon)).toEqual([["config_reload", {}], ["config_reload", { apply: true, refresh_prompts: false }]]);
    const yes = answering(() => reloaded(true));
    expect(await yes.run(["config", "reload", "--yes"])).toEqual({ code: 0, stdout: "Configuration reloaded from /config/config.toml\nPrompt files now in use: SOUL.md (the next message misses the prompt cache)\n", stderr: "" });
    expect(sent(yes)[1]).toEqual(["config_reload", { apply: true, refresh_prompts: true }]);
  });

  test("on a terminal it asks first, and only a yes uses them", async () => {
    const asked = "These prompt files were edited since the character last used them:\n  SOUL.md\n  USER.md\nIf it uses them now, the next message misses the prompt cache.\nUse them now? [y/N]\n";
    for (const [answer, refresh] of [["y", true], [" YES ", true], ["n", false], ["", false]] as const) {
      const daemon = answering(() => reloaded(refresh, ["SOUL.md", "USER.md"]));
      const ran = await daemon.run(["config", "reload"], { inTerminal: true, input: answer });
      expect([answer, ran.stderr, sent(daemon)[1]]).toEqual([answer, asked, ["config_reload", { apply: true, refresh_prompts: refresh }]]);
    }
  });

  test("with nothing edited it asks nothing, and names what waits for a restart", async () => {
    const reload = async (restart: string[]): Promise<{ code: number; stdout: string; stderr: string }> => answering(() => reloaded(undefined, [], restart)).run(["config", "reload"], { inTerminal: true });
    expect(await reload(["web.port", "web.host"])).toEqual({ code: 0, stdout: "Configuration reloaded from /config/config.toml\nRestart the daemon for these to take effect: web.port, web.host\n", stderr: "" });
    expect((await reload([])).stdout).toBe("Configuration reloaded from /config/config.toml\n");
    expect((await reload(["web.port"])).stdout).toBe("Configuration reloaded from /config/config.toml\nRestart the daemon for these to take effect: web.port\n");
    expect(configReloaded({ applied: true, config_path: "/c", character: null, changed_prompt_files: [] })).toBe("Configuration reloaded from /c\n");
    for (const argv of [["config", "reload"], ["config", "reload", "--yes"]]) {
      const daemon = answering(() => reloaded(undefined, []));
      await daemon.run(argv, { inTerminal: true });
      expect([argv, sent(daemon)[1]]).toEqual([argv, ["config_reload", { apply: true, refresh_prompts: false }]]);
    }
  });

  test("prints the daemon's answer as JSON when asked", async () => {
    const daemon = answering(() => reloaded(false, []));
    expect(JSON.parse((await daemon.run(["config", "reload", "--json"])).stdout)).toEqual(reloaded(false, []));
  });
});

describe("config help", () => {
  test("names both ways to call it and lists its commands", async () => {
    const daemon = answering(() => ({}));
    const help = (await daemon.run(["config", "--help"])).stdout;
    expect(help).toStartWith("Show or change the configuration\n\nWithout a command, it shows the settings that differ from the defaults.\n\nUsage: shore config [OPTIONS]\n       shore config <COMMAND>\n\nCommands:\n  get     Show one setting, or a whole section\n  set     Change one setting in config.toml and start using it\n");
    expect(help).toContain("      --toml  Print TOML you can paste into config.toml\n  -a, --all   Also show keys left at their defaults\n");
    expect(help).not.toContain("--path");
    expect(help).not.toContain("--check");
    const get = (await daemon.run(["config", "get", "--help"])).stdout;
    expect(get).toStartWith("Show one setting, or a whole section\n\nUsage: shore config get [OPTIONS] <KEY>\n");
    expect(get).toEndWith("Examples:\n  shore config get chat.model\n  shore config get compaction\n");
    expect((await daemon.run(["config", "reload", "--help"])).stdout).toContain("  -y, --yes   Use edited prompt files without asking\n");
    expect(daemon.calls).toEqual([]);
  });
});

describe("completing config command lines", () => {
  const SCHEMA = {
    schema: [
      entry("triggers.enabled", { type: "boolean", values: ["true", "false"] }),
      entry("chat.model", { source: "chat_models", values: ["fallback"] }),
      entry("web.port", { type: "integer", restart_required: true }),
      entry("providers.openrouter.keys", { type: "list of table", settable: false }),
      entry("providers.<name>.base_url"),
    ],
    sources: { chat_models: ["anthropic:opus"], tools: [], subagents: [], characters: [], providers: [] },
  };

  test("the daemon supplies the keys, the values one takes, and the texts", async () => {
    const daemon = answering((call) => (call.name === "texts" ? TEXTS : SCHEMA));
    const lookup = daemonLookup(captured(daemon.env));
    const given = (entries: Record<string, string>): { given: ReadonlyMap<string, string> } => ({ given: new Map(Object.entries(entries)) });
    expect(await lookup("config-sections", given({}))).toEqual([
      { value: "triggers.enabled", help: "boolean" }, { value: "chat.model", help: "string" }, { value: "web.port", help: "integer; daemon restart required" }, { value: "providers.openrouter.keys", help: "list of table" },
    ]);
    expect((await lookup("config-keys", given({}))).map((candidate) => candidate.value)).toEqual(["triggers.enabled", "chat.model", "web.port"]);
    expect(await lookup("config-values", given({ "<KEY>": "triggers.enabled" }))).toEqual([{ value: "true" }, { value: "false" }]);
    expect(await lookup("config-values", given({ "<KEY>": "chat.model" }))).toEqual([{ value: "anthropic:opus" }]);
    expect(await lookup("config-values", given({}))).toEqual([]);
    expect((await lookup("texts", given({}))).slice(0, 2)).toEqual([{ value: "time", help: "Before a user's message." }, { value: "status", help: "The user's statuses." }]);
  });

  test("each position offers the values it accepts", async () => {
    const offered = async (input: string): Promise<string[]> => {
      const words = input.split(" ");
      const current = words.pop() ?? "";
      const lookup = async (completes: string, line: { given: ReadonlyMap<string, string> }): Promise<{ value: string }[]> => [{ value: `${completes}:${line.given.get("<KEY>") ?? ""}` }];
      return (await candidates(ROOT, words.filter((word) => word !== ""), current, lookup)).map((candidate) => candidate.value);
    };
    expect(await offered("config ")).toEqual(["get", "set", "keys", "check", "path", "reload", "tools", "texts"]);
    expect(await offered("config get ")).toEqual(["config-sections:"]);
    expect(await offered("config set ")).toEqual(["config-keys:"]);
    expect(await offered("config set chat.model ")).toEqual(["config-values:chat.model"]);
    expect(await offered("config keys ")).toEqual(["config-sections:"]);
    expect(await offered("config texts ")).toEqual(["texts:"]);
  });
});
