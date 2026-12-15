import { resolve } from "node:path";

import { BASH_ARGS, bashEnvironment, chatLogsEnvironment } from "../tools/bash.ts";
import type { CharacterWorkspace } from "../tools/character_workspace.ts";
import type { ProcessOutput } from "../tools/process.ts";
import type { Texts } from "../texts/texts.ts";

export const CHECK_OUTPUT_CHARS = 2000;

export const CHECK_ERROR_CHARS = 500;

export type CheckOutcome =
  | { kind: "quiet" }
  | { kind: "printed"; output: string }
  | { kind: "failed"; problem: string };

export interface CheckRun {
  workspace: CharacterWorkspace;
  character: string;
  reminder: number;
  cwd: string | undefined;
  command: string;
  signal?: AbortSignal | undefined;
}

export function cut(texts: Texts, text: string, limit: number): string {
  const chars = Array.from(text);
  if (chars.length <= limit) return text;
  const kept = chars.slice(0, limit).join("");
  return texts.render("check_cut", { text: kept }) ?? kept;
}

export async function runReminderCheck(run: CheckRun): Promise<CheckOutcome> {
  const root = resolve(run.workspace.dir);
  const folder = resolve(root, run.cwd ?? ".");
  const texts = run.workspace.texts;
  const limit = AbortSignal.timeout(run.workspace.tools.checkLimitMs);
  let output: ProcessOutput;
  try {
    output = await run.workspace.run("bash", [...BASH_ARGS, run.command], {
      cwd: folder,
      env: { ...bashEnvironment(run.character, root, folder, chatLogsEnvironment(run.workspace.tools.chatLogs)), SHORE_REMINDER: String(run.reminder), SHORE_ALARM: String(run.reminder) },
      signal: run.signal === undefined ? limit : AbortSignal.any([run.signal, limit]),
    });
  } catch (error) {
    if (run.signal?.aborted === true) throw error;
    if (limit.aborted) return { kind: "failed", problem: texts.always("check_timed_out") };
    return { kind: "failed", problem: texts.always("check_not_run", { error: error instanceof Error ? error.message : String(error) }) };
  }
  if (output.code !== 0) {
    const said = output.stderr.trim();
    return { kind: "failed", problem: texts.always("check_failed", { code: String(output.code), said: said === "" ? undefined : cut(texts, said, CHECK_ERROR_CHARS) }) };
  }
  const said = output.stdout.trim();
  return said === "" ? { kind: "quiet" } : { kind: "printed", output: cut(texts, said, CHECK_OUTPUT_CHARS) };
}
