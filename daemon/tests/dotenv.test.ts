import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DotenvError, parseDotenv, prepareDotenv } from "../src/config/dotenv.ts";
import { loadConfig, loadRawConfigTable } from "../src/config/loader.ts";
import { shoreLog } from "../src/log.ts";
import { restoreTestEnv, unsetTestEnv } from "./support/env.ts";

afterEach(() => { restoreTestEnv(); });

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "shore-dotenv-"));
}

const parse = (text: string, env: Record<string, string> = {}) =>
  parseDotenv(text, (name) => env[name]);

describe("parseDotenv", () => {
  test("whatever follows a quoted value on its line is ignored, and the next line still reads", () => {
    expect(parseDotenv('A="x" trailing words\nB=y\n', () => undefined)).toEqual([["A", "x"], ["B", "y"]]);
  });

  test("blank lines and spaces at the end of the file, and an empty last value, are fine", () => {
    expect(parseDotenv("A=1\n  \n\t \n  ", () => undefined)).toEqual([["A", "1"]]);
    expect(parseDotenv("A=1\nB=", () => undefined)).toEqual([["A", "1"], ["B", ""]]);
    expect(parseDotenv("A=   spaced\nB= one\nC=\t\t \ttabs", () => undefined)).toEqual([["A", "spaced"], ["B", "one"], ["C", "tabs"]]);
    expect(parseDotenv("export\t \tA=1", () => undefined)).toEqual([["A", "1"]]);
  });

  test("a line without '=', even the last one, or with nothing before it, is an error", () => {
    expect(() => parseDotenv("A=1\nB", () => undefined)).toThrow("line has no '=': B");
    expect(() => parseDotenv("B\nA=1", () => undefined)).toThrow("line has no '=': B");
    expect(() => parseDotenv("=value", () => undefined)).toThrow("line has an empty key");
    expect(() => parseDotenv("export", () => undefined)).toThrow("line has no '=': export");
  });

  test("plain assignments, in file order", () => {
    expect(parse("A=1\nB=2\n")).toEqual([
      ["A", "1"],
      ["B", "2"],
    ]);
  });

  test("blank lines and comments are skipped", () => {
    expect(parse("\n# a comment\n\nA=1\n   # indented\nB=2")).toEqual([
      ["A", "1"],
      ["B", "2"],
    ]);
  });

  test("a trailing line without a newline still counts", () => {
    expect(parse("A=1")).toEqual([["A", "1"]]);
  });

  test("`export` and whitespace around `=` are accepted", () => {
    expect(parse("export A=1\n  B  =  2\n")).toEqual([
      ["A", "1"],
      ["B", "2"],
    ]);
  });

  test("`export` is only stripped as a whole word", () => {
    expect(parse("exported=1\n")).toEqual([["exported", "1"]]);
  });

  test("an empty value is an empty string, not a skip", () => {
    expect(parse("A=\nB=2\n")).toEqual([
      ["A", ""],
      ["B", "2"],
    ]);
  });

  test("trailing whitespace is dropped from an unquoted value", () => {
    expect(parse("A=1   \n")).toEqual([["A", "1"]]);
  });

  test("a `#` after whitespace starts a comment; one inside the value does not", () => {
    expect(parse("A=a #b\n")).toEqual([["A", "a"]]);
    expect(parse("A=a#b\n")).toEqual([["A", "a#b"]]);
  });

  test("single quotes are literal — no escapes, no substitution", () => {
    expect(parse("A='no $SUB and \\n raw'\n", { SUB: "x" })).toEqual([
      ["A", "no $SUB and \\n raw"],
    ]);
  });

  test("double quotes take escapes", () => {
    expect(parse('A="line\\nbreak\\ttab"\n')).toEqual([["A", "line\nbreak\ttab"]]);
  });

  test("a quoted value may contain what would otherwise end the line", () => {
    expect(parse('A="a # b"\nB=2\n')).toEqual([
      ["A", "a # b"],
      ["B", "2"],
    ]);
  });

  test("quoted values may span newlines", () => {
    expect(parse("A='one\ntwo'\n")).toEqual([["A", "one\ntwo"]]);
    expect(parse('A="one\ntwo"\n')).toEqual([["A", "one\ntwo"]]);
  });

  test("a quoted value that ends in a newline still lets the next line read", () => {
    expect(parse("A='one\n'\nB=2")).toEqual([["A", "one\n"], ["B", "2"]]);
    expect(parse('A="one\n"\nB=2')).toEqual([["A", "one\n"], ["B", "2"]]);
  });

  test("double quotes take the escapes for a carriage return, a form feed and a backspace, and substitute", () => {
    expect(parse('A="\\r\\f\\b"\nB="x${C}y$C-"', { C: "c" })).toEqual([["A", "\r\f\b"], ["B", "xcyc-"]]);
  });

  test("an unquoted value keeps the spaces inside it, once each, and a backslash at the very end is dropped", () => {
    expect(parse("A=two  words here \nB=x\\")).toEqual([["A", "two  words here"], ["B", "x"]]);
  });

  test("anything after a closing quote is a comment", () => {
    expect(parse('A="v" # trailing\nB=2\n')).toEqual([
      ["A", "v"],
      ["B", "2"],
    ]);
  });

  test("substitution reads earlier pairs first, then the environment", () => {
    expect(parse("A=base\nB=$A/sub\nC=${OUTER}!\n", { OUTER: "env", A: "shadowed" })).toEqual([
      ["A", "base"],
      ["B", "base/sub"],
      ["C", "env!"],
    ]);
  });

  test("an unset name expands to empty", () => {
    expect(parse("A=[$NOPE]\n")).toEqual([["A", "[]"]]);
  });

  test("a name is letters, digits and underscores not starting with a digit, and may end the file", () => {
    expect(parse("A=$za9Z0_\nB=$1x\nC=$za9Z0_", { za9Z0_: "set" })).toEqual([["A", "set"], ["B", "$1x"], ["C", "set"]]);
  });

  test("braces name nothing when empty, and a brace left open is literal", () => {
    expect(parse("A=${}\nB=${open\nC=1", { open: "x" })).toEqual([["A", ""], ["B", "${open"], ["C", "1"]]);
  });

  test("an escaped `$` is literal, and so is one that names nothing", () => {
    expect(parse("A=\\$NOPE\nB=pa$$word\nC=100$\n", { NOPE: "x" })).toEqual([
      ["A", "$NOPE"],
      ["B", "pa$"],
      ["C", "100$"],
    ]);
  });

  test("a key repeated later in the file wins", () => {
    const pairs = parse("A=first\nA=second\n");
    expect(pairs.at(-1)).toEqual(["A", "second"]);
  });

  test("a line with no `=` is an error", () => {
    expect(() => parse("JUST_A_NAME\n")).toThrow(DotenvError);
    let refusal = "";
    try { parse("JUST_A_NAME\n"); } catch (error) { refusal = String(error); }
    expect(refusal).toBe("DotenvError: line has no '=': JUST_A_NAME");
  });

  test("an unterminated quote is an error", () => {
    expect(() => parse("A='unclosed\n")).toThrow(DotenvError);
    expect(() => parse('A="unclosed\n')).toThrow(DotenvError);
  });

  test("a realistic secrets file parses as written", () => {
    const text = [
      "# MOONSHOT_API_KEY=disabled",
      "ANTHROPIC_API_KEY=sk-ant-api03-AbC_dEf-123",
      "OPENROUTER_API_KEY=sk-or-v1-9f8e#7d6c",
      "",
      "TAVILY_API_KEY=tvly-Xy_Z-42   ",
    ].join("\n");
    expect(parse(text)).toEqual([
      ["ANTHROPIC_API_KEY", "sk-ant-api03-AbC_dEf-123"],
      ["OPENROUTER_API_KEY", "sk-or-v1-9f8e#7d6c"],
      ["TAVILY_API_KEY", "tvly-Xy_Z-42"],
    ]);
  });
});

