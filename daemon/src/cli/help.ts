import { argLabel, valueLabel } from "./parse.ts";
import { HELP_OPTION, leafOf, optionsIn, subcommand, type CommandSpec, type OptionSpec, type Path } from "./spec.ts";
import type { Env } from "./terminal.ts";

export const COMMAND_GROUPS: readonly (readonly [string, readonly string[]])[] = [
  ["Conversation", ["msg", "log"]],
  ["Maintenance", ["compact", "segments", "export", "import"]],
  ["Configuration", ["character", "thread", "model", "provider", "config"]],
  ["Inspection", ["status", "usage", "trace"]],
  ["Control", ["presence", "stop", "resume"]],
  ["Shell", ["completions"]],
  ["Signing in", ["sign-in", "devices"]],
  ["Daemon", ["daemon"]],
  ["Advanced", ["debug"]],
];

const GLOSSARY = `Words Shore uses:
  compact, segment  Compacting moves a thread's older turns out of the model's
                    context into a segment. You can still open a segment, and
                    the character can still search it.
  wake              A turn the character takes on its own, without a message
                    from you. Its triggers decide when.
  dormant           Not waking on its own. After a run of wakes without you, a
                    character goes dormant until you write again.
  prompt files      Files, and the output of commands, kept in a thread's
                    prompt.
  subagent          A separate model the character can hand a task to.`;

type Row = readonly [string, string];

function rows(entries: readonly Row[], width: number = Math.max(...entries.map(([left]) => left.length))): string {
  return entries.map(([left, right]) => `  ${left.padEnd(width)}  ${right}`.trimEnd()).join("\n");
}

function optionRow(option: OptionSpec, env: Env): Row {
  const short = option.short === undefined ? "    " : `-${option.short}, `;
  const value = valueLabel(option);
  const choices = option.choices === undefined ? "" : ` [possible values: ${option.choices.join(", ")}]`;
  const named = option.env === undefined ? "" : ` [env: ${option.env}=${env[option.env] ?? ""}]`;
  const given = option.default === undefined ? "" : ` [default: ${option.default}]`;
  return [`${short}--${option.long}${value}`, `${option.help}${given}${choices}${named}`];
}

export function usage(path: Path): string {
  const leaf = leafOf(path);
  const words = path.map((command) => command.name);
  if (optionsIn(path).some((option) => option !== HELP_OPTION && option.hidden !== true && option.heading === undefined)) words.push("[OPTIONS]");
  words.push(...(leaf.args ?? []).map(argLabel));
  if (leaf.commands === undefined) return words.join(" ");
  if (leaf.exclusive === true) return `${words.join(" ")}\n       ${path.map((command) => command.name).join(" ")} <COMMAND>`;
  return [...words, "[COMMAND]"].join(" ");
}

function optionSections(options: readonly OptionSpec[], env: Env): string[] {
  const headings = [...new Set(options.map((option) => option.heading ?? "Options"))];
  return headings.map((heading) => `${heading}:\n${rows(options.filter((option) => (option.heading ?? "Options") === heading).map((option) => optionRow(option, env)))}`);
}

function visible(options: readonly OptionSpec[]): OptionSpec[] {
  return options.filter((option) => option.hidden !== true);
}

function rootHelp(root: CommandSpec, env: Env): string {
  const width = Math.max(...COMMAND_GROUPS.flatMap(([, names]) => names.map((name) => name.length)));
  const listing = COMMAND_GROUPS.map(([heading, names]) => `${heading}:\n${rows(names.map((name) => [name, subcommand(root, name)?.about ?? ""]), width)}`);
  const plain = visible(root.options ?? []).filter((option) => option.heading === undefined);
  const leading = visible(root.options ?? []).filter((option) => option.heading !== undefined);
  return [root.about, `Usage: ${usage([root])}`, ...listing, ...optionSections([...plain, HELP_OPTION, ...leading], env), GLOSSARY].join("\n\n");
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
  if (args.length > 0) sections.push(`Arguments:\n${rows(args.map((arg) => [`<${arg.name}>${arg.many === true ? "..." : ""}`, `${arg.help}${arg.choices === undefined ? "" : ` [possible values: ${arg.choices.join(", ")}]`}`]))}`);
  sections.push(...optionSections(visible(optionsIn(path)), env));
  if (leaf.after !== undefined) sections.push(leaf.after);
  return `${sections.join("\n\n")}\n`;
}
