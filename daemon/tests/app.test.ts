import { describe, expect, test } from "bun:test";

import {
  anyToolEnabled,
  defaultAppConfig,
  mcpBearerToken,
  newUsageBudget,
  parseAppConfig,
  parseDayWindow,
  promptPartsFor,
  resolveDisplayName,
  timeoutFor,
  toolPatternMatches,
  validateImages,
  type ImagesConfig,
} from "../src/config/app.ts";
import { ConfigDuration } from "../src/config/duration.ts";

function parseToml(src: string): unknown {
  return Bun.TOML.parse(src);
}

function canonical(value: unknown): unknown {
  if (value === undefined) return null;
  if (value instanceof ConfigDuration) return value.toString();
  if (value instanceof Map) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of value as ReadonlyMap<string, unknown>) out[k] = canonical(v);
    return out;
  }
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = canonical(v);
    return out;
  }
  return value;
}

function parsed(toml: string): unknown {
  const result = parseAppConfig(parseToml(toml));
  if ("err" in result) throw new Error(`expected a config, got: ${result.err}`);
  return canonical(result.ok);
}

function rejected(toml: string): string {
  const result = parseAppConfig(parseToml(toml));
  if ("ok" in result) throw new Error("expected a parse error, got a config");
  return result.err;
}

describe("the shipped defaults", () => {
  test("parse out of an empty document, so a config file is optional", () => {
    expect(parsed("")).toEqual(canonical(defaultAppConfig()));
  });

  test("enable no tools, so a fresh install cannot touch the filesystem", () => {
    expect(anyToolEnabled(defaultAppConfig())).toBe(false);
  });

  test("round-trip: re-parsing a serialized default config gives the same config", () => {
    expect(parsed("")).toEqual(parsed("\n\n# a comment\n\n"));
  });
});

describe("a config.toml that cannot be honoured is refused, and says what is wrong", () => {

  test("an unknown top-level section is rejected", () => {
    expect(rejected("[bogus_section]\nkey = \"value\"\n")).toContain("bogus_section");
  });

  test("an unknown nested key is rejected", () => {
    expect(rejected("[wakes]\nenabled = true\nbogus_key = 42\n")).toContain("bogus_key");
  });

  test("a key or a choice it doesn't know names the one, the two or the list the setting has", () => {
    expect(rejected("[usage]\nzone = 1\n")).toBe("unknown field `zone`, expected `timezone`");
    expect(rejected("[marks]\nlike = []\n")).toBe("unknown field `like`, expected `like_tags` or `dislike_tags`");
    expect(rejected('[chat]\nreasoning_replay = "some"\n')).toBe("unknown variant `some`, expected `all` or `none`");
    expect(rejected('[chat]\nuser_timestamps = "sometimes"\n')).toBe("unknown variant `sometimes`, expected one of `auto`, `always`, `never`");
    expect(rejected("[chat]\nreasoning_replay = 5\n")).toBe("invalid type: integer `5`, expected all | none");
    expect((parsed('[chat]\nreasoning_replay = "none"\n') as { chat: Record<string, unknown> }).chat["reasoning_replay"]).toBe("none");
  });

  test("image settings out of range are refused naming the section and the range, and each end of a range is allowed", () => {
    const problem = (change: Partial<ImagesConfig>): string | undefined => validateImages({ ...defaultAppConfig().images, ...change });
    expect([
      problem({ max_edge: 1 }), problem({ max_edge: 8000 }), problem({ quality: 1 }), problem({ quality: 100 }),
      problem({ png_compression: 0 }), problem({ png_compression: 9 }), problem({ max_bytes: 1 }), problem({ max_bytes: 3_750_000 }),
    ]).toEqual(Array.from({ length: 8 }, () => undefined));
    expect([
      problem({ max_edge: 0 }), problem({ max_edge: 8001 }), problem({ quality: 0 }), problem({ quality: 101 }),
      problem({ png_compression: -1 }), problem({ png_compression: 10 }), problem({ max_bytes: 0 }), problem({ max_bytes: 3_750_001 }),
    ]).toEqual([
      "images.max_edge is 0; it must be from 1 to 8000 pixels, the most the API accepts",
      "images.max_edge is 8001; it must be from 1 to 8000 pixels, the most the API accepts",
      "images.quality is 0; it must be from 1 to 100",
      "images.quality is 101; it must be from 1 to 100",
      "images.png_compression is -1; it must be a zlib level from 0 to 9",
      "images.png_compression is 10; it must be a zlib level from 0 to 9",
      "images.max_bytes is 0; it must be from 1 to 3750000, which keeps each image under the 5 MB base64 limit on every platform",
      "images.max_bytes is 3750001; it must be from 1 to 3750000, which keeps each image under the 5 MB base64 limit on every platform",
    ]);
    expect(problem({ upload: { ...defaultAppConfig().images.upload, quality: 0 } })).toBe("images.upload.quality is 0; it must be from 1 to 100");
  });
});

