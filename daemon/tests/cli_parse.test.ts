import { describe, expect, test } from "bun:test";

import { ROOT } from "../src/cli/commands.ts";
import { argLabel, parse, spelled, type Parsed } from "../src/cli/parse.ts";
import { asList, flag, list, optionsIn, text, type CommandSpec } from "../src/cli/spec.ts";
import { FIXTURE } from "./support/cli_fixture.ts";

function ran(parsed: Parsed): { path: string[]; values: Record<string, unknown>; fromEnv: string[] } {
  if (parsed.kind === "mistake") throw new Error(`expected a run, got the mistake ${parsed.message}`);
  return { path: parsed.path.map((command) => command.name), values: Object.fromEntries(parsed.values), fromEnv: [...parsed.fromEnv] };
}

function mistake(parsed: Parsed): { message: string; shape: string; path: string[] } {
  if (parsed.kind !== "mistake") throw new Error(`expected a mistake, got ${parsed.kind}`);
  return { message: parsed.message, shape: parsed.shape, path: parsed.path.map((command) => command.name) };
}

const run = (tokens: readonly string[], env: Record<string, string> = {}): ReturnType<typeof ran> => ran(parse(FIXTURE, tokens, env));
const wrong = (tokens: readonly string[], env: Record<string, string> = {}): ReturnType<typeof mistake> => mistake(parse(FIXTURE, tokens, env));

