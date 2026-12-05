import type { Terminal } from "./terminal.ts";

export type Completes = "characters" | "threads" | "folders" | "models" | "setting-keys" | "setting-values" | "subagents" | "workspace-files" | "messages" | "like-tags" | "dislike-tags" | "segments" | "providers" | "credentials" | "provider-presets" | "sdks" | "provider-settings" | "provider-defaults" | "config-sections" | "config-keys" | "config-values" | "texts" | "sections" | "statuses" | "statuses-on" | "usage-providers" | "usage-api-keys" | "usage-models" | "call-types" | "calls" | "subagent-runs" | "tools" | "tool-arguments";

export type Check = (value: string) => string | undefined;

interface Valued {
  readonly completes?: Completes;
  readonly choices?: readonly string[];
  readonly suggests?: readonly string[];
  readonly check?: Check;
  readonly hyphens?: boolean;
}

export interface OptionSpec extends Valued {
  readonly long: string;
  readonly short?: string;
  readonly value?: string;
  readonly missing?: string;
  readonly spaced?: boolean;
  readonly requires?: string;
  readonly help: string;
  readonly env?: string;
  readonly default?: string;
  readonly conflicts?: readonly string[];
  readonly repeats?: boolean;
  readonly hidden?: boolean;
  readonly inherited?: boolean;
  readonly global?: boolean;
}

export interface ArgSpec extends Valued {
  readonly name: string;
  readonly help: string;
  readonly optional?: boolean;
  readonly many?: boolean;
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
  readonly examples?: readonly string[];
  readonly options?: readonly OptionSpec[];
  readonly args?: readonly ArgSpec[];
  readonly commands?: readonly CommandSpec[];
  readonly exclusive?: boolean;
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

export function toggle(on: string, onHelp: string, offHelp: string, off = `no-${on}`): readonly [OptionSpec, OptionSpec] {
  return [{ long: on, help: onHelp, conflicts: [off] }, { long: off, help: offHelp, conflicts: [on] }];
}

export function switched(invocation: Given, on: string, off = `no-${on}`): boolean | undefined {
  if (flag(invocation, on)) return true;
  return flag(invocation, off) ? false : undefined;
}

export function clearable(option: OptionSpec, offHelp: string, off = `no-${option.long}`): readonly [OptionSpec, OptionSpec] {
  return [{ ...option, conflicts: [...(option.conflicts ?? []), off] }, { long: off, help: offHelp }];
}

export function cleared(invocation: Given, name: string, off = `no-${name}`): string | null | undefined {
  return flag(invocation, off) ? null : text(invocation, name);
}

export function optional<K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> {
  return value === undefined ? {} : ({ [key]: value } as Record<K, V>);
}

export function subcommand(command: CommandSpec, name: string): CommandSpec | undefined {
  return command.commands?.find((candidate) => candidate.name === name);
}

export function leafOf(path: Path): CommandSpec {
  const [root, ...below] = path;
  return below.at(-1) ?? root;
}

export function optionsIn(path: Path): OptionSpec[] {
  const [root, ...below] = path;
  const inherited = path.slice(0, -1).flatMap((command) => (command.options ?? []).filter((option) => option.inherited === true));
  const global = below.length === 0 ? [] : (root.options ?? []).filter((option) => option.global === true);
  return [...(leafOf(path).options ?? []), ...inherited, ...global, HELP_OPTION];
}

export const U32_MAX = 4_294_967_295;

export const messageRef: Check = (value) => (value.startsWith("--") ? `'${value}' is not a message reference` : undefined);

export function wholeNumber(max: number): Check {
  return (value) => {
    if (!/^\d+$/.test(value)) return value === "" ? "cannot parse integer from empty string" : "invalid digit found in string";
    return Number(value) > max ? "number too large to fit in target type" : undefined;
  };
}