describe("prepareDotenv", () => {
  test("the file overrides what is already set once adopted, and not before", () => {
    const root = tempDir();
    const path = join(root, ".env");
    writeFileSync(path, "A=from_file\nB=new\n");

    const target: Record<string, string | undefined> = { A: "from_process" };
    const candidate = prepareDotenv(path, target);
    expect([candidate.keys, { ...target }]).toEqual([["A", "B"], { A: "from_process" }]);
    candidate.adopt();
    expect(target).toEqual({ A: "from_file", B: "new" });
  });

  test("substitution can read a variable the process was started with", () => {
    const root = tempDir();
    const path = join(root, ".env");
    writeFileSync(path, "DERIVED=$BASE/x\n");

    const target: Record<string, string | undefined> = { BASE: "/root" };
    prepareDotenv(path, target).adopt();
    expect(target.DERIVED).toBe("/root/x");
  });

  test("a file that does not parse applies nothing", () => {
    const root = tempDir();
    const path = join(root, ".env");
    writeFileSync(path, "GOOD=1\nBROKEN\n");

    const target: Record<string, string | undefined> = {};
    expect(() => prepareDotenv(path, target)).toThrow(DotenvError);
    expect(target.GOOD).toBeUndefined();
  });

  test("a missing file sets nothing, and one that can't be read is refused saying why", () => {
    const root = tempDir();
    mkdirSync(join(root, "folder.env"));
    expect(prepareDotenv(join(root, "missing.env"), {}).keys).toEqual([]);
    let refusal: unknown;
    try { prepareDotenv(join(root, "folder.env"), {}); } catch (error) { refusal = error; }
    expect([refusal instanceof DotenvError, (refusal as Error).message.startsWith("EISDIR")]).toEqual([true, true]);
  });

  test("adopting a second time changes nothing", () => {
    const root = tempDir();
    const path = join(root, ".env");
    writeFileSync(path, "A=from_file\n");

    const target: Record<string, string | undefined> = {};
    const candidate = prepareDotenv(path, target);
    candidate.adopt();
    target.A = "changed";
    candidate.adopt();
    expect(target).toEqual({ A: "changed" });
  });

  test("a file read again gives back what a key it no longer sets held before it, unless something else has changed that key since", () => {
    const root = tempDir();
    const path = join(root, ".env");
    writeFileSync(path, "KEPT=1\nGONE=2\nMOVED=3\nNEW=4\n");
    const target: Record<string, string | undefined> = { KEPT: "kept before", GONE: "gone before", MOVED: "moved before" };
    prepareDotenv(path, target).adopt();
    target.MOVED = "changed";

    writeFileSync(path, "KEPT=10\nSEEN=$GONE\n");
    prepareDotenv(path, target).adopt();
    expect(target).toStrictEqual({ KEPT: "10", GONE: "gone before", MOVED: "changed", SEEN: "gone before" });
  });
});

