import { required } from "../util/required.ts";
import { asList, optionsIn, subcommand, targeted, type ArgSpec, type Check, type CommandSpec, type OptionSpec, type Path } from "./spec.ts";
import type { Env } from "./terminal.ts";

export type Parsed =
  | { readonly kind: "run" | "help"; readonly path: Path; readonly values: ReadonlyMap<string, string | readonly string[] | true>; readonly fromEnv: ReadonlySet<string> }
  | { readonly kind: "mistake"; readonly path: Path; readonly message: string; readonly shape: Shape };

export type Shape = "usage" | "plain" | "misplaced";

export function valueLabel(option: OptionSpec): string {
  if (option.value === undefined) return "";
  if (option.missing === undefined) return ` <${option.value}>`;
  return option.spaced === true ? ` [<${option.value}>]` : `[=<${option.value}>]`;
}

export function spelled(option: OptionSpec): string {
  return `--${option.long}${valueLabel(option)}`;
}

export function argLabel(arg: ArgSpec): string {
  const name = `<${arg.name}>`;
  const shown = arg.optional === true ? `[${arg.name}]` : name;
  return arg.many === true ? `${shown}...` : shown;
}

const NEGATIVE = /^-\d+$/;

class Mistake extends Error {
  constructor(message: string, readonly shape: Shape = "usage") {
    super(message);
  }
}

function leadingOption(root: CommandSpec, name: string): OptionSpec | undefined {
  return root.options?.find((option) => option.heading !== undefined && (`--${option.long}` === name || `-${option.short ?? ""}` === name));
}

class Parser {
  readonly path: [CommandSpec, ...CommandSpec[]];
  #command: CommandSpec;
  readonly values = new Map<string, string | readonly string[] | true>();
  readonly fromEnv = new Set<string>();
  readonly #tokens: readonly string[];
  #at = 0;
  #position = 0;
  #rest = false;
  help = false;

  constructor(root: CommandSpec, tokens: readonly string[]) {
    this.path = [root];
    this.#command = root;
    this.#tokens = tokens;
  }

  run(): void {
    while (this.#at < this.#tokens.length) {
      const token = this.#tokens[this.#at] ?? "";
      this.#at += 1;
      if (this.#rest) this.#positional(token);
      else if (token === "--") this.#rest = true;
      else if (token.startsWith("--")) this.#long(token);
      else if (token.startsWith("-") && token !== "-" && !(NEGATIVE.test(token) && this.#nextArg()?.hyphens === true)) this.#shorts(token);
      else this.#word(token);
    }
  }

  #nextArg(): ArgSpec | undefined {
    return this.#command.args?.[this.#position];
  }

  #find(name: string, matches: (option: OptionSpec) => boolean): OptionSpec {
    const found = optionsIn(this.path).find(matches);
    if (found !== undefined) return found;
    const leading = leadingOption(this.path[0], name);
    if (leading !== undefined) throw new Mistake(`--${leading.long} has to come before the command\n\n  shore --${leading.long} <value> <command>`, "misplaced");
    throw new Mistake(`unexpected argument '${name}' found`);
  }

  #long(token: string): void {
    const equals = token.indexOf("=");
    const name = equals === -1 ? token : token.slice(0, equals);
    const option = this.#find(name, (candidate) => `--${candidate.long}` === name || candidate.aliases?.includes(name) === true);
    if (equals !== -1 && option.value === undefined) throw new Mistake(`unexpected value '${token.slice(equals + 1)}' for '${name}' found; no more were expected`, "plain");
    this.#set(option, equals === -1 ? undefined : token.slice(equals + 1));
  }

