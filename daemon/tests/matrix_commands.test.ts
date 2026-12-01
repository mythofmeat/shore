import { afterEach, describe, expect, test } from "bun:test";

import { parseInput, parseSettingValue, parseToggle, type BridgeInput } from "../src/connections/matrix/commands.ts";
import { startBridge, stopStartedBridges, textEvent } from "./support/matrix.ts";

const ROOM = "!room:example.org";

afterEach(async () => {
  await stopStartedBridges();
});

function command(name: string, args: Record<string, unknown> = {}): BridgeInput {
  return { kind: "command", name, args };
}

function answer(text: string): BridgeInput {
  return { kind: "reply", text };
}

function parsed(...typed: string[]) {
  return typed.map((line) => parseInput(line));
}

describe("what a line typed in a Matrix room becomes", () => {
  test("a line that doesn't start with ! is a message, kept exactly as typed", () => {
    expect(parsed("hello there", "  spaced out  ", "why not !status", "")).toEqual([
      { kind: "text", text: "hello there" },
      { kind: "text", text: "  spaced out  " },
      { kind: "text", text: "why not !status" },
      { kind: "text", text: "" },
    ]);
  });

  test("a command is found after leading spaces, in any case, and its name ends at the first space, tab or newline", () => {
    expect(parsed("  !status", "!STATUS", "!Model\tall", "!memory\ncats")).toEqual([
      command("status"),
      command("status"),
      command("list_models", { include_hidden: true }),
      command("memory", { query: "cats" }),
    ]);
  });

  test("!status, !usage, !tools, !regen, !cancel and !unbind ignore anything typed after them", () => {
    expect(parsed("!status now", "!usage", "!tools please", "!regen", "!cancel it", "!unbind ada")).toEqual([
      command("status"),
      command("usage"),
      command("tools"),
      { kind: "regen" },
      { kind: "cancel" },
      { kind: "unbind" },
    ]);
  });

  test("a command the bridge doesn't know goes to the daemon by name when nothing follows it", () => {
    expect(parsed("!export", "!Export_Thread")).toEqual([command("export"), command("export_thread")]);
  });

  test("a command the bridge doesn't know is refused when given arguments, pointing to !raw", () => {
    expect(parseInput("!export thread t1")).toEqual(
      answer(
        "`!export` takes no arguments through the bridge. " +
          'Send them as JSON with `!raw export {"key": "value"}`, or see `!help`.',
      ),
    );
  });

  test("!help answers in the room with the list of commands", () => {
    expect(parsed("!help", "!HELP me")).toEqual([
      { kind: "reply", text: expect.stringMatching(/^\*\*Shore bridge commands\*\*\n\n- `!bind \[character\]`/) as string },
      { kind: "reply", text: expect.stringMatching(/^\*\*Shore bridge commands\*\*\n/) as string },
    ]);
  });

  test("!bind names the character to bind, with all its words, or nothing to list them", () => {
    expect(parsed("!bind", "!bind ada", "!bind   Ada Lovelace  ")).toEqual([
      { kind: "bind", character: undefined },
      { kind: "bind", character: "ada" },
      { kind: "bind", character: "Ada Lovelace" },
    ]);
  });

  test("!view takes a key and an optional on or off", () => {
    expect(parsed("!view", "!view thinking", "!view  tools   OFF", "!view usage yes", "!view usage maybe")).toEqual([
      { kind: "view", key: undefined, value: undefined },
      { kind: "view", key: "thinking", value: undefined },
      { kind: "view", key: "tools", value: false },
      { kind: "view", key: "usage", value: true },
      { kind: "view", key: "usage", value: undefined },
    ]);
  });

  test("on, true, yes and 1 switch a view on, and off, false, no and 0 switch it off, in any case", () => {
    const words = ["on", "TRUE", "Yes", "1", "off", "False", "NO", "0", "maybe", ""];
    expect(words.map((word) => parseToggle(word))).toEqual([
      true,
      true,
      true,
      true,
      false,
      false,
      false,
      false,
      undefined,
      undefined,
    ]);
    expect(parseToggle(undefined)).toBeUndefined();
  });

  test("!character lists the characters, or switches to the one named", () => {
    expect(parsed("!character", "!character Bee")).toEqual([
      command("list_characters"),
      command("switch_character", { name: "Bee" }),
    ]);
  });

  test("!model lists the shown models, all of them, resets to the default, or switches to the one named", () => {
    expect(parsed("!model", "!model all", "!model reset", "!model default", "!model anthropic:claude-opus")).toEqual([
      command("list_models", { include_hidden: false }),
      command("list_models", { include_hidden: true }),
      command("reset_model"),
      command("reset_model"),
      command("switch_model", { name: "anthropic:claude-opus" }),
    ]);
  });

  test("!setting shows the sampler, or sets a key to the value after it, and a key alone is told how", () => {
    expect(
      parsed(
        "!setting",
        "!setting temperature",
        "!setting temperature 0.7",
        "!setting stop  end   of turn",
        "!setting thinking true",
        "!setting top_p reset",
      ),
    ).toEqual([
      command("model_settings"),
      answer("Usage: `!setting <key> <value>`, or `!setting <key> reset`."),
      command("set_model_setting", { key: "temperature", value: 0.7 }),
      command("set_model_setting", { key: "stop", value: "end of turn" }),
      command("set_model_setting", { key: "thinking", value: true }),
      command("set_model_setting", { key: "top_p", value: null }),
    ]);
  });

  test("a setting's value is cleared by reset, default, none or null, and is otherwise a boolean, a finite number or the text itself", () => {
    const raws = ["reset", "default", "none", "null", "true", "false", "0.7", "-3", "1e3", "", "high", "Infinity", "NaN"];
    expect(raws.map((raw) => parseSettingValue(raw))).toEqual([
      null,
      null,
      null,
      null,
      true,
      false,
      0.7,
      -3,
      1000,
      "",
      "high",
      "Infinity",
      "NaN",
    ]);
  });

  test("!memory searches for everything after it, and needs something to search for", () => {
    expect(parsed("!memory", "!memory cats and  dogs")).toEqual([
      answer("Usage: `!memory <query>`."),
      command("memory", { query: "cats and  dogs" }),
    ]);
  });

  test("!log asks for that many turns when given a whole number above zero, and for the default otherwise", () => {
    expect(parsed("!log", "!log 5", "!log 1", "!log 0", "!log -2", "!log 1.5", "!log lots")).toEqual([
      command("log"),
      command("log", { turns: 5 }),
      command("log", { turns: 1 }),
      command("log"),
      command("log"),
      command("log"),
      command("log"),
    ]);
  });

  test("!compact takes dry and keep <n> in any order", () => {
    expect(parsed("!compact", "!compact dry", "!compact dry_run", "!compact keep 4", "!compact keep 4 dry", "!compact dry  keep 2")).toEqual([
      command("compact"),
      command("compact", { dry_run: true }),
      command("compact", { dry_run: true }),
      command("compact", { keep_turns: 4 }),
      command("compact", { keep_turns: 4, dry_run: true }),
      command("compact", { dry_run: true, keep_turns: 2 }),
    ]);
  });

  test("!compact with a word it doesn't know, or keep without a whole number, is told how", () => {
    const usage = answer("Usage: `!compact [dry] [keep <n>]`.");
    expect(parsed("!compact now", "!compact dry now", "!compact keep", "!compact keep few", "!compact keep 2.5")).toEqual([
      usage,
      usage,
      usage,
      usage,
      usage,
    ]);
  });

  test("!delete deletes every reference after it, and needs at least one", () => {
    expect(parsed("!delete", "!delete m1", "!delete m1  m2")).toEqual([
      answer("Usage: `!delete <ref> [ref ...]`."),
      command("delete", { refs: ["m1"] }),
      command("delete", { refs: ["m1", "m2"] }),
    ]);
  });

  test("!edit replaces a message with everything after its reference, and needs both", () => {
    expect(parsed("!edit", "!edit m1", "!edit m1 a better   reply", "!edit ab cd")).toEqual([
      answer("Usage: `!edit <ref> <new content>`."),
      answer("Usage: `!edit <ref> <new content>`."),
      command("edit", { ref: "m1", content: "a better   reply" }),
      command("edit", { ref: "ab", content: "cd" }),
    ]);
  });

  test("!alt lists the alternatives, picks one by position above zero, or walks them by direction", () => {
    expect(
      parsed("!alt", "!alt list", "!alt 2", "!alt 1", "!alt next", "!alt prev", "!alt previous", "!alt first", "!alt last"),
    ).toEqual([
      command("list_alternatives"),
      command("list_alternatives"),
      command("alt", { position: 2 }),
      command("alt", { position: 1 }),
      command("alt", { direction: "next" }),
      command("alt", { direction: "prev" }),
      command("alt", { direction: "previous" }),
      command("alt", { direction: "first" }),
      command("alt", { direction: "last" }),
    ]);
  });

  test("!alt with no such position or direction is told how", () => {
    const usage = answer("Usage: `!alt [list|next|prev|first|last|<position>]`.");
    expect(parsed("!alt 0", "!alt 1.5", "!alt sideways")).toEqual([usage, usage, usage]);
  });

  test("!sys injects everything after it as a system note, and needs something to inject", () => {
    expect(parsed("!sys", "!sys Be brief.  Very brief.")).toEqual([
      answer("Usage: `!sys <text>`."),
      command("inject_system", { text: "Be brief.  Very brief." }),
    ]);
  });

  test("!raw sends any command, with a JSON object for its arguments", () => {
    expect(parsed("!raw", "!raw status", '!raw export_thread  {"thread": "t1", "limit": 2}', "!raw ab {}")).toEqual([
      answer("Usage: `!raw <command> [json]`."),
      command("status"),
      command("export_thread", { thread: "t1", limit: 2 }),
      command("ab"),
    ]);
  });

  test("!raw arguments that aren't valid JSON, or aren't a JSON object, are refused", () => {
    const notObject = answer("`!raw` arguments must be a JSON object.");
    expect(parsed("!raw x {bad", "!raw x null", "!raw x [1]", "!raw x 5", '!raw x "s"')).toEqual([
      { kind: "reply", text: expect.stringMatching(/^`!raw` needs valid JSON arguments: SyntaxError: ./) as string },
      notObject,
      notObject,
      notObject,
      notObject,
    ]);
  });
});

