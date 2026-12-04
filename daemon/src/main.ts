import { APPLY_PATCH_FLAG, WORKSPACE_HELPER_FLAG } from "./tools/workspace_helper_flag.ts";

export interface Route {
  readonly program: "daemon" | "cli";
  readonly argv: readonly string[];
}

const HELP_FLAGS: ReadonlySet<string> = new Set(["-h", "--help"]);

export function route(argv: readonly string[]): Route {
  const [first, ...rest] = argv;
  if (first === WORKSPACE_HELPER_FLAG || first === APPLY_PATCH_FLAG) return { program: "daemon", argv };
  if (first === "daemon" && !rest.some((arg) => HELP_FLAGS.has(arg))) return { program: "daemon", argv: rest };
  return { program: "cli", argv };
}

export async function shoreMain(argv: readonly string[]): Promise<void> {
  const chosen = route(argv);
  if (chosen.program === "daemon") {
    await (await import("./daemon/main.ts")).daemonProgram(chosen.argv);
    return;
  }
  const [{ runCli }, { processTerminal, watchOutput }] = await Promise.all([import("./cli/main.ts"), import("./cli/terminal.ts")]);
  const terminal = processTerminal();
  const failed = watchOutput(process.stdout, terminal);
  const code = await runCli(chosen.argv, terminal);
  process.exitCode = failed() ? 1 : code;
}

if (import.meta.main) await shoreMain(process.argv.slice(2));
