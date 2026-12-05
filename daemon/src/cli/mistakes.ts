import { required } from "../util/required.ts";
import { subcommand, type CommandSpec } from "./spec.ts";

export interface FlagProblem {
  readonly message: string;
  readonly lines: readonly string[];
}

const LEADING = ["--character", "-c", "--thread", "-t", "--addr"];
const NAMED_BY: ReadonlyMap<string, string> = new Map([["model", "use"], ["character", "use"], ["thread", "use"], ["provider", "show"]]);
const LISTING_VERBS = ["list", "ls", "all", "show"];
const TAKES_EQUALS: ReadonlyMap<string, readonly string[]> = new Map([["--subagent", ["all"]]]);
const MOST_WORDS: ReadonlyMap<string, number> = new Map([["use", 1], ["info", 1], ["setting", 2], ["reset", 0]]);

function needsEquals(flag: string, value: string): FlagProblem {
  return { message: `${flag} takes its value with an =`, lines: [`  ${flag}=${value}`, "", `  bare ${flag} means all of them`] };
}

function separatedModelTarget(argv: readonly string[]): FlagProblem | undefined {
  const at = argv.findIndex((word, index) => word === "model" && MOST_WORDS.has(argv[index + 1] ?? ""));
  if (at === -1) return undefined;
  const verb = argv[at + 1] ?? "";
  const args = argv.slice(at + 2);
  const separated: [string, string][] = [];
  for (const [index, flag] of args.entries()) {
    const value = args[index + 1];
    const takes = TAKES_EQUALS.get(flag);
    if (takes === undefined || value === undefined || value.startsWith("-")) continue;
    if (takes.includes(value)) return needsEquals(flag, value);
    separated.push([flag, value]);
  }
  const words = args.filter((word, index) => !word.startsWith("-") && args[index - 1] !== "--model").length;
  const most = verb === "setting" && args.includes("--reset") ? 1 : required(MOST_WORDS.get(verb));
  const [first] = separated;
  return words > most && first !== undefined ? needsEquals(...first) : undefined;
}

function bareName(root: CommandSpec, words: readonly string[]): FlagProblem | undefined {
  const [command = "", name] = words;
  const verb = NAMED_BY.get(command);
  if (name === undefined || verb === undefined) return undefined;
  const parent = subcommand(root, command);
  if (parent === undefined || subcommand(parent, name) !== undefined) return undefined;
  if (LISTING_VERBS.includes(name)) return { message: `\`shore ${command}\` has no \`${name}\`; on its own, it lists them`, lines: [`  shore ${command}`] };
  const message = verb === "use" ? `select a name with \`shore ${command} use\`` : `the command comes before the name: \`shore ${command} ${verb}\``;
  return { message, lines: [`  shore ${command} ${verb} ${name}`] };
}

export function flagProblem(root: CommandSpec, argv: readonly string[]): FlagProblem | undefined {
  const separated = separatedModelTarget(argv);
  if (separated !== undefined) return separated;
  const words: string[] = [];
  let expectingValue = false;
  for (const token of argv) {
    if (token === "--") break;
    if (expectingValue) {
      expectingValue = false;
      continue;
    }
    if (LEADING.includes(token.split("=")[0] ?? "") && words.length === 0) {
      expectingValue = !token.includes("=");
      continue;
    }
    if (token.startsWith("-")) return undefined;
    words.push(token);
  }
  return bareName(root, words);
}