describe("parsing a command line", () => {
  test("leading options come before the command, spelled long, short, with = or attached", () => {
    for (const leading of [["--character", "ada"], ["--character=ada"], ["-c", "ada"], ["-cada"], ["-c=ada"]]) {
      expect(run([...leading, "say", "bo"])).toEqual({ path: ["shore", "say"], values: { character: "ada", who: "bo" }, fromEnv: [] });
    }
    expect(run(["--addr", "x", "-V"]).values).toEqual({ addr: "x", version: true });
  });

  test("an option missing from the line comes from its environment variable, unless that is empty", () => {
    expect(run(["say", "bo"], { SHORE_CHARACTER: "ada" })).toEqual({ path: ["shore", "say"], values: { who: "bo", character: "ada" }, fromEnv: ["character"] });
    expect(run(["-c", "cy", "say", "bo"], { SHORE_CHARACTER: "ada" })).toMatchObject({ values: { character: "cy" }, fromEnv: [] });
    expect(run(["say", "bo"], { SHORE_CHARACTER: "" })).toEqual({ path: ["shore", "say"], values: { who: "bo" }, fromEnv: [] });
  });

  test("a global option after the command is taken as if it came first, in any spelling", () => {
    expect(run(["say", "bo", "--addr", "x"])).toEqual({ path: ["shore", "say"], values: { who: "bo", addr: "x" }, fromEnv: [] });
    expect(run(["say", "--addr=x", "bo"]).values).toEqual({ addr: "x", who: "bo" });
    expect(run(["group", "inner", "-c", "ada"]).values).toEqual({ character: "ada" });
  });

  test("an option the command doesn't have is unexpected, and so is one only its parent has", () => {
    expect(wrong(["say", "--nope"])).toEqual({ message: "unexpected argument '--nope' found", shape: "usage", path: ["shore", "say"] });
    expect(wrong(["say", "-z"])).toEqual({ message: "unexpected argument '-z' found", shape: "usage", path: ["shore", "say"] });
    expect(wrong(["--json"])).toMatchObject({ message: "unexpected argument '--json' found", path: ["shore"] });
    expect(wrong(["group", "inner", "--plain"])).toMatchObject({ message: "unexpected argument '--plain' found", path: ["shore", "group", "inner"] });
    expect(wrong(["say", "bo", "--version"])).toEqual({ message: "unexpected argument '--version' found", shape: "usage", path: ["shore", "say"] });
    expect(wrong(["say", "-V"])).toMatchObject({ message: "unexpected argument '-V' found", shape: "usage" });
  });

  test("an option that takes a value needs one, and a flag takes none", () => {
    expect(wrong(["say", "bo", "--tag"])).toEqual({ message: "a value is required for '--tag <TAG>' but none was supplied", shape: "plain", path: ["shore", "say"] });
    expect(wrong(["say", "bo", "--tag", "--quiet"])).toMatchObject({ message: "a value is required for '--tag <TAG>' but none was supplied" });
    expect(run(["say", "bo", "--tag", "-"]).values).toEqual({ who: "bo", tag: ["-"] });
    expect(wrong(["say", "bo", "--quiet=yes"])).toEqual({ message: "unexpected value 'yes' for '--quiet' found; no more were expected", shape: "plain", path: ["shore", "say"] });
  });

  test("a value outside an option's or argument's choices is refused with the choices", () => {
    expect(wrong(["say", "bo", "--mode", "shout"])).toEqual({ message: "invalid value 'shout' for '--mode <MODE>'\n  [possible values: loud, soft]", shape: "plain", path: ["shore", "say"] });
    expect(run(["say", "bo", "-m", "soft"]).values).toEqual({ who: "bo", mode: "soft" });
    expect(wrong(["group", "inner", "c"])).toEqual({ message: "invalid value 'c' for '<NAME>'\n  [possible values: a, b]", shape: "plain", path: ["shore", "group", "inner"] });
  });

  test("a repeating option collects its values, and any other keeps its last", () => {
    expect(run(["say", "bo", "--tag", "a", "-g", "b", "--tag=c"]).values).toEqual({ who: "bo", tag: ["a", "b", "c"] });
    expect(run(["say", "bo", "-m", "loud", "--mode", "soft"]).values).toEqual({ who: "bo", mode: "soft" });
  });

  test("short flags cluster, and the first that takes a value takes the rest of the word or the next one", () => {
    expect(run(["say", "-qg", "x", "bo"]).values).toEqual({ quiet: true, tag: ["x"], who: "bo" });
    expect(run(["say", "-qgx", "bo"]).values).toEqual({ quiet: true, tag: ["x"], who: "bo" });
    expect(wrong(["say", "-qz"])).toMatchObject({ message: "unexpected argument '-z' found" });
  });

  test("arguments fill in order, the last can take many, and after -- everything is an argument", () => {
    expect(run(["say", "bo", "one", "two"]).values).toEqual({ who: "bo", words: ["one", "two"] });
    expect(run(["say", "--", "-bo", "--quiet", "say"]).values).toEqual({ who: "-bo", words: ["--quiet", "say"] });
    expect(run(["say", "-"]).values).toEqual({ who: "-" });
    expect(wrong(["group", "inner", "a", "b"])).toEqual({ message: "unexpected argument 'b' found", shape: "usage", path: ["shore", "group", "inner"] });
  });

  test("a missing argument is named, and an optional one may be left out", () => {
    expect(wrong(["say"])).toEqual({ message: "the following required arguments were not provided:\n  <WHO>", shape: "usage", path: ["shore", "say"] });
    expect(run(["group", "inner"])).toEqual({ path: ["shore", "group", "inner"], values: {}, fromEnv: [] });
  });

  test("a word that names no subcommand of a command with only subcommands is refused", () => {
    expect(wrong(["nope"])).toEqual({ message: "unrecognized subcommand 'nope'", shape: "usage", path: ["shore"] });
    expect(wrong(["group", "nope"])).toMatchObject({ message: "unrecognized subcommand 'nope'", path: ["shore", "group"] });
    expect(wrong(["group", "--", "inner"])).toEqual({ message: "unexpected argument 'inner' found", shape: "usage", path: ["shore", "group"] });
    expect(mistake(parse(ROOT, ["devices", "link", "extra"], {}))).toEqual({ message: "unexpected argument 'extra' found", shape: "usage", path: ["shore", "devices", "link"] });
  });

  test("an option marked to pass down works below its command, before or after the subcommand", () => {
    expect(run(["group", "inner", "--json"]).values).toEqual({ json: true });
    expect(run(["group", "--json", "inner", "a"]).values).toEqual({ json: true, name: "a" });
    expect(run(["say", "bo", "--secret"]).values).toEqual({ who: "bo", secret: true });
  });

  test("help asked for anywhere wins over what is missing or wrong after it", () => {
    for (const tokens of [["say", "--help"], ["say", "-h"], ["say", "-qh"], ["say", "bo", "-h"]]) {
      expect(parse(FIXTURE, tokens, {})).toMatchObject({ kind: "help", path: [FIXTURE, expect.objectContaining({ name: "say" })] });
    }
    expect(parse(FIXTURE, ["-h"], {})).toMatchObject({ kind: "help", path: [FIXTURE] });
    expect(parse(FIXTURE, ["say", "--help"], {})).toEqual({ kind: "help", path: [FIXTURE, FIXTURE.commands?.[0] as CommandSpec], values: new Map(), fromEnv: new Set() });
    expect(parse(FIXTURE, ["say", "-h", "--nope"], {}).kind).toBe("mistake");
  });

  test("a failure that isn't a mistake on the line is passed on", () => {
    const unreadable = { get SHORE_CHARACTER(): string { throw new Error("the environment can't be read"); } };
    expect(() => parse(FIXTURE, ["say", "bo"], unreadable)).toThrow("the environment can't be read");
  });

  test("the real table takes devices' --json only before its subcommand", () => {
    expect(ran(parse(ROOT, ["devices", "--json", "link"], {})).values).toEqual({ json: true });
    expect(mistake(parse(ROOT, ["devices", "link", "--json"], {})).message).toBe("unexpected argument '--json' found");
    expect(mistake(parse(ROOT, ["completions", "elvish"], {})).message).toBe("invalid value 'elvish' for '<SHELL>'\n  [possible values: bash, fish, zsh]");
  });
});

