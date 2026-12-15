import { argLabel, valueLabel } from "./parse.ts";
import { HELP_OPTION, leafOf, optionsIn, subcommand, type CommandSpec, type OptionSpec, type Path } from "./spec.ts";
import type { Env } from "./terminal.ts";

export const COMMAND_GROUPS: readonly (readonly [string, readonly string[]])[] = [
  ["Conversation", ["msg", "log", "compact", "handover", "segments"]],
  ["Setup", ["character", "thread", "project", "model", "provider", "config", "completions"]],
  ["Inspection", ["status", "usage", "marks", "trace", "debug"]],
  ["Control", ["reminder", "stop", "resume", "start-keepalive"]],
  ["Daemon", ["daemon", "sign-in", "devices", "export", "import"]],
];

type Row = readonly [string, string];

function rows(entries: readonly Row[], width: number = Math.max(...entries.map(([left]) => left.length))): string {
  return entries.map(([left, right]) => `  ${left.padEnd(width)}  ${right}`.trimEnd()).join("\n");
}

function envNote(name: string, env: Env): string {
  const value = env[name];
  return value === undefined || value === "" ? ` [env: ${name}]` : ` [env: ${name}=${value}]`;
}

function optionRow(option: OptionSpec, env: Env): Row {
  const short = option.short === undefined ? "    " : `-${option.short}, `;
  const value = valueLabel(option);
  const choices = option.choices === undefined ? "" : ` [possible values: ${option.choices.join(", ")}]`;
  const named = option.env === undefined ? "" : envNote(option.env, env);
  const given = option.default === undefined ? "" : ` [default: ${option.default}]`;
  return [`${short}--${option.long}${value}`, `${option.help}${given}${choices}${named}`];
}

function shownIn(path: Path): OptionSpec[] {
  return optionsIn(path).filter((option) => option.hidden !== true && (path.length === 1 || option.global !== true));
}

export function usage(path: Path): string {
  const leaf = leafOf(path);
  const words = path.map((command) => command.name);
  if (shownIn(path).some((option) => option !== HELP_OPTION)) words.push("[OPTIONS]");
  words.push(...(leaf.args ?? []).map(argLabel));
  if (leaf.commands === undefined) return words.join(" ");
  if (leaf.exclusive === true) return `${words.join(" ")}\n       ${path.map((command) => command.name).join(" ")} <COMMAND>`;
  return [...words, leaf.run === undefined ? "<COMMAND>" : "[COMMAND]"].join(" ");
}

const LOCAL_ONLY_COMMANDS = new Set(["daemon", "completions"]);

function globalOptionsIn(path: Path): OptionSpec[] {
  if (path.length <= 1 || LOCAL_ONLY_COMMANDS.has(path[1]?.name ?? "")) return [];
  return (path[0].options ?? []).filter((option) => option.global === true && option.hidden !== true);
}

function optionSection(options: readonly OptionSpec[], env: Env, heading = "Options"): string {
  return `${heading}:\n${rows(options.map((option) => optionRow(option, env)))}`;
}

function examples(leaf: CommandSpec): string[] {
  const given = leaf.examples ?? [];
  return given.length === 0 ? [] : [`Examples:\n${given.map((example) => `  ${example}`).join("\n")}`];
}

function rootHelp(root: CommandSpec, env: Env): string {
  const width = Math.max(...COMMAND_GROUPS.flatMap(([, names]) => names.map((name) => name.length)));
  const listing = COMMAND_GROUPS.map(([heading, names]) => `${heading}:\n${rows(names.map((name) => [name, subcommand(root, name)?.about ?? ""]), width)}`);
  return [root.about, `Usage: ${usage([root])}`, ...listing, optionSection(shownIn([root]), env), ...examples(root)].join("\n\n");
}

export function renderHelp(path: Path, env: Env): string {
  if (path.length === 1) return `${rootHelp(path[0], env)}\n`;
  const leaf = leafOf(path);
  const sections = [leaf.about];
  if (leaf.more !== undefined) sections.push(leaf.more);
  sections.push(`Usage: ${usage(path)}`);
  const commands = (leaf.commands ?? []).filter((command) => command.hidden !== true);
  if (commands.length > 0) sections.push(`Commands:\n${rows(commands.map((command) => [command.name, command.about]))}`);
  const args = leaf.args ?? [];
  if (args.length > 0) sections.push(`Arguments:\n${rows(args.map((arg) => [argLabel(arg), `${arg.help}${arg.choices === undefined ? "" : ` [possible values: ${arg.choices.join(", ")}]`}`]))}`);
  sections.push(optionSection(shownIn(path), env));
  const globals = globalOptionsIn(path);
  if (globals.length > 0) sections.push(optionSection(globals, env, "Global Options"));
  sections.push(...examples(leaf));
  return `${sections.join("\n\n")}\n`;
}