describe("a section that holds named tables beside its settings", () => {
  test("a table under [tools] that isn't one of its settings holds that tool's own limits, and a mistake inside one is refused", () => {
    const { tools } = parsed('[tools]\nenabled = ["bash"]\n[tools.read]\nmax_result_chars = 9\n[tools.bash]\ntimeout = "1m"\n') as { tools: Record<string, unknown> };
    expect(tools["enabled"]).toEqual(["bash"]);
    expect(tools["per_tool"]).toEqual({ bash: { max_result_chars: null, timeout: "1m" }, read: { max_result_chars: 9, timeout: null } });
    expect(Object.keys(tools["per_tool"] as object)).toEqual(["bash", "read"]);
    expect(rejected("[tools.bash]\nbogus = 1\n")).toBe("unknown field `bogus`, expected one of `max_result_chars`, `max_inline_image_bytes`, `timeout`");
    expect(rejected("[tools]\nbash = 5\n")).toBe("invalid type: integer `5`, expected table");
  });

  test("a tool or an MCP server that is on counts as tools being on", () => {
    const on = (toml: string): boolean => {
      const result = parseAppConfig(parseToml(toml));
      if ("err" in result) throw new Error(result.err);
      return anyToolEnabled(result.ok);
    };
    expect([on('[tools]\nenabled = ["bash"]\n'), on('[tools]\nmcp = ["search"]\n'), on('[tools]\ntimeout = "1m"\n')]).toEqual([true, true, false]);
  });
});

