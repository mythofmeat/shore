import type { Terminal } from "./terminal.ts";

export type Completes = "characters" | "threads";

export interface OptionSpec {
  readonly long: string;
  readonly short?: string;
  readonly value?: string;
  readonly help: string;
  readonly env?: string;
  readonly completes?: Completes;
  readonly choices?: readonly string[];
  readonly repeats?: boolean;
  readonly hidden?: boolean;
  readonly inherited?: boolean;
  readonly heading?: string;
}

export interface ArgSpec {
  readonly name: string;
  readonly help: string;
  readonly optional?: boolean;
  readonly many?: boolean;
  readonly completes?: Completes;
  readonly choices?: readonly string[];
}

export type Path = readonly [CommandSpec, ...CommandSpec[]];

export interface Invocation {
  readonly path: Path;
  readonly values: ReadonlyMap<string, string | readonly string[] | true>;
  readonly leading: Leading;
  readonly terminal: Terminal;
}

export interface Leading {
  readonly character: string | undefined;
  readonly thread: string | undefined;
  readonly threadFromEnv: boolean;
  readonly addr: string | undefined;
}

export interface CommandSpec {
  readonly name: string;
  readonly about: string;
  readonly more?: string;
  readonly options?: readonly OptionSpec[];
  readonly args?: readonly ArgSpec[];
  readonly commands?: readonly CommandSpec[];
  readonly hidden?: boolean;
  readonly readsThread?: boolean;
  readonly run?: (invocation: Invocation) => Promise<void>;
}

export const HELP_OPTION: OptionSpec = { long: "help", short: "h", help: "Print help" };

type Given = Pick<Invocation, "values">;

export function text(invocation: Given, name: string): string | undefined {
  const value = invocation.values.get(name);
  return typeof value === "string" ? value : undefined;
}

export function flag(invocation: Given, name: string): boolean {
  return invocation.values.get(name) === true;
}

export function asList(value: string | readonly string[] | true | undefined): readonly string[] {
  return typeof value === "object" ? value : [];
}

export function list(invocation: Given, name: string): readonly string[] {
  return asList(invocation.values.get(name));
}

export function subcommand(command: CommandSpec, name: string): CommandSpec | undefined {
  return command.commands?.find((candidate) => candidate.name === name);
}

export function leafOf(path: Path): CommandSpec {
  const [root, ...below] = path;
  return below.at(-1) ?? root;
}

export function optionsIn(path: Path): OptionSpec[] {
  const inherited = path.slice(0, -1).flatMap((command) => (command.options ?? []).filter((option) => option.inherited === true));
  return [...(leafOf(path).options ?? []), ...inherited, HELP_OPTION];
}
