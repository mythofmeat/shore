import { dirname, posix, resolve } from "node:path";

import { BASH_ARGS, bashEnvironment, chatLogsEnvironment } from "../tools/bash.ts";
import type { CharacterWorkspace } from "../tools/character_workspace.ts";
import { byteSize, cutToBytes, MAX_THREAD_PIN_BYTES } from "../tools/thread_file_text.ts";
import { isCommandFile } from "./schedule_file.ts";
import type { TriggerFiring } from "./runner.ts";
import { spanPhrase } from "./wake_shape.ts";

function fitted(workspace: CharacterWorkspace, text: string): string {
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes <= MAX_THREAD_PIN_BYTES) return text;
  const cut = workspace.texts.render("pin_output_cut", { limit: byteSize(MAX_THREAD_PIN_BYTES), total: byteSize(bytes) });
  const head = cutToBytes(text, MAX_THREAD_PIN_BYTES).trimEnd();
  return cut === undefined ? head : `${head}\n\n${cut}`;
}

async function printed(workspace: CharacterWorkspace, character: string, folder: string, command: string): Promise<string> {
  const { texts } = workspace;
  const root = resolve(workspace.dir);
  const limit = AbortSignal.timeout(workspace.tools.checkLimitMs);
  try {
    const output = await workspace.run("bash", [...BASH_ARGS, command], { cwd: folder, env: bashEnvironment(character, root, folder, chatLogsEnvironment(workspace.tools.chatLogs)), signal: limit });
    const said = [output.stdout, output.stderr].map((text) => text.trimEnd()).filter((text) => text !== "").join("\n");
    const end = output.code === 0 ? undefined : output.code === null ? texts.render("pin_killed") : texts.render("pin_exit_status", { code: String(output.code) });
    return [said === "" && end === undefined ? texts.render("pin_silent") : fitted(workspace, said), end].filter((part) => part !== undefined && part !== "").join("\n\n");
  } catch (error) {
    if (limit.aborted) return texts.render("pin_timed_out", { limit: spanPhrase(texts, workspace.tools.checkLimitMs) }) ?? "";
    return texts.render("pin_not_run", { error: error instanceof Error ? error.message : String(error) }) ?? "";
  }
}

function quotedFolder(folder: string): string {
  return `'${folder.replaceAll("'", `'\\''`)}'`;
}

export function schedulePromptFiles(schedule: { file: string; files: readonly string[] }): string[] {
  const folder = posix.dirname(schedule.file);
  const named = schedule.files.map((entry) => {
    if (!isCommandFile(entry)) return posix.normalize(posix.join(folder, entry));
    const command = entry.slice(1).trim();
    return folder === "." ? `!${command}` : `!cd ${quotedFolder(folder)} && ${command}`;
  });
  return [schedule.file, ...named.filter((entry) => entry.startsWith("!") || !entry.split("/").includes(".."))];
}

export async function scheduleFilesNote(workspace: CharacterWorkspace, character: string, firing: Pick<TriggerFiring, "file" | "files">): Promise<string | undefined> {
  const files = firing.files ?? [];
  if (firing.file === undefined || files.length === 0) return undefined;
  const { texts } = workspace;
  const folder = resolve(workspace.dir, dirname(firing.file));
  const commands = files.filter(isCommandFile);
  const named = files.filter((entry) => !isCommandFile(entry));
  const read = named.length === 0 ? [] : await workspace.call("readFiles", { paths: named.map((entry) => resolve(folder, entry)) }).catch((error: unknown) => named.map(() => ({ error: { message: String(error) } })));
  const shown = new Map<string, string | undefined>();
  named.forEach((entry, at) => {
    const each = read[at];
    shown.set(entry, each !== undefined && "data" in each
      ? texts.render("schedule_files_file", { file: entry, text: fitted(workspace, Buffer.from(each.data, "base64").toString("utf8")) })
      : texts.render("schedule_files_missing", { file: entry }));
  });
  for (const entry of commands) shown.set(entry, texts.render("schedule_files_command", { command: entry.slice(1).trim(), text: await printed(workspace, character, folder, entry.slice(1).trim()) }));
  const parts = files.flatMap((entry) => shown.get(entry) ?? []);
  return parts.length === 0 ? undefined : parts.join("\n\n");
}
