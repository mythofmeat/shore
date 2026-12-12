import { dirname, posix, resolve } from "node:path";

import type { CharacterWorkspace } from "../tools/character_workspace.ts";
import { pinnedCommandText } from "../tools/pinned_command.ts";
import { threadFilePromptText } from "../tools/thread_file_text.ts";
import { isCommandFile } from "./schedule_file.ts";
import type { TriggerFiring } from "./runner.ts";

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
  if (firing.file === undefined) return undefined;
  const { texts } = workspace;
  const folder = resolve(workspace.dir, dirname(firing.file));
  const commands = files.filter(isCommandFile);
  const named = files.filter((entry) => !isCommandFile(entry));
  const read = named.length === 0 ? [] : await workspace.call("readFiles", { paths: named.map((entry) => resolve(folder, entry)) }).catch((error: unknown) => named.map(() => ({ error: { message: String(error) } })));
  const shown = new Map<string, string | undefined>();
  named.forEach((entry, at) => {
    const each = read[at];
    shown.set(entry, each !== undefined && "data" in each
      ? texts.render("schedule_files_file", { file: entry, text: threadFilePromptText(texts, entry, Buffer.from(each.data, "base64")) })
      : texts.render("schedule_files_missing", { file: entry }));
  });
  for (const entry of commands) shown.set(entry, texts.render("schedule_files_command", { command: entry.slice(1).trim(), text: await pinnedCommandText(workspace, character, entry.slice(1).trim(), folder) }));
  const parts = files.flatMap((entry) => shown.get(entry) ?? []);
  return parts.length === 0 ? undefined : parts.join("\n\n");
}