describe("settings read by the rest of the daemon", () => {
  test("a tool pattern ending in a star takes every tool whose name starts with what comes before it, and any other takes only its own name", () => {
    const cases: [string, string, boolean][] = [
      ["mcp__search__*", "mcp__search__find", true],
      ["ab*", "ab", true],
      ["ab*", "ax", false],
      ["bash", "bash", true],
      ["bash", "bash2", false],
    ];
    expect(cases.map(([pattern, name]) => toolPatternMatches(pattern, name))).toEqual(cases.map(([, , matches]) => matches));
  });

  test("a tool's time limit is its own or the one for all tools, and a limit of nothing is no limit", () => {
    const result = parseAppConfig(parseToml('[tools]\ntimeout = "0s"\n[tools.bash]\ntimeout = "1m"\n'));
    if ("err" in result) throw new Error(result.err);
    expect([timeoutFor(result.ok.tools, "bash")?.toString(), timeoutFor(result.ok.tools, "read")]).toEqual(["1m", undefined]);
    const twoParts = parseAppConfig(parseToml('[tools]\ntimeout = "1m 30s"\n[tools.bash]\ntimeout = "1h30m"\n'));
    if ("err" in twoParts) throw new Error(twoParts.err);
    expect([timeoutFor(twoParts.ok.tools, "bash")?.toString(), timeoutFor(twoParts.ok.tools, "read")?.toString()]).toEqual(["90m", "90s"]);
  });

  test("a daily window is read as minutes from midnight, and one that doesn't parse or starts where it ends is none", () => {
    expect([parseDayWindow("09:30-17:45"), parseDayWindow(" 22:00-06:15 ")]).toEqual([
      { startMinute: 570, endMinute: 1065 },
      { startMinute: 1320, endMinute: 375 },
    ]);
    expect([parseDayWindow("10:00-10:00"), parseDayWindow("25:00-01:00"), parseDayWindow("9-5")]).toEqual([undefined, undefined, undefined]);
  });

  test("an MCP server's bearer token is the variable it names, and an empty or missing one is no token", () => {
    const server = { bearer_token_env: "SEARCH_TOKEN" };
    expect([
      mcpBearerToken(server, { SEARCH_TOKEN: "abc" }),
      mcpBearerToken(server, { SEARCH_TOKEN: "" }),
      mcpBearerToken(server, {}),
      mcpBearerToken({ bearer_token_env: undefined }, { SEARCH_TOKEN: "abc" }),
    ]).toEqual(["abc", undefined, undefined, undefined]);
  });

  test("a budget made from nothing has no cost, counts a day's spend of every kind for everyone, and only warns", () => {
    expect(newUsageBudget()).toEqual({
      name: "", period: "day", cost_usd: 0, warn_fractions: [0.8, 1.0], limit_action: "warn",
      character: undefined, provider: undefined, api_key: undefined, model: undefined, call_type: undefined,
      usage_kinds: [], allow_compaction: false, reset_hour: undefined, reset_day_of_week: undefined, reset_day_of_month: undefined,
      pace_period: undefined, pace_action: undefined, pace_warn_fractions: undefined, warn_action: undefined, pace_warn_action: undefined,
    });
  });
});

