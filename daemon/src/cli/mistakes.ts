import { subcommand, type CommandSpec } from "./spec.ts";

export interface FlagProblem {
  readonly message: string;
  readonly lines: readonly string[];
}

const LEADING = ["--character", "-c", "--thread", "-t", "--addr"];
const NAMED_BY: ReadonlyMap<string, string> = new Map([["model", "use"], ["character", "use"], ["thread", "use"], ["provider", "show"]]);
const LISTING_VERBS = ["list", "ls", "all", "show"];

function bareName(root: CommandSpec, words: readonly string[]): FlagProblem | undefined {
  const [command = "", name] = words;
  const verb = NAMED_BY.get(command);
  if (name === undefined || verb === undefined) return undefined;
  const parent = subcommand(root, command);
  if (parent === undefined || subcommand(parent, name) !== undefined) return undefined;
  if (LISTING_VERBS.includes(name)) return { message: `\`shore ${command}\` has no \`${name}\` subcommand; run \`shore ${command}\` to list`, lines: [`  shore ${command}`] };
  const message = verb === "use" ? `use \`shore ${command} use\` to select one` : `put the subcommand before the name: \`shore ${command} ${verb}\``;
  return { message, lines: [`  shore ${command} ${verb} ${name}`] };
}

export function flagProblem(root: CommandSpec, argv: readonly string[]): FlagProblem | undefined {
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