describe("commands typed in a bound room", () => {
  test("reach the room's character as the daemon commands they stand for, each with its own request id", async () => {
    const { bot, daemon } = await startBridge({ bound: [[ROOM, "ada"]] });
    const typed = ["!model all", "!setting temperature 0.7", "!compact dry keep 3", '!raw export_thread {"thread": "t1"}'];
    for (const line of typed) await bot.hear(textEvent(ROOM, line));
    expect(daemon.session("ada").received).toEqual([
      { type: "command", rid: "matrix-1", name: "list_models", args: { include_hidden: true } },
      { type: "command", rid: "matrix-2", name: "set_model_setting", args: { key: "temperature", value: 0.7 } },
      { type: "command", rid: "matrix-3", name: "compact", args: { dry_run: true, keep_turns: 3 } },
      { type: "command", rid: "matrix-4", name: "export_thread", args: { thread: "t1" } },
    ]);
    expect(bot.posted).toEqual([]);
  });

  test("that are typed wrong are answered in the room with how to use them, and the daemon hears nothing", async () => {
    const { bot, daemon } = await startBridge({ bound: [[ROOM, "ada"]] });
    for (const line of ["!setting temperature", "!alt sideways", "!export thread t1", "!raw x [1]"]) {
      await bot.hear(textEvent(ROOM, line));
    }
    expect(bot.notices(ROOM)).toEqual([
      "Usage: `!setting <key> <value>`, or `!setting <key> reset`.",
      "Usage: `!alt [list|next|prev|first|last|<position>]`.",
      '`!export` takes no arguments through the bridge. Send them as JSON with `!raw export {"key": "value"}`, or see `!help`.',
      "`!raw` arguments must be a JSON object.",
    ]);
    expect(daemon.session("ada").received).toEqual([]);
  });
});