describe("reading what was parsed", () => {
  test("text, flags and lists read their own kind and nothing else", () => {
    const parsed = { values: new Map<string, string | readonly string[] | true>([["name", "ada"], ["json", true], ["tags", ["a", "b"]]]) };
    expect([text(parsed, "name"), text(parsed, "json"), text(parsed, "tags"), text(parsed, "none")]).toEqual(["ada", undefined, undefined, undefined]);
    expect([flag(parsed, "json"), flag(parsed, "name"), flag(parsed, "none")]).toEqual([true, false, false]);
    expect([list(parsed, "tags"), list(parsed, "name"), list(parsed, "json"), list(parsed, "none")]).toEqual([["a", "b"], [], [], []]);
    expect(asList(undefined)).toEqual([]);
  });

  test("options below a command are its own, then those passed down to it, then the global ones, then help", () => {
    const group = FIXTURE.commands?.[1] as CommandSpec;
    const inner = group.commands?.[0] as CommandSpec;
    expect(optionsIn([FIXTURE, group, inner]).map((option) => option.long)).toEqual(["json", "character", "addr", "help"]);
    expect(optionsIn([FIXTURE, group]).map((option) => option.long)).toEqual(["json", "plain", "character", "addr", "help"]);
    expect(optionsIn([FIXTURE]).map((option) => option.long)).toEqual(["character", "addr", "version", "help"]);
    const option = (long: string, inherited?: true): { long: string; help: string; inherited?: true } => ({ long, help: "", ...(inherited === undefined ? {} : { inherited }) });
    const leaf: CommandSpec = { name: "leaf", about: "", options: [option("own")] };
    const middle: CommandSpec = { name: "middle", about: "", options: [option("kept", true), option("local")], commands: [leaf] };
    const root: CommandSpec = { name: "root", about: "", options: [option("everywhere", true), option("top")], commands: [middle] };
    expect(optionsIn([root, middle, leaf]).map((found) => found.long)).toEqual(["own", "everywhere", "kept", "help"]);
  });

  test("options and arguments are spelled as help and errors show them", () => {
    expect([spelled({ long: "tag", value: "TAG", help: "" }), spelled({ long: "quiet", help: "" })]).toEqual(["--tag <TAG>", "--quiet"]);
    expect([argLabel({ name: "WHO", help: "" }), argLabel({ name: "NAME", help: "", optional: true }), argLabel({ name: "WORDS", help: "", optional: true, many: true }), argLabel({ name: "IDS", help: "", many: true })])
      .toEqual(["<WHO>", "[NAME]", "[WORDS]...", "<IDS>..."]);
  });
});
