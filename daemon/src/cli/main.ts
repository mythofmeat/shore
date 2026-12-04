import { ROOT } from "./commands.ts";
import { candidates, daemonLookup, SHELLS, shellOutput, wordsAtCursor, type Shell } from "./completion.ts";
import { renderHelp, usage } from "./help.ts";
import { flagProblem } from "./mistakes.ts";
import { parse } from "./parse.ts";
import { leafOf, text, type CommandSpec, type Invocation } from "./spec.ts";
import { printError, Reported, type Terminal } from "./terminal.ts";
import { printVersion } from "./version.ts";

function aShell(name: string): name is Shell {
  return (SHELLS as readonly string[]).includes(name);
}

async function answerShell(shell: string, argv: readonly string[], terminal: Terminal, root: CommandSpec): Promise<number> {
  if (!aShell(shell)) {
    printError(terminal, `unknown shell \`${shell}\`, expected one of ${SHELLS.join(", ")}`);
    return 1;
  }
  const { words, current } = wordsAtCursor(argv, terminal.env["_CLAP_COMPLETE_INDEX"]);
  const quiet: Terminal = { ...terminal, err: () => {} };
  const offered = await candidates(root, words, current, daemonLookup(quiet));
  terminal.out(shellOutput(shell, offered, terminal.env["_CLAP_IFS"] ?? "\n"));
  return 0;
}

export async function runCli(argv: readonly string[], terminal: Terminal, root: CommandSpec = ROOT): Promise<number> {
  const shell = terminal.env["SHORE_COMPLETE"];
  if (shell !== undefined && shell !== "" && shell !== "0") return await answerShell(shell, argv, terminal, root);
  const problem = flagProblem(root, argv);
  if (problem !== undefined) {
    printError(terminal, problem.message);
    terminal.err(`\n${problem.lines.join("\n")}\n`);
    return 1;
  }
  const parsed = parse(root, argv, terminal.env);
  if (parsed.kind === "mistake") {
    printError(terminal, parsed.message);
    if (parsed.shape === "misplaced") return 1;
    terminal.err(`${parsed.shape === "usage" ? `\nUsage: ${usage(parsed.path)}\n` : ""}\nFor more information, try '--help'.\n`);
    return 2;
  }
  if (parsed.kind === "help") {
    terminal.out(renderHelp(parsed.path, terminal.env));
    return 0;
  }
  const invocation: Invocation = {
    path: parsed.path,
    values: parsed.values,
    terminal,
    leading: { character: text(parsed, "character"), thread: text(parsed, "thread"), threadFromEnv: parsed.fromEnv.has("thread"), addr: text(parsed, "addr") },
  };
  const leaf = leafOf(parsed.path);
  try {
    if (parsed.values.get("version") === true) await printVersion(invocation);
    else if (leaf.run === undefined) terminal.out(renderHelp(parsed.path, terminal.env));
    else await leaf.run(invocation);
    return 0;
  } catch (error) {
    if (!(error instanceof Reported)) printError(terminal, error instanceof Error ? error.message : String(error));
    return 1;
  }
}