describe("loadRawConfigTable", () => {
  function load(root: string, target: Record<string, string | undefined>) {
    const warnings: string[] = [];
    loadRawConfigTable(join(root, "config.toml"), {
      env: { SHORE_CONFIG_DIR: root },
      envTarget: target,
      onWarn: (message) => warnings.push(message),
    });
    return warnings;
  }

  test("`.env` beside the config is loaded into the environment", () => {
    const root = tempDir();
    writeFileSync(join(root, "config.toml"), "");
    writeFileSync(join(root, ".env"), "SHORE_TEST_DOTENV_VAR_1234=hello_from_dotenv\n");

    const target: Record<string, string | undefined> = {};
    expect(load(root, target)).toEqual([]);
    expect(target.SHORE_TEST_DOTENV_VAR_1234).toBe("hello_from_dotenv");
  });

  test("provider keys reach the environment the credential layer reads", () => {
    const root = tempDir();
    writeFileSync(join(root, "config.toml"), "");
    writeFileSync(
      join(root, ".env"),
      "ANTHROPIC_API_KEY=sk-ant-test\nOPENROUTER_API_KEY=sk-or-test\n",
    );

    const target: Record<string, string | undefined> = {};
    load(root, target);
    expect(target.ANTHROPIC_API_KEY).toBe("sk-ant-test");
    expect(target.OPENROUTER_API_KEY).toBe("sk-or-test");
  });

  test("no `.env` file is fine", () => {
    const root = tempDir();
    writeFileSync(join(root, "config.toml"), "");

    const target: Record<string, string | undefined> = {};
    expect(load(root, target)).toEqual([]);
    expect(target).toEqual({});
  });

  test("a broken `.env` warns and is skipped, rather than failing the load", () => {
    const root = tempDir();
    writeFileSync(join(root, "config.toml"), "");
    writeFileSync(join(root, ".env"), "NOT_AN_ASSIGNMENT\n");

    const target: Record<string, string | undefined> = {};
    expect(load(root, target)).toEqual(["Failed to load .env file"]);
    expect(target).toEqual({});
  });

  test("the warning for a `.env` that won't load names the file and what is wrong with it", () => {
    const root = tempDir();
    writeFileSync(join(root, "config.toml"), "");
    writeFileSync(join(root, ".env"), "NOT_AN_ASSIGNMENT\n");
    const fields: (readonly (readonly [string, string])[])[] = [];
    loadRawConfigTable(join(root, "config.toml"), { env: { SHORE_CONFIG_DIR: root }, envTarget: {}, onWarn: (_message, given) => fields.push(given) });
    expect(fields).toEqual([[["path", join(root, ".env")], ["error", "line has no '=': NOT_AN_ASSIGNMENT"]]]);
  });

  test("a `.env` that sets anything is logged with how many variables it set, and one that sets nothing is not", () => {
    const logged = spyOn(shoreLog, "info").mockImplementation(() => {});
    try {
      const counts = [0, 1, 2].map((count) => {
        const root = tempDir();
        writeFileSync(join(root, "config.toml"), "");
        writeFileSync(join(root, ".env"), Array.from({ length: count }, (_, at) => `V${String(at)}=x\n`).join(""));
        logged.mockClear();
        load(root, {});
        return logged.mock.calls.map((call) => String(call[0]).replace(root, "<root>"));
      });
      expect(counts).toEqual([[], ["shore: loaded 1 variables from <root>/.env"], ["shore: loaded 2 variables from <root>/.env"]]);
    } finally {
      logged.mockRestore();
    }
  });

  test("loading the whole config puts the `.env` into the environment at once unless asked to wait", () => {
    const name = "SHORE_TEST_DOTENV_ADOPTED";
    unsetTestEnv(name);
    const root = tempDir();
    writeFileSync(join(root, "config.toml"), "");
    writeFileSync(join(root, ".env"), `${name}=now\n`);
    const waiting = loadConfig(join(root, "config.toml"), { env: { SHORE_CONFIG_DIR: root }, onWarn: () => {}, deferEnvironment: true });
    const before = process.env[name];
    waiting.adoptEnvironment?.();
    const adopted = process.env[name];
    unsetTestEnv(name);
    loadConfig(join(root, "config.toml"), { env: { SHORE_CONFIG_DIR: root }, onWarn: () => {} });
    expect([before, adopted, process.env[name]]).toEqual([undefined, "now", "now"]);
  });

  test("the config table still loads with a `.env` present", () => {
    const root = tempDir();
    writeFileSync(join(root, "config.toml"), "[chat]\ndisplay_name = \"eve\"\n");
    writeFileSync(join(root, ".env"), "A=1\n");

    const raw = loadRawConfigTable(join(root, "config.toml"), {
      env: { SHORE_CONFIG_DIR: root },
      envTarget: {},
      onWarn: () => {},
    });
    expect(raw.table).toEqual({ chat: { display_name: "eve" } });
  });
});