  #shorts(token: string): void {
    for (let index = 1; index < token.length; index++) {
      const letter = token.charAt(index);
      const option = this.#find(`-${letter}`, (candidate) => candidate.short === letter || candidate.aliases?.includes(`-${letter}`) === true);
      if (option.value !== undefined) {
        const attached = token.slice(index + 1);
        this.#set(option, attached === "" ? undefined : attached.replace(/^=/, ""));
        return;
      }
      this.#set(option, undefined);
    }
  }

  #set(option: OptionSpec, inline: string | undefined): void {
    if (option.long === "help") {
      this.help = true;
      return;
    }
    if (option.value === undefined) {
      this.values.set(option.long, true);
      return;
    }
    const value = inline ?? this.#missing(option) ?? this.#valueAfter(option);
    checkValue(option, value, spelled(option));
    const before = this.values.get(option.long);
    this.values.set(option.long, option.repeats === true ? [...asList(before), value] : value);
  }

  #missing(option: OptionSpec): string | undefined {
    const next = this.#tokens[this.#at];
    return option.spaced === true && next !== undefined && !next.startsWith("-") ? undefined : option.missing;
  }

  #valueAfter(option: OptionSpec): string {
    const next = this.#tokens[this.#at];
    if (next === undefined || (next.startsWith("-") && next !== "-" && option.hyphens !== true)) throw new Mistake(`a value is required for '${spelled(option)}' but none was supplied`, "plain");
    this.#at += 1;
    return next;
  }

  #word(token: string): void {
    const command = this.#command;
    const first = this.#position === 0;
    const named = first ? subcommand(command, token) : undefined;
    if (named !== undefined) {
      const given = command.exclusive === true ? command.options?.find((option) => this.values.has(option.long)) : undefined;
      if (given !== undefined) throw new Mistake(`the subcommand '${token}' cannot be used with '${spelled(given)}'`);
      this.#enter(named);
      return;
    }
    const target = first ? command.target : undefined;
    if (target !== undefined) {
      this.values.set(target.arg.name.toLowerCase(), token);
      this.#enter(targeted(target, token));
      return;
    }
    if (command.args === undefined && command.commands !== undefined) throw new Mistake(`unrecognized subcommand '${token}'`);
    this.#positional(token);
  }

  #enter(command: CommandSpec): void {
    this.path.push(command);
    this.#command = command;
  }

  #positional(token: string): void {
    const arg = this.#nextArg();
    if (arg === undefined) throw new Mistake(`unexpected argument '${token}' found`);
    checkValue(arg, token, `<${arg.name}>`);
    const key = arg.name.toLowerCase();
    if (arg.many === true) {
      const before = this.values.get(key);
      this.values.set(key, [...asList(before), token]);
      return;
    }
    this.values.set(key, token);
    this.#position += 1;
  }

  #label(key: string): string {
    const option = optionsIn(this.path).find((candidate) => candidate.long === key);
    return option === undefined ? argLabel(required(this.#command.args?.find((candidate) => candidate.name.toLowerCase() === key))) : spelled(option);
  }

  #needed(key: string): string {
    const option = optionsIn(this.path).find((candidate) => candidate.long === key);
    return option === undefined ? `<${key.toUpperCase()}>` : spelled(option);
  }

  finish(env: Env): void {
    for (const option of optionsIn(this.path)) {
      const clash = option.conflicts?.find((other) => this.values.has(option.long) && this.values.has(other));
      if (clash !== undefined) throw new Mistake(`the argument '${spelled(option)}' cannot be used with '${this.#label(clash)}'`);
    }
    for (const option of optionsIn(this.path)) {
      const needed = option.requires;
      if (needed !== undefined && this.values.has(option.long) && !this.values.has(needed)) throw new Mistake(`the following required arguments were not provided:\n  ${this.#needed(needed)}`);
    }
    for (const option of this.path.flatMap((command) => command.options ?? [])) {
      const fallback = option.env === undefined ? undefined : env[option.env];
      if (this.values.has(option.long) || fallback === undefined || fallback === "") continue;
      this.values.set(option.long, fallback);
      this.fromEnv.add(option.long);
    }
    for (const option of optionsIn(this.path)) {
      if (option.default !== undefined && !this.values.has(option.long)) this.values.set(option.long, option.default);
    }
    const missing = (this.#command.args ?? []).filter((arg) => (arg.optional !== true || (arg.unless !== undefined && !this.values.has(arg.unless))) && !this.values.has(arg.name.toLowerCase()));
    if (missing.length > 0) throw new Mistake(`the following required arguments were not provided:\n${missing.map((arg) => `  ${argLabel({ ...arg, optional: false })}`).join("\n")}`);
  }
}

function checkValue(spec: { readonly choices?: readonly string[]; readonly check?: Check }, value: string, label: string): void {
  const { choices, check } = spec;
  if (choices !== undefined && !choices.includes(value)) throw new Mistake(`invalid value '${value}' for '${label}'\n  [possible values: ${choices.join(", ")}]`, "plain");
  const problem = check?.(value);
  if (problem !== undefined) throw new Mistake(`invalid value '${value}' for '${label}': ${problem}`, "plain");
}

export function parse(root: CommandSpec, tokens: readonly string[], env: Env): Parsed {
  const parser = new Parser(root, tokens);
  try {
    parser.run();
    if (parser.help) return { kind: "help", path: parser.path, values: parser.values, fromEnv: parser.fromEnv };
    parser.finish(env);
    return { kind: "run", path: parser.path, values: parser.values, fromEnv: parser.fromEnv };
  } catch (error) {
    if (!(error instanceof Mistake)) throw error;
    return { kind: "mistake", path: parser.path, message: error.message, shape: error.shape };
  }
}