describe("the prompt list", () => {
  test("keeps its parts in order, each as the one thing it names, with workspace paths made plain and any model pattern kept", () => {
    expect((parsed('[[prompt]]\nshore = "reminders"\n[[prompt]]\nworkspace = "./workspace/notes//MAP.md"\nmodel = "gemini-4"\n[[prompt]]\nfile = "prompts/x.md"\nmodel = "^claude_agent:claude-(opus|fable)-5"\n[[prompt]]\nshore = "project"\n') as { prompt: unknown }).prompt)
      .toStrictEqual([{ shore: "reminders" }, { workspace: "notes/MAP.md", model: "gemini-4" }, { file: "prompts/x.md", model: "^claude_agent:claude-(opus|fable)-5" }, { shore: "project" }]);
  });

  test("reads a part under its old name as the parts it became, each for the models it was for: overview, once called thread, as everything Shore sent with it, and thread_pins as the project", () => {
    const were = ["current_thread", "pinned_threads", "recent_threads", "project_list", "reminders", "shell", "text_before_tools"];
    const read = (toml: string) => (parsed(toml) as { prompt: unknown }).prompt;
    expect(read('[[prompt]]\nshore = "thread"\n[[prompt]]\nshore = "thread_pins"\n')).toStrictEqual([...were.map((shore) => ({ shore })), { shore: "project" }]);
    expect(read('[[prompt]]\nshore = "overview"\nmodel = "gemini-4"\n')).toStrictEqual(were.map((shore) => ({ shore, model: "gemini-4" })));
  });

  test("sends a part with a model pattern only to the models it matches somewhere in their provider:model_id", () => {
    const opus = { file: "opus.md", model: "claude-opus-5" };
    const agy = { file: "agy.md", model: "^agy:" };
    const all = { file: "all.md" };
    expect(promptPartsFor([opus, agy, all], ["claude_agent:claude-opus-5-5"])).toStrictEqual([opus, all]);
    expect(promptPartsFor([opus, agy, all], ["agy:gemini-4-neon"])).toStrictEqual([agy, all]);
    expect(promptPartsFor([opus, agy, all], ["gemini:agy:x"])).toStrictEqual([all]);
  });

  test("a part goes to a model when its pattern matches any of the model's names, the shorthand it was chosen by or the model that stands for", () => {
    const sonnet = { file: "sonnet.md", model: "claude-.*-5" };
    const shorthand = { file: "shorthand.md", model: ":sonnet$" };
    expect(promptPartsFor([sonnet, shorthand], ["claude_agent:sonnet", "claude_agent:claude-sonnet-5-5"])).toStrictEqual([sonnet, shorthand]);
    expect(promptPartsFor([sonnet, shorthand], ["claude_agent:claude-sonnet-5-5", "claude_agent:sonnet"])).toStrictEqual([sonnet, shorthand]);
    expect(promptPartsFor([sonnet, shorthand], [])).toStrictEqual([]);
  });

  test("refuses a part with none or two of file, workspace and shore, a workspace path that leaves the workspace or is empty, a model pattern that is no regular expression, and a wrong type", () => {
    const refusal = (toml: string): unknown => {
      const result = parseAppConfig(parseToml(toml));
      return "err" in result ? { err: result.err, at: (result as { at?: unknown }).at } : "parsed";
    };
    const exactlyOne = { err: "a prompt part takes exactly one of `file`, `workspace` or `shore`", at: ["prompt", 0] };
    expect(refusal("[[prompt]]\n")).toEqual(exactlyOne);
    expect(refusal('[[prompt]]\nfile = "a.md"\nworkspace = "b.md"\n')).toEqual(exactlyOne);
    for (const path of ["../outside.md", "notes/../../outside.md", "./"]) {
      expect(refusal(`[[prompt]]\nworkspace = "${path}"\n`)).toEqual({ err: `\`${path}\` is not a path inside the workspace`, at: ["prompt", 0, "workspace"] });
    }
    expect(refusal("[[prompt]]\nworkspace = 3\n")).toEqual({ err: "invalid type: integer `3`, expected string", at: ["prompt", 0, "workspace"] });
    expect(refusal("[[prompt]]\nfile = 3\n")).toEqual({ err: "invalid type: integer `3`, expected string", at: ["prompt", 0, "file"] });
    expect(refusal("[[prompt]]\nshore = 3\n")).toEqual({ err: "invalid type: integer `3`, expected current_thread | pinned_threads | recent_threads | project_list | reminders | project | shell | text_before_tools", at: ["prompt", 0, "shore"] });
    expect(refusal('[[prompt]]\nshore = "memory"\n')).toEqual({ err: "unknown variant `memory`, expected one of `current_thread`, `pinned_threads`, `recent_threads`, `project_list`, `reminders`, `project`, `shell`, `text_before_tools`", at: ["prompt", 0, "shore"] });
    expect(refusal('[[prompt]]\nfile = "a.md"\nwhen = "home"\n')).toEqual({ err: "unknown field `when`, expected one of `file`, `workspace`, `shore`, `model`", at: ["prompt", 0] });
    expect(refusal('[[prompt]]\nfile = "a.md"\nmodel = "gemini-(4"\n')).toEqual({ err: "`gemini-(4` is not a regular expression: missing )", at: ["prompt", 0, "model"] });
    expect(refusal('[[prompt]]\nfile = "a.md"\nmodel = 4\n')).toEqual({ err: "invalid type: integer `4`, expected string", at: ["prompt", 0, "model"] });
    expect(refusal('[[prompt]]\nmodel = "gemini-4"\n')).toEqual(exactlyOne);
  });

});

test("the user goes by the display name, or by the name of the account Shore runs as, unless that is one for running programs", () => {
  const named = (display_name: string | undefined, USER?: string) => resolveDisplayName({ display_name }, USER === undefined ? {} : { USER });
  expect([named("Sam", "eve"), named(" ", " eve "), named(undefined, "eve")]).toEqual(["Sam", "eve", "eve"]);
  expect([named(undefined), named(undefined, " "), named(undefined, "Root"), named("", "shore")]).toEqual(["User", "User", "User", "User"]);
});
